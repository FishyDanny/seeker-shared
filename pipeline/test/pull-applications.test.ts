// The workstation pulls each application pack into the vault, and never
// overwrites what he has edited there.
//
//   cd pipeline && npx tsx test/pull-applications.test.ts
//
// Task 24 of the smarter-applications plan. What is held here:
//
// - a company becomes a folder: an existing one with the same employer key is
//   reused, a new one is the company as written minus what Windows refuses, and
//   a name that could leave the vault directory (a separator, "..", a reserved
//   device name) is refused rather than tidied into something else;
// - a file the vault already holds with other content is never overwritten:
//   the pack's copy lands beside it as "<name> (Seeker <day>).<ext>", and the
//   same content is not written twice;
// - a pack the Pi remakes (a new made_at) is pulled again, and a file the pull
//   wrote and he has not touched (its sha256 is in .seeker-pulled.json and still
//   equals the bytes on disk) is replaced by the remake's, not shadowed by a
//   copy; any other content, and any file the record does not know, is his;
// - a record written before hashes were kept is migrated without losing what it
//   holds, and a record that will not read stops the run;
// - a second advertisement at an employer whose folder already holds a pack goes
//   in Applications/<Company>/<Role>/, the first keeps the company folder, a
//   remake never moves a pack, and no two advertisements share a folder;
// - the token goes in a header and in nothing else: not a line of output, not
//   an error, not a file;
// - nothing is deleted, nothing is written outside the vault directory, and a
//   hostile name from the server is refused by name;
// - the employer's text (JD.txt, Application answers.md) is written byte for
//   byte, and a name that carries a terminal escape is not printed with it;
// - a pack the server could not read is named, never read as nothing to pull;
// - the letter PDF is rendered here when pdflatex is, left out and said so when
//   it is not, and a PDF already beside the letter is not rendered again
//   (pdflatex output carries a timestamp, so a second render never matches).
//
// The server is a real HTTP server on 127.0.0.1 that this file starts. Nothing
// here reaches the Pi, writes to the real vault, or starts MiKTeX (its first
// run fetches packages): the letter is "compiled" by a stub.

import { spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { companyKey as ledgerCompanyKey } from "../src/apply/ledger.js";
import { renderLetterFile, type LetterCompiler } from "../src/render-cover-letter.js";
import {
  COMPANY_NOISE,
  companyKey,
  coerceManifest,
  fileNameProblem,
  folderFor,
  folderPath,
  insideDirectory,
  letterPdfAction,
  letterPdfNameFor,
  parseRecord,
  pathTooLong,
  pending,
  placeFor,
  planFiles,
  plainHttpWarning,
  printable,
  roleFolderFor,
  writesFor,
} from "../../scripts/pull-applications-plan.mjs";
import { pdflatexOnPath, pull, renderWithPipeline, runCommand, writeNew, writeOver, writeRecord } from "../../scripts/pull-applications.mjs";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

// The brief's own cases, as written.
check("an existing folder is reused", folderFor(["RecordPoint", "Xero"], "RecordPoint Pty Ltd") === "RecordPoint");
check("a new folder takes the company as written", folderFor([], "Northbeam Solutions") === "Northbeam Solutions");
check("Windows-illegal characters go", folderFor([], "A/B: Co?") === "AB Co");
{
  const w = writesFor(
    [
      { name: "JD.txt", sha256: "a" },
      { name: "Research notes.md", sha256: "b" },
    ],
    new Map([
      ["JD.txt", "a"],
      ["Research notes.md", "c"],
    ]),
    "2026-10-18",
  );
  check("the same file is skipped", !w.some((x: { name: string }) => x.name === "JD.txt"));
  check(
    "his edited notes are kept and the new copy sits beside them",
    w.some((x: { as: string }) => x.as === "Research notes (Seeker 2026-10-18).md"),
  );
  check("and the edited file itself is not among the writes", !w.some((x: { as: string }) => x.as === "Research notes.md"));
}
check("a pulled pack is not pending", pending([{ id: "rp", made_at: "t1" }], { rp: "t1" }).length === 0);
check("a remade pack is", pending([{ id: "rp", made_at: "t2" }], { rp: "t1" }).length === 1);

// --- folders ------------------------------------------------------------------------

check("a folder is matched on the employer key, not the spelling", folderFor(["Crown Equipment"], "Crown Equipment Pty Limited") === "Crown Equipment");
check("and without regard to case", folderFor(["hub24"], "HUB24 Pty Ltd") === "hub24");
check("a folder named for a role as well is a different employer's folder", folderFor(["HUB24 - Data Analyst"], "HUB24") === "HUB24");
check("a dash in the company is kept", folderFor([], "People2people - HR Solutions") === "People2people - HR Solutions");
check("trailing dots and spaces go, as Windows would drop them", folderFor([], "Acme Pty. Ltd. ") === "Acme Pty. Ltd");
check("the as-written name is preferred over a key match when both exist", folderFor(["Hollard", "Hollard Insurance"], "Hollard Insurance") === "Hollard Insurance");
check("a hidden folder is never reused for a company", folderFor([".obsidian", ".trash"], "Obsidian") === "Obsidian");
check("an existing folder carrying a legal suffix is reused for the bare name", folderFor(["Acme Pty Ltd"], "Acme") === "Acme Pty Ltd");

const refusedFolder = (company: string): boolean => {
  try {
    folderFor([], company);
    return false;
  } catch (err: unknown) {
    return err instanceof Error && /folder/i.test(err.message);
  }
};
for (const bad of ["..", "../..", "...", "....", "CON", "con", "Nul", "AUX", "PRN", "COM1", "lpt9", "CON.txt", "", "   ", "???", "x\u0000y", "x\u001by"]) {
  check(`a company named ${JSON.stringify(bad)} is refused`, refusedFolder(bad));
}
check("a name that merely contains a reserved word is fine", folderFor([], "Console Group") === "Console Group");
check("so is one that starts with com and a letter", folderFor([], "Comet Pty Ltd") === "Comet Pty Ltd");

// --- file names ---------------------------------------------------------------------

for (const good of ["JD.txt", "Research notes.md", "Application answers.md", "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.json", "Sam-Example-Data-Analyst-RecordPoint.pdf"]) {
  check(`file name ${JSON.stringify(good)} is accepted`, fileNameProblem(good) === null);
}
for (const bad of ["", ".", "..", "../x.txt", "a/b.txt", "a\\b.txt", "x..y.txt", "C:evil.txt", "a:b", "a<b", "a>b", 'a"b', "a|b", "a?b", "a*b", "con", "CON.txt", "nul.pdf", "COM1.md", "x.", "x ", ".hidden", ".seeker-pulled.json", "pack.json", "pending.json", "Pack.JSON", "tab\there.txt", "a".repeat(201)]) {
  check(`file name ${JSON.stringify(bad.length > 40 ? `${bad.slice(0, 12)}...` : bad)} is refused`, fileNameProblem(bad) !== null);
}
check("a non-string is refused", fileNameProblem(42 as unknown as string) !== null);

// --- the employer key mirrors ledger.ts ---------------------------------------------

{
  const names = [
    "RecordPoint Pty Ltd",
    "People2people - HR Solutions",
    "Crown Equipment Pty Limited",
    "Hollard Insurance",
    "Acme Australia Pty Ltd",
    "Australia Post",
    "Westpac Banking Corporation",
    "HUB24 Limited",
    "Mitsui Sumitomo Insurance (MSI) Pty Ltd",
    "Northbeam Solutions",
    "Luxury Escapes Group of Companies",
    "Insignia Financial Ltd.",
    "Johnson & Johnson Pty Ltd",
    "Optus Australia and New Zealand",
    "KPMG Australia",
    "AU",
    "Pty Ltd",
    "",
  ];
  const differing = names.filter((n) => companyKey(n) !== ledgerCompanyKey(n));
  check("the .mjs employer key agrees with ledger.ts on real employer names", differing.length === 0, JSON.stringify(differing));
  check("and it is not trivially empty", names.slice(0, 8).every((n) => companyKey(n) !== ""));

  // The noise list itself, so a suffix added to ledger.ts and left out of the
  // copy fails here even if no name in the table above carries it.
  const source = await readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "apply", "ledger.ts"), "utf8");
  const block = /const COMPANY_NOISE = \[([\s\S]*?)\];/.exec(source);
  const listed = block === null ? [] : [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  check("the noise list is found in ledger.ts", listed.length > 8, String(listed.length));
  check("the .mjs noise list is the same list, in the same order", JSON.stringify(listed) === JSON.stringify(COMPANY_NOISE), JSON.stringify(COMPANY_NOISE));
}

// --- what to write ------------------------------------------------------------------

{
  const day = "2026-10-18";
  const asNew = writesFor([{ name: "JD.txt", sha256: "a" }], new Map(), day);
  check("a new file is written as itself", asNew.length === 1 && asNew[0].as === "JD.txt");

  const twice = writesFor([{ name: "Research notes.md", sha256: "b" }], new Map([["Research notes.md", "c"], [`Research notes (Seeker ${day}).md`, "b"]]), day);
  check("the beside copy already there with the same content is not written again", twice.length === 0, JSON.stringify(twice));

  const numbered = writesFor([{ name: "Research notes.md", sha256: "b" }], new Map([["Research notes.md", "c"], [`Research notes (Seeker ${day}).md`, "d"]]), day);
  check("a beside copy with other content is not overwritten either: it is numbered", numbered.length === 1 && numbered[0].as === `Research notes (Seeker ${day} 2).md`, JSON.stringify(numbered));

  const earlierDay = writesFor([{ name: "Research notes.md", sha256: "b" }], new Map([["Research notes.md", "c"], ["Research notes (Seeker 2026-10-17).md", "d"], ["Research notes (Seeker 2026-10-17 2).md", "b"]]), day);
  check("the same bytes beside his file from an earlier day are not written again", earlierDay.length === 0, JSON.stringify(earlierDay));
  const otherName = writesFor([{ name: "Research notes.md", sha256: "b" }], new Map([["Research notes.md", "c"], ["Other notes (Seeker 2026-10-17).md", "b"]]), day);
  check("but another file's beside copy is not this one's", otherName.length === 1 && otherName[0].as === `Research notes (Seeker ${day}).md`, JSON.stringify(otherName));

  const caseless = writesFor([{ name: "JD.txt", sha256: "a" }], new Map([["jd.txt", "z"]]), day);
  check("a name that differs only by case is the same file on Windows", caseless.length === 1 && caseless[0].as === `JD (Seeker ${day}).txt`, JSON.stringify(caseless));
  const caselessSame = writesFor([{ name: "JD.txt", sha256: "a" }], new Map([["jd.txt", "a"]]), day);
  check("and the same content under it is the same", caselessSame.length === 0);

  const dotted = writesFor([{ name: "Sam.Example.v2.md", sha256: "a" }], new Map([["Sam.Example.v2.md", "b"]]), day);
  check("only the last extension is kept apart", dotted[0].as === `Sam.Example.v2 (Seeker ${day}).md`);
  const bare = writesFor([{ name: "README", sha256: "a" }], new Map([["README", "b"]]), day);
  check("a name with no extension takes the tag at the end", bare[0].as === `README (Seeker ${day})`);

  const clash = writesFor(
    [
      { name: "A.txt", sha256: "1" },
      { name: "a.txt", sha256: "2" },
    ],
    new Map(),
    day,
  );
  check("two files in one pack that differ only by case do not share a name", new Set(clash.map((x: { as: string }) => x.as.toLowerCase())).size === 2, JSON.stringify(clash));

  check("the order of the pack is kept", writesFor([{ name: "b.txt", sha256: "1" }, { name: "a.txt", sha256: "2" }], new Map(), day).map((x: { name: string }) => x.name).join() === "b.txt,a.txt");
}

// --- what is pending ----------------------------------------------------------------

{
  const manifests = [
    { id: "one", made_at: "t1" },
    { id: "two", made_at: "t2" },
    { id: "three", made_at: "t3" },
  ];
  check("an id never pulled is pending", pending(manifests, { one: "t1" }).join() === "two,three");
  check("an older record of a remade pack is pending", pending(manifests, { one: "t0", two: "t2", three: "t3" }).join() === "one");
  check("nothing recorded means everything is", pending(manifests, {}).length === 3);
  check("an inherited property is not a record of a pull", pending([{ id: "constructor", made_at: "t1" }], {}).length === 1);
}

// --- what the pull wrote, and what is therefore his to have changed -----------------------

{
  const day = "2026-10-18";
  const mine = new Map([["Research notes.md", "b1"]]);
  const replaced = planFiles([{ name: "Research notes.md", sha256: "b2" }], new Map([["Research notes.md", "b1"]]), day, mine);
  check("a file the pull wrote and nobody has touched is replaced by the remade pack's", replaced.length === 1 && replaced[0].action === "replace" && replaced[0].as === "Research notes.md", JSON.stringify(replaced));
  const listed = writesFor([{ name: "Research notes.md", sha256: "b2" }], new Map([["Research notes.md", "b1"]]), day, mine);
  check("and is listed to be written under its own name", listed.length === 1 && listed[0].as === "Research notes.md" && listed[0].name === "Research notes.md");

  const edited = planFiles([{ name: "Research notes.md", sha256: "b2" }], new Map([["Research notes.md", "EDITED"]]), day, mine);
  check("the same file edited since is his: the new one goes beside it", edited[0].action === "beside" && edited[0].as === `Research notes (Seeker ${day}).md`, JSON.stringify(edited));
  const unknown = planFiles([{ name: "Research notes.md", sha256: "b2" }], new Map([["Research notes.md", "b1"]]), day);
  check("a file the record does not know is his, even if it happens to be what the pull would have written", unknown[0].action === "beside");
  const otherName = planFiles([{ name: "Research notes.md", sha256: "b2" }], new Map([["Research notes.md", "b1"]]), day, new Map([["JD.txt", "b1"]]));
  check("a hash recorded for another name does not make this one the pull's", otherName[0].action === "beside");
  const sameBytes = planFiles([{ name: "Research notes.md", sha256: "b2" }], new Map([["Research notes.md", "b2"]]), day, new Map([["Research notes.md", "b1"]]));
  check("bytes already equal to the pack's are the same, whatever was recorded", sameBytes[0].action === "same");
  const caseless = planFiles([{ name: "Research notes.md", sha256: "b2" }], new Map([["research notes.md", "b1"]]), day, new Map([["Research notes.md", "b1"]]));
  check("the record is matched without regard to case, and the file keeps the name it has", caseless[0].action === "replace" && caseless[0].as === "research notes.md", JSON.stringify(caseless));

  const aliasName = `Research notes (Seeker ${day}).md`;
  const aliasReplaced = planFiles([{ name: "Research notes.md", sha256: "b3" }], new Map([["Research notes.md", "EDITED"], [aliasName, "b2"]]), day, new Map([[aliasName, "b2"]]));
  check("the pull's own beside copy, untouched, is replaced rather than numbered", aliasReplaced[0].action === "replace" && aliasReplaced[0].as === aliasName, JSON.stringify(aliasReplaced));
  const aliasEdited = planFiles([{ name: "Research notes.md", sha256: "b3" }], new Map([["Research notes.md", "EDITED"], [aliasName, "ALSO EDITED"]]), day, new Map([[aliasName, "b2"]]));
  check("and one he has edited is not", aliasEdited[0].action === "beside" && aliasEdited[0].as === `Research notes (Seeker ${day} 2).md`, JSON.stringify(aliasEdited));

  const batch = planFiles([{ name: "A.txt", sha256: "1" }, { name: "a.txt", sha256: "2" }], new Map(), day, new Map([["a.txt", "1"]]));
  check("a file planned in this batch is never replaced by the next", batch[0].action === "new" && batch[1].action === "beside", JSON.stringify(batch));
}

// --- the record of pulls ----------------------------------------------------------------------

{
  const sha = "a".repeat(64);
  const v1 = JSON.stringify({
    version: 1,
    packs: {
      "rp-1": { made_at: "2026-10-01T01:00:00.000Z", folder: "RecordPoint", pulled_on: "2026-10-01", letter_pdf: "rendered" },
      "xero-1": { made_at: "2026-10-02T01:00:00.000Z", folder: "Xero", pulled_on: "2026-10-02", letter_pdf: "no-pdflatex" },
    },
  });
  const migrated = parseRecord(v1);
  check("an old record is read as the new format", migrated.version === 2 && Object.keys(migrated.packs).join() === "rp-1,xero-1");
  check("with everything it recorded kept", migrated.packs["rp-1"].made_at === "2026-10-01T01:00:00.000Z" && migrated.packs["rp-1"].folder === "RecordPoint" && migrated.packs["rp-1"].pulled_on === "2026-10-01" && migrated.packs["rp-1"].letter_pdf === "rendered" && migrated.packs["xero-1"].letter_pdf === "no-pdflatex");
  check("and no file known, so every one is his", Object.keys(migrated.packs["rp-1"].files).length === 0);
  const again = parseRecord(JSON.stringify(migrated));
  check("a record written in the new format reads back as it was", JSON.stringify(again) === JSON.stringify(migrated));

  // JSON.parse makes "__proto__" an own property, as a record read from disk would have it.
  const protoFiles = JSON.parse(`{"JD.txt": "${sha.toUpperCase()}", "__proto__": "${sha}"}`) as Record<string, string>;
  const v2 = parseRecord(JSON.stringify({ version: 2, packs: { "rp-1": { made_at: "t", folder: "RecordPoint/Data Analyst", pulled_on: "2026-10-01", letter_pdf: "none", files: protoFiles } } }));
  check("a hash is kept in lower case", v2.packs["rp-1"].files["JD.txt"] === sha);
  check("a file called __proto__ is a file name, not a prototype", Object.hasOwn(v2.packs["rp-1"].files, "__proto__") && Object.getPrototypeOf(v2.packs["rp-1"].files) === Object.prototype);
  check("a role folder is kept as the record holds it", v2.packs["rp-1"].folder === "RecordPoint/Data Analyst");
  check("an old record may carry files", parseRecord(JSON.stringify({ version: 1, packs: { "rp-1": { made_at: "t", folder: "A", pulled_on: "d", letter_pdf: "none", files: { "JD.txt": sha } } } })).packs["rp-1"].files["JD.txt"] === sha);

  const refuses = (label: string, text: string): void => {
    let refused = false;
    try {
      parseRecord(text);
    } catch {
      refused = true;
    }
    check(`a record that ${label} is refused, not read as empty`, refused);
  };
  const entry = (extra: Record<string, unknown>): string => JSON.stringify({ version: 2, packs: { "rp-1": { made_at: "t", folder: "A", pulled_on: "d", letter_pdf: "none", files: {}, ...extra } } });
  refuses("is not JSON", "{ half a file");
  refuses("is a list", "[]");
  refuses("is a version it does not know", JSON.stringify({ version: 3, packs: {} }));
  refuses("has no packs", JSON.stringify({ version: 2 }));
  refuses("has a pack under a name that is not a job id", JSON.stringify({ version: 2, packs: { "../x": { made_at: "t", folder: "A", pulled_on: "d", letter_pdf: "none", files: {} } } }));
  refuses("has a new-format pack with no files", entry({ files: undefined }));
  refuses("has files that are not an object", entry({ files: ["JD.txt"] }));
  refuses("has a hash that is not a sha256", entry({ files: { "JD.txt": "abc" } }));
  refuses("names a file it could not write", entry({ files: { "../x.txt": sha } }));
  refuses("puts a pack in a folder that climbs out", entry({ folder: "../x" }));
  refuses("puts a pack three folders deep", entry({ folder: "A/B/C" }));
  refuses("puts a pack in a folder with a drive in it", entry({ folder: "C:/x" }));
  refuses("has an unknown letter PDF state", entry({ letter_pdf: "maybe" }));
  check("a folder of his own with an odd name is still a folder", folderPath("Mr..Smith & Co") !== null && folderPath("A/B")?.join("|") === "A|B");
  check("but not an empty one, or a dot", folderPath("") === null && folderPath("A/") === null && folderPath("A/..") === null && folderPath("./A") === null && folderPath(".obsidian") === null);
}

// --- where a pack goes: the company's folder, or a role folder inside it -----------------------

{
  const recorded = (folder: string): { folder: string } => ({ folder });
  const dirs = ["RecordPoint", "Xero"];
  const base = { existing: dirs, id: "rp-data-analyst-1a2b3c4d", company: "RecordPoint Pty Ltd", role: "Data Analyst" };
  check("the first pack for an employer with no folder goes in one as written", placeFor({ ...base, existing: ["Xero"], packs: {} }).join("/") === "RecordPoint Pty Ltd");
  check("a company with no folder yet gets one as written", placeFor({ ...base, existing: [], packs: {} }).join("/") === "RecordPoint Pty Ltd");
  // Final review D, M5 (22 October 2026): a company folder the record does not
  // own is his, from an application he made by hand, perhaps for another role
  // at that employer. The first pack does not share it; it goes in a folder of
  // its own for the role inside it, so two roles never share a JD.txt.
  check("a company folder of his own, with no pack of the record's in it, is taken", placeFor({ ...base, packs: {} }).join("/") === "RecordPoint/Data Analyst");
  check("and so is one found by its employer key", placeFor({ ...base, existing: ["RecordPoint Pty Ltd"], packs: {} }).join("/") === "RecordPoint Pty Ltd/Data Analyst");
  check("a pack in another company's folder does not count", placeFor({ ...base, existing: ["Xero"], packs: { "xero-1": recorded("Xero") } }).join("/") === "RecordPoint Pty Ltd");
  check("a second advertisement goes in a folder of its own for the role", placeFor({ ...base, id: "rp-business-analyst-5e6f7a8b", role: "Business Analyst", packs: { "rp-data-analyst-1a2b3c4d": recorded("RecordPoint") } }).join("/") === "RecordPoint/Business Analyst");
  check("a third goes beside the second", placeFor({ ...base, id: "rp-tester-99999999", role: "Tester", packs: { a: recorded("RecordPoint"), b: recorded("RecordPoint/Business Analyst") } }).join("/") === "RecordPoint/Tester");
  check("the first pack stays in the company folder when it is remade, however many follow", placeFor({ ...base, packs: { "rp-data-analyst-1a2b3c4d": recorded("RecordPoint"), b: recorded("RecordPoint/Business Analyst") } }).join("/") === "RecordPoint");
  check("a role folder pack stays in its role folder when it is remade", placeFor({ ...base, id: "b", role: "Something Else Now", packs: { a: recorded("RecordPoint"), b: recorded("RecordPoint/Business Analyst") } }).join("/") === "RecordPoint/Business Analyst");
  check("the company's folder is matched without regard to case", placeFor({ ...base, existing: ["recordpoint"], id: "b", role: "Tester", packs: { a: recorded("RecordPoint") } }).join("/") === "recordpoint/Tester");
  check("an old record (a company folder only) counts as holding a pack", placeFor({ ...base, id: "b", role: "Tester", packs: { a: recorded("RecordPoint") } }).length === 2);
  check("a company folder he has renamed is found again by its key", placeFor({ ...base, existing: ["RecordPoint Pty Ltd"], packs: { "rp-data-analyst-1a2b3c4d": recorded("RecordPoint") } }).join("/") === "RecordPoint Pty Ltd");

  check("a role is the role as written with what Windows refuses taken out", roleFolderFor("A/B: Role?", "id-12345678", []) === "AB Role");
  check("and a title that runs on is cut", roleFolderFor("Senior ".repeat(30), "id-12345678", []).length <= 80);
  check("a role another pack in the folder already has is told apart by the end of the job id", roleFolderFor("Data Analyst", "recordpoint-data-analyst-1a2b3c4d", ["data analyst"]) === "Data Analyst (1a2b3c4d)");
  const full = roleFolderFor("Data Analyst", "recordpoint-data-analyst-1a2b3c4d", ["Data Analyst", "Data Analyst (1a2b3c4d)"]);
  check("and by the whole id if that is taken too", full === "Data Analyst (recordpoint-data-analyst-1a2b3c4d)", full);
  for (const bad of ["..", "../..", "", "   ", "CON", "nul", "COM1.txt", "???", "x\u0000y"]) {
    let message = "";
    try {
      roleFolderFor(bad, "id-12345678", []);
    } catch (err: unknown) {
      message = err instanceof Error ? err.message : "";
    }
    check(`a role named ${JSON.stringify(bad)} is refused`, /role name/.test(message), message);
  }

  // Three advertisements at one employer, pulled one after another, never share a folder.
  const packs: Record<string, { folder: string }> = {};
  const ids = ["one-aaaaaaaa", "two-bbbbbbbb", "three-cccccccc", "four-dddddddd", "five-eeeeeeee"];
  const roles = ["Analyst", "Analyst", "analyst", "Analyst.", "Analyst "];
  // The vault as each pull finds it: the company folder exists once the first
  // pack has made it, and the record then owns it.
  const onDisk: string[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    const placed = placeFor({ existing: onDisk, packs, id: ids[i], company: "RecordPoint", role: roles[i] });
    packs[ids[i]] = { folder: placed.join("/") };
    if (!onDisk.includes(placed[0])) onDisk.push(placed[0]);
  }
  const folders = Object.values(packs).map((p) => p.folder.toLowerCase());
  check("five advertisements, four of them for the same role, have five different folders", new Set(folders).size === 5, JSON.stringify(packs));
  check("the first has the company folder", packs["one-aaaaaaaa"].folder === "RecordPoint");
}

// --- a manifest from the server -------------------------------------------------------

{
  const ok = coerceManifest({ id: "rp-1", company: "RecordPoint", role: "Analyst", made_at: "2026-10-18T01:00:00.000Z", files: [{ name: "JD.txt", kind: "jd", bytes: 3 }], apply_url: "" });
  check("a well-formed manifest is accepted", ok !== null && ok.files.length === 1);
  check("a manifest with no files array is not", coerceManifest({ id: "rp-1", company: "R", role: "A", made_at: "2026-10-18T01:00:00.000Z" }) === null);
  check("an id that could name a path is not", coerceManifest({ id: "../x", company: "R", role: "A", made_at: "2026-10-18T01:00:00.000Z", files: [] }) === null);
  check("a made_at that is not a date is not", coerceManifest({ id: "rp-1", company: "R", role: "A", made_at: "yesterday", files: [] }) === null);
  check("a file with no size is not", coerceManifest({ id: "rp-1", company: "R", role: "A", made_at: "2026-10-18T01:00:00.000Z", files: [{ name: "JD.txt", kind: "jd" }] }) === null);
  check("null is not", coerceManifest(null) === null);
}

// --- paths and printing ---------------------------------------------------------------

check("a path inside the directory is inside", insideDirectory(join(tmpdir(), "v"), join(tmpdir(), "v", "A", "b.txt")));
check("the directory itself is not a file inside it", !insideDirectory(join(tmpdir(), "v"), join(tmpdir(), "v")));
check("a sibling that shares a prefix is outside", !insideDirectory(join(tmpdir(), "v"), join(tmpdir(), "v2", "b.txt")));
check("a path that climbs out is outside", !insideDirectory(join(tmpdir(), "v"), join(tmpdir(), "v", "..", "b.txt")));
check("printing removes a terminal escape", !/\u001b/.test(printable("Acme\u001b[2J\u001b]0;pwned\u0007 Pty")) && printable("Acme\u001b[2J").includes("Acme"));
check("and a newline, so one name is one line", !/[\r\n]/.test(printable("a\r\nb")));
check("and is bounded", printable("x".repeat(500)).length <= 130);

// --- the letter PDF -----------------------------------------------------------------

check("the PDF is named for the letter", letterPdfNameFor("Sam-Example-Cover-Letter-A-B.json") === "Sam-Example-Cover-Letter-A-B.pdf");
check("including a beside copy", letterPdfNameFor("Sam-Example-Cover-Letter-A-B (Seeker 2026-10-18).json") === "Sam-Example-Cover-Letter-A-B (Seeker 2026-10-18).pdf");
check("a letter that is already in the vault with its PDF is not rendered again", letterPdfAction({ letterAction: "same", pdfOnDisk: true }) === "skip");
check("a letter already in the vault with no PDF is rendered", letterPdfAction({ letterAction: "same", pdfOnDisk: false }) === "render");
check("a letter written now is rendered", letterPdfAction({ letterAction: "new", pdfOnDisk: false }) === "render");
check("and a letter written beside his is rendered even when a PDF of that name exists", letterPdfAction({ letterAction: "beside", pdfOnDisk: true }) === "render");

// --- the renderer the pull calls ------------------------------------------------------

{
  const work = await mkdtemp(join(tmpdir(), "seeker-pull-render-"));
  try {
    const letter = {
      sender: { name: "Sam Example", contact: "danny@example.com" },
      recipient: "Hiring Manager",
      company: "RecordPoint",
      job_title: "Data Analyst",
      date: "18 October 2026",
      greeting: "Dear Hiring Manager,",
      paragraphs: ["First paragraph.", "Second paragraph."],
      sign_off: "Kind regards,",
      source_of_truth_blocks: ["block:work-x"],
      template: "sans",
    };
    await writeFile(join(work, "letter.json"), JSON.stringify(letter), "utf8");
    let tex = "";
    const compile: LetterCompiler = async (dir, texFile) => {
      tex = await readFile(join(dir, texFile), "utf8");
      await writeFile(join(dir, texFile.replace(/\.tex$/, ".pdf")), "%PDF-1.4\n% stub\n%%EOF\n");
      return { ok: true, log: "" };
    };
    const done = await renderLetterFile(join(work, "letter.json"), join(work, "out.pdf"), { compile });
    check("a pack's letter file renders to the output path", done.ok && (await readFile(join(work, "out.pdf"), "utf8")).startsWith("%PDF"), done.detail);
    check("through the one letter template code", tex.includes("First paragraph.") && tex.includes("Sam Example"));

    const failing: LetterCompiler = async () => ({ ok: false, log: "! Undefined control sequence.\nl.12 \\oops" });
    const bad = await renderLetterFile(join(work, "letter.json"), join(work, "none.pdf"), { compile: failing });
    check("a compile failure is reported with its reason and writes nothing", !bad.ok && /Undefined control sequence/.test(bad.detail) && (await stat(join(work, "none.pdf")).then(() => false, () => true)), bad.detail);

    await writeFile(join(work, "broken.json"), "{ not json", "utf8");
    const unreadable = await renderLetterFile(join(work, "broken.json"), join(work, "none2.pdf"), { compile });
    check("a letter file that will not read is reported", !unreadable.ok && /letter/i.test(unreadable.detail), unreadable.detail);

    await writeFile(join(work, "thin.json"), JSON.stringify({ paragraphs: ["x"] }), "utf8");
    const thin = await renderLetterFile(join(work, "thin.json"), join(work, "none3.pdf"), { compile });
    check("and one that is not a letter", !thin.ok, thin.detail);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

{
  const rootScripts = (JSON.parse(await readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
  check("the root package.json runs the pull", rootScripts["pull-applications"] === "node scripts/pull-applications.mjs", String(rootScripts["pull-applications"]));
}

// --- the whole pull, against a real server on this machine -----------------------------

interface ServedFile {
  kind: string;
  data: Buffer | string;
  /** What the manifest says; defaults to the data's length. */
  listedBytes?: number;
}

interface ServedPack {
  id: string;
  company: string;
  role: string;
  made_at: string;
  files: Record<string, ServedFile>;
}

interface Served {
  packs: ServedPack[];
  unreadable: string[];
  /** Answer every request with this status and no body, when set. */
  status: number | null;
  /** Answer the list with this text instead of JSON, when set. */
  rawList: string | null;
  /** Answer every request for a pack file with this status, when set. */
  filesStatus: number | null;
  requests: Array<{ path: string; auth: string | undefined }>;
}

const TOKEN = "seeker_pat_0123456789abcdef0123456789abcdef";

function manifestOf(pack: ServedPack): Record<string, unknown> {
  return {
    id: pack.id,
    company: pack.company,
    role: pack.role,
    made_at: pack.made_at,
    made_by: "test",
    research_digest: null,
    apply_url: "",
    files: Object.entries(pack.files).map(([name, f]) => ({ name, kind: f.kind, bytes: f.listedBytes ?? Buffer.byteLength(f.data) })),
  };
}

async function startServer(served: Served): Promise<{ url: string; stop: () => Promise<void> }> {
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    served.requests.push({ path: `${url.pathname}${url.search}`, auth: req.headers.authorization });
    if (served.status !== null) {
      res.statusCode = served.status;
      res.end("{}");
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: "not_signed_in" }));
      return;
    }
    if (url.searchParams.get("profile") !== "danny") {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "no_such_profile" }));
      return;
    }
    if (url.pathname === "/api/applications") {
      res.setHeader("content-type", "application/json");
      res.end(served.rawList ?? JSON.stringify({ packs: served.packs.map(manifestOf), unreadable: served.unreadable }));
      return;
    }
    const match = /^\/api\/jobs\/([^/]+)\/application\/files\/([^/]+)$/.exec(url.pathname);
    if (match !== null) {
      if (served.filesStatus !== null) {
        res.statusCode = served.filesStatus;
        res.end("{}");
        return;
      }
      const pack = served.packs.find((p) => p.id === decodeURIComponent(match[1]));
      const file = pack?.files[decodeURIComponent(match[2])];
      if (file === undefined) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "no_such_file" }));
        return;
      }
      res.setHeader("content-type", "application/octet-stream");
      res.end(file.data);
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function fresh(): Served {
  return { packs: [], unreadable: [], status: null, rawList: null, filesStatus: null, requests: [] };
}

/** Every file under a directory, relative, with `/`, sorted. */
async function listAll(root: string, base = root): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await listAll(full, base)));
    else out.push(full.slice(base.length + 1).replace(/\\/g, "/"));
  }
  return out.sort();
}

const LETTER_JSON = JSON.stringify({
  sender: { name: "Sam Example", contact: "danny@example.com" },
  recipient: "Hiring Manager",
  company: "RecordPoint Pty Ltd",
  job_title: "Data Analyst",
  date: "18 October 2026",
  greeting: "Dear Hiring Manager,",
  paragraphs: ["One.", "Two."],
  sign_off: "Kind regards,",
  source_of_truth_blocks: ["block:work-x"],
  template: "sans",
});

function recordPoint(madeAt: string, notes: string, letter = LETTER_JSON): ServedPack {
  return {
    id: "recordpoint-data-analyst-1a2b3c4d",
    company: "RecordPoint Pty Ltd",
    role: "Data Analyst",
    made_at: madeAt,
    files: {
      "JD.txt": { kind: "jd", data: "Data Analyst\nRecordPoint\r\n<script>alert(1)</script> [[a note]] ![[embed]] \u001b[2Jé\n" },
      "Research notes.md": { kind: "notes", data: notes },
      "Sam-Example-Data-Analyst-RecordPoint.txt": { kind: "resume-txt", data: "Sam Example\nResume text\n" },
      "Sam-Example-Data-Analyst-RecordPoint.pdf": { kind: "resume-pdf", data: Buffer.from("%PDF-1.4\n% resume\n%%EOF\n") },
      "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.json": { kind: "letter-json", data: letter },
      "Application answers.md": { kind: "answers", data: "# RecordPoint - answers\n\n- **Question:** `x`\n" },
    },
  };
}

interface Run {
  code: number;
  out: string;
  stdout: string[];
  renders: number;
}

let renderCount = 0;
let pdflatexHere = true;
/** Runs while the letter is being rendered, which is after the plan is made and before anything is written. */
let duringRender: (() => Promise<void>) | null = null;

async function runPull(vault: string, url: string, token = TOKEN, day = new Date(2026, 9, 18, 10, 0, 0)): Promise<Run> {
  const stdout: string[] = [];
  renderCount = 0;
  const code = await pull(
    { url, token, profile: "danny", vault },
    {
      log: (line: string) => stdout.push(line),
      now: () => day,
      pdflatexAvailable: async () => pdflatexHere,
      renderLetter: async () => {
        renderCount += 1;
        if (duringRender !== null) await duringRender();
        // A different PDF every time, as pdflatex's are (a creation date and an id).
        return { ok: true, pdf: Buffer.from(`%PDF-1.4\n% rendered ${renderCount} ${Math.random()}\n%%EOF\n`), detail: "" };
      },
    },
  );
  return { code, out: stdout.join("\n"), stdout, renders: renderCount };
}

async function scratch(): Promise<{ root: string; vault: string }> {
  const root = await mkdtemp(join(tmpdir(), "seeker-pull-"));
  const vault = join(root, "vault");
  await mkdir(vault, { recursive: true });
  return { root, vault };
}

async function readAllBytes(root: string): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for (const rel of await listAll(root)) out.push(await readFile(join(root, rel)));
  return out;
}

// A first pull, into a vault that has his folder and his edits already. The company folder is his (the
// record has no pack in it), so the pack goes in a folder for the role inside it (final review D, M5);
// here he has made that role folder too, with his edited notes in it.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "Server notes v1\n")];
  const server = await startServer(served);
  try {
    await mkdir(join(vault, "RecordPoint", "Data Analyst"), { recursive: true });
    await writeFile(join(vault, "RecordPoint", "Data Analyst", "Research notes.md"), "MY EDITED NOTES\n");
    await writeFile(join(vault, "RecordPoint", "Data Analyst", "My own file.txt"), "mine\n");
    await mkdir(join(vault, "Xero"), { recursive: true });
    await writeFile(join(vault, "Xero", "JD.txt"), "xero\n");

    const first = await runPull(vault, server.url);
    check("the first pull succeeds", first.code === 0, first.out);
    const folder = join(vault, "RecordPoint", "Data Analyst");
    check("it reuses his existing folder rather than making RecordPoint Pty Ltd", !(await listAll(vault)).some((f) => f.startsWith("RecordPoint Pty Ltd/")), (await listAll(vault)).join(","));
    check("and goes in the role's folder inside it, not beside his files in the company's", !(await listAll(vault)).includes("RecordPoint/JD.txt"), (await listAll(vault)).join(","));
    check("the advertisement is written", (await readFile(join(folder, "JD.txt"))).length > 0);
    check("his edited notes are untouched", (await readFile(join(folder, "Research notes.md"), "utf8")) === "MY EDITED NOTES\n");
    check("the server's notes sit beside them", (await readFile(join(folder, "Research notes (Seeker 2026-10-18).md"), "utf8")) === "Server notes v1\n");
    check("his own file is still there", (await readFile(join(folder, "My own file.txt"), "utf8")) === "mine\n");
    check("another employer's folder is untouched", (await readFile(join(vault, "Xero", "JD.txt"), "utf8")) === "xero\n" && (await readdir(join(vault, "Xero"))).length === 1);

    const jd = await readFile(join(folder, "JD.txt"));
    check("employer text is written byte for byte, markup and escapes and all", jd.equals(Buffer.from("Data Analyst\nRecordPoint\r\n<script>alert(1)</script> [[a note]] ![[embed]] \u001b[2Jé\n", "utf8")));
    check("the answers file likewise", (await readFile(join(folder, "Application answers.md"), "utf8")) === "# RecordPoint - answers\n\n- **Question:** `x`\n");
    check("the resume PDF arrives as the bytes it was", (await readFile(join(folder, "Sam-Example-Data-Analyst-RecordPoint.pdf"), "utf8")).startsWith("%PDF-1.4\n% resume"));

    check("the letter's PDF is rendered here", (await readFile(join(folder, "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.pdf"), "utf8")).includes("rendered 1"), (await listAll(vault)).join(","));
    check("and it is said", /render/i.test(first.out) && /Sam-Example-Cover-Letter-Data-Analyst-RecordPoint\.pdf/.test(first.out), first.out);
    check("what was kept is said, with the name the new copy took", /kept/i.test(first.out) && first.out.includes("Research notes (Seeker 2026-10-18).md"), first.out);
    check("the pull is recorded", (await readFile(join(vault, ".seeker-pulled.json"), "utf8")).includes("recordpoint-data-analyst-1a2b3c4d"));
    check("deleting nothing is said", /deletes? nothing|nothing (was )?deleted/i.test(first.out), first.out);

    check("every request carried the token as a bearer", served.requests.length > 0 && served.requests.every((r) => r.auth === `Bearer ${TOKEN}`));
    check("and named the profile", served.requests.every((r) => r.path.includes("profile=danny")));
    check("the token is not in anything printed", !first.out.includes(TOKEN) && !first.out.includes("0123456789abcdef"));
    check("nor in any file written", !(await readAllBytes(root)).some((b) => b.includes(Buffer.from(TOKEN)) || b.includes(Buffer.from("0123456789abcdef0123456789abcdef"))));
    check("nothing was written outside the vault", (await readdir(root)).join() === "vault");

    // A second pull of the same pack: nothing is fetched but the list, nothing renders.
    const requestsBefore = served.requests.length;
    const before = (await listAll(vault)).join("|");
    const second = await runPull(vault, server.url);
    check("a second pull succeeds", second.code === 0, second.out);
    check("and fetches only the list", served.requests.length === requestsBefore + 1 && served.requests[requestsBefore].path.startsWith("/api/applications"), String(served.requests.length - requestsBefore));
    check("and says there is nothing new", /nothing (new )?to pull|already pulled|up to date/i.test(second.out), second.out);
    check("and changes no file", (await listAll(vault)).join("|") === before);
    check("and renders nothing", second.renders === 0);

    // The Pi remakes the pack: new notes, a changed letter. What the pull wrote and
    // he has not touched is replaced; what is his stays his.
    const letterJson = "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.json";
    const letterPdf = "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.pdf";
    const pdfBefore = await readFile(join(folder, letterPdf));
    const filesBefore = (await listAll(folder)).join("|");
    served.packs = [recordPoint("2026-10-18T05:00:00.000Z", "Server notes v2\n", LETTER_JSON.replace("One.", "One, changed."))];
    const third = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 18, 15, 0, 0));
    check("a remade pack is pulled again", third.code === 0 && served.requests.some((r) => r.path.includes("/files/")), third.out);
    check("his notes are still his", (await readFile(join(folder, "Research notes.md"), "utf8")) === "MY EDITED NOTES\n");
    check("the pull's own copy of the notes is replaced, not shadowed by a numbered one", (await readFile(join(folder, "Research notes (Seeker 2026-10-18).md"), "utf8")) === "Server notes v2\n" && !(await listAll(folder)).some((f) => f.includes("2026-10-18 2")), (await listAll(vault)).join(","));
    check("the letter it wrote is replaced in place", (await readFile(join(folder, letterJson), "utf8")).includes("One, changed."), (await listAll(vault)).join(","));
    check("with no beside copy of the letter", !(await listAll(folder)).some((f) => /Cover-Letter.*\(Seeker/.test(f)), (await listAll(folder)).join(","));
    check("and its PDF is rendered again and replaced in place", third.renders === 1 && !(await readFile(join(folder, letterPdf))).equals(pdfBefore), `${third.renders}`);
    check("no file was added by the remake", (await listAll(folder)).join("|") === filesBefore, (await listAll(folder)).join(","));
    check("the unchanged files are not written again", /same\s+JD\.txt/.test(third.out), third.out);
    check("and the replacements are said", /replaced\s+Sam-Example-Cover-Letter/.test(third.out) && /replaced\s+Research notes \(Seeker/.test(third.out), third.out);
    check("the remade pack is recorded as pulled", (await readFile(join(vault, ".seeker-pulled.json"), "utf8")).includes("2026-10-18T05:00:00.000Z"));
    check("with the sha256 of each file the pull wrote", /"JD\.txt": "[0-9a-f]{64}"/.test(await readFile(join(vault, ".seeker-pulled.json"), "utf8")));

    // A remake that changes nothing about the letter must not render it again.
    served.packs = [recordPoint("2026-10-19T05:00:00.000Z", "Server notes v3\n", LETTER_JSON.replace("One.", "One, changed."))];
    const fourth = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 19, 9, 0, 0));
    check("a remade pack with the same letter does not render it again", fourth.code === 0 && fourth.renders === 0, `${fourth.renders} ${fourth.out}`);
    check("his notes are still his after another remake", (await readFile(join(folder, "Research notes.md"), "utf8")) === "MY EDITED NOTES\n");
    check("the notes copy from the day before is left, and the new one takes today's tag", (await readFile(join(folder, "Research notes (Seeker 2026-10-18).md"), "utf8")) === "Server notes v2\n" && (await readFile(join(folder, "Research notes (Seeker 2026-10-19).md"), "utf8")) === "Server notes v3\n", (await listAll(folder)).join(","));
    check("and there is still one letter PDF of the pull's own", (await listAll(folder)).filter((f) => /Cover-Letter.*\.pdf$/.test(f)).join() === letterPdf, (await listAll(folder)).join(","));

    // He edits what the pull wrote; the next remake leaves it alone and puts its version beside.
    await writeFile(join(folder, letterJson), `${await readFile(join(folder, letterJson), "utf8")}\nMY OWN LINE\n`);
    await writeFile(join(folder, "Sam-Example-Data-Analyst-RecordPoint.txt"), "MY EDITED RESUME\n");
    const mine = await readFile(join(folder, letterJson), "utf8");
    const pdfNow = await readFile(join(folder, letterPdf));
    const resumePack = recordPoint("2026-10-20T05:00:00.000Z", "Server notes v3\n", LETTER_JSON.replace("One.", "One, changed again."));
    resumePack.files["Sam-Example-Data-Analyst-RecordPoint.txt"] = { kind: "resume-txt", data: "Sam Example\nResume text v2\n" };
    served.packs = [resumePack];
    const fifth = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 20, 9, 0, 0));
    check("a file he edited after the pull is not overwritten", fifth.code === 0 && (await readFile(join(folder, letterJson), "utf8")) === mine && (await readFile(join(folder, "Sam-Example-Data-Analyst-RecordPoint.txt"), "utf8")) === "MY EDITED RESUME\n", fifth.out);
    check("the new letter sits beside his edit", (await readFile(join(folder, "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint (Seeker 2026-10-20).json"), "utf8")).includes("One, changed again."), (await listAll(folder)).join(","));
    check("and the new resume text beside his", (await readFile(join(folder, "Sam-Example-Data-Analyst-RecordPoint (Seeker 2026-10-20).txt"), "utf8")) === "Sam Example\nResume text v2\n", (await listAll(folder)).join(","));
    check("the letter's PDF is rendered for the new letter, beside, and the old PDF is untouched", fifth.renders === 1 && (await readFile(join(folder, letterPdf))).equals(pdfNow) && (await listAll(folder)).includes("Sam-Example-Cover-Letter-Data-Analyst-RecordPoint (Seeker 2026-10-20).pdf"), (await listAll(folder)).join(","));
    check("a second remake the same day puts no further copy beside, it replaces its own", (await (async () => {
      resumePack.made_at = "2026-10-20T06:00:00.000Z";
      resumePack.files["Sam-Example-Data-Analyst-RecordPoint.txt"] = { kind: "resume-txt", data: "Sam Example\nResume text v3\n" };
      const sixth = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 20, 11, 0, 0));
      const names = await listAll(folder);
      return sixth.code === 0 && (await readFile(join(folder, "Sam-Example-Data-Analyst-RecordPoint (Seeker 2026-10-20).txt"), "utf8")) === "Sam Example\nResume text v3\n" && !names.some((f) => f.includes("2026-10-20 2")) && (await readFile(join(folder, "Sam-Example-Data-Analyst-RecordPoint.txt"), "utf8")) === "MY EDITED RESUME\n";
    })()));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// Without pdflatex: the PDF is left out, it is said, and a later pull fills it in.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  const server = await startServer(served);
  try {
    pdflatexHere = false;
    const first = await runPull(vault, server.url);
    check("without pdflatex the pull still succeeds", first.code === 0, first.out);
    check("and says there is no pdflatex", /pdflatex/i.test(first.out), first.out);
    check("and leaves the letter PDF out", !(await listAll(vault)).some((f) => /Cover-Letter.*\.pdf$/.test(f)), (await listAll(vault)).join(","));
    check("but still writes the letter itself", (await listAll(vault)).some((f) => /Cover-Letter.*\.json$/.test(f)));
    check("and renders nothing", first.renders === 0);

    pdflatexHere = true;
    const later = await runPull(vault, server.url);
    check("once pdflatex is on the PATH the same pack is pulled again", later.code === 0 && later.renders === 1, `${later.renders} ${later.out}`);
    check("and the letter PDF appears", (await listAll(vault)).some((f) => /Cover-Letter.*\.pdf$/.test(f)));
    check("without writing the pack's other files twice", (await listAll(vault)).filter((f) => f.endsWith("JD.txt")).length === 1);
    const settled = await runPull(vault, server.url);
    check("and then it is settled", /nothing (new )?to pull|already pulled|up to date/i.test(settled.out) && settled.renders === 0, settled.out);
  } finally {
    pdflatexHere = true;
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A pack that carries its own letter PDF is not rendered over.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const pack = recordPoint("2026-10-18T01:00:00.000Z", "notes\n");
  pack.files["Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.pdf"] = { kind: "letter-pdf", data: Buffer.from("%PDF-1.4\n% from the pack\n%%EOF\n") };
  served.packs = [pack];
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    check("a pack with its own letter PDF is written as it is", run.code === 0 && run.renders === 0 && (await readFile(join(vault, "RecordPoint Pty Ltd", "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.pdf"), "utf8")).includes("from the pack"), run.out);
    check("and a new company is a new folder named as written", (await readdir(vault)).includes("RecordPoint Pty Ltd"));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// The server refuses the token.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url, "seeker_pat_wrong_token_value_0000");
    check("a refused token stops the pull", run.code !== 0, run.out);
    check("and says how to make one", /token/i.test(run.out) && /(AI page|Make a token)/i.test(run.out) && /SEEKER_TOKEN/.test(run.out), run.out);
    check("and says it was refused", /401|refused|not accepted/i.test(run.out), run.out);
    check("after one request, not one per pack", served.requests.length === 1, String(served.requests.length));
    check("the wrong token is not printed either", !run.out.includes("wrong_token_value"));
    check("and nothing is written", (await listAll(vault)).length === 0, (await listAll(vault)).join(","));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// The server could not read some packs, and says which.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  served.unreadable = ["broken-pack-1", "broken-pack-2"];
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    check("each pack the server could not read is named", run.out.includes("broken-pack-1") && run.out.includes("broken-pack-2") && (run.out.match(/could not be read on the server/g) ?? []).length >= 2, run.out);
    check("and the run does not report success", run.code !== 0, run.out);
    check("the packs it could read are still pulled", (await listAll(vault)).some((f) => f.endsWith("JD.txt")));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// Nothing on the server at all.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    check("an empty server is a clean run that says so", run.code === 0 && /no (application )?packs|nothing/i.test(run.out), run.out);
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// An answer that is not the list is never read as an empty list.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const server = await startServer(served);
  try {
    for (const [name, body] of [
      ["text that is not JSON", "<html>login</html>"],
      ["JSON with no packs", JSON.stringify({ unreadable: [] })],
      ["packs that are not a list", JSON.stringify({ packs: "none", unreadable: [] })],
      ["a bare list", JSON.stringify([])],
    ] as const) {
      served.rawList = body;
      const run = await runPull(vault, server.url);
      check(`${name} fails the run instead of reading as nothing to pull`, run.code !== 0 && /unexpected|could not read|not a list|not what/i.test(run.out), run.out);
    }
    served.rawList = null;
    served.status = 500;
    const failing = await runPull(vault, server.url);
    check("a server error fails the run and says the status", failing.code !== 0 && /500/.test(failing.out), failing.out);
    served.status = 404;
    const missing = await runPull(vault, server.url);
    check("an unknown profile says so", missing.code !== 0 && /404/.test(missing.out), missing.out);
    check("and nothing is written for any of them", (await listAll(vault)).length === 0);
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// An unreachable server.
{
  const { root, vault } = await scratch();
  try {
    const run = await runPull(vault, "http://127.0.0.1:9");
    check("an unreachable server fails the run with a reason", run.code !== 0 && /could not reach/i.test(run.out), run.out);
    check("and the token is not in the reason", !run.out.includes(TOKEN));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Names from the server that could leave the vault, or that Windows will not hold.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const good = recordPoint("2026-10-18T01:00:00.000Z", "notes\n");
  const evilCompany = recordPoint("2026-10-18T02:00:00.000Z", "x");
  evilCompany.id = "evil-company-1";
  evilCompany.company = "../..";
  const device = recordPoint("2026-10-18T02:00:00.000Z", "x");
  device.id = "device-company-1";
  device.company = "CON";
  const evilFile = recordPoint("2026-10-18T02:00:00.000Z", "x");
  evilFile.id = "evil-file-1";
  evilFile.company = "Fine Company";
  evilFile.files["..\\..\\boom.txt"] = { kind: "notes", data: "boom" };
  const slash = recordPoint("2026-10-18T02:00:00.000Z", "x");
  slash.id = "slash-file-1";
  slash.company = "Slash Company";
  slash.files["../up.txt"] = { kind: "notes", data: "up" };
  const reserved = recordPoint("2026-10-18T02:00:00.000Z", "x");
  reserved.id = "reserved-file-1";
  reserved.company = "Reserved Company";
  reserved.files["NUL.txt"] = { kind: "notes", data: "nul" };
  const badId = recordPoint("2026-10-18T02:00:00.000Z", "x");
  badId.id = "../../etc";
  const ansi = recordPoint("2026-10-18T03:00:00.000Z", "x");
  ansi.id = "ansi-company-1";
  ansi.company = "Ansi\u001b[31m Red\u001b]0;pwned\u0007 Co";
  served.packs = [good, evilCompany, device, evilFile, slash, reserved, badId, ansi];
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    check("the run reports a failure", run.code !== 0, run.out);
    check("the good pack is still pulled", (await listAll(vault)).some((f) => f.startsWith("RecordPoint Pty Ltd/") && f.endsWith("JD.txt")));
    const all = await listAll(root);
    check("nothing outside the vault was written", all.every((f) => f.startsWith("vault/")), all.join(","));
    check("nothing named for the escape exists", !all.some((f) => /evil|boom|up\.txt|etc/i.test(f)), all.join(","));
    check("no folder for the device name", !all.some((f) => /^vault\/con\//i.test(f)));
    check("a refused company is named", /evil-company-1/.test(run.out) && /device-company-1/.test(run.out), run.out);
    check("a refused file is named and refused whole", /evil-file-1/.test(run.out) && /slash-file-1/.test(run.out) && /reserved-file-1/.test(run.out), run.out);
    check("a pack whose file was refused writes none of its files", !all.some((f) => /Fine Company|Slash Company|Reserved Company/.test(f)), all.join(","));
    check("a refused pack is not recorded as pulled", !(await readFile(join(vault, ".seeker-pulled.json"), "utf8")).includes("evil-"));
    check("a bad id is refused", /refus/i.test(run.out) && (run.out.match(/refus/gi) ?? []).length >= 5, run.out);
    check("a terminal escape in a company name is not printed", !/[\u001b\u0007]/.test(run.out), JSON.stringify(run.out.slice(0, 400)));
    check("its folder has the escape taken out of it as well", (await readdir(vault)).every((n) => !/[\u0000-\u001f]/.test(n)));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A record written before the pull kept hashes: nothing it recorded is lost, and every file in it is his.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "Server notes v1\n")];
  const server = await startServer(served);
  try {
    const first = await runPull(vault, server.url);
    check("a first pull writes the pack", first.code === 0, first.out);
    const folder = join(vault, "RecordPoint Pty Ltd");

    // Rewrite the record as the version 1 format would have held it, plus another employer's entry.
    const current = JSON.parse(await readFile(join(vault, ".seeker-pulled.json"), "utf8")) as { packs: Record<string, Record<string, unknown>> };
    const entry = current.packs["recordpoint-data-analyst-1a2b3c4d"];
    const oldFormat = {
      version: 1,
      packs: {
        "recordpoint-data-analyst-1a2b3c4d": { made_at: entry.made_at, folder: entry.folder, pulled_on: entry.pulled_on, letter_pdf: entry.letter_pdf },
        "xero-old-1": { made_at: "2026-09-01T01:00:00.000Z", folder: "Xero", pulled_on: "2026-09-02", letter_pdf: "included" },
      },
    };
    await writeFile(join(vault, ".seeker-pulled.json"), JSON.stringify(oldFormat, null, 2));

    served.packs = [recordPoint("2026-10-18T05:00:00.000Z", "Server notes v2\n")];
    const second = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 18, 15, 0, 0));
    check("a remade pack whose files were written before hashes were kept is pulled", second.code === 0 && /1 to pull/.test(second.out), second.out);
    check("none of them is replaced, however untouched it looks: the new notes sit beside", (await readFile(join(folder, "Research notes.md"), "utf8")) === "Server notes v1\n" && (await readFile(join(folder, "Research notes (Seeker 2026-10-18).md"), "utf8")) === "Server notes v2\n", (await listAll(folder)).join(","));
    const migrated = JSON.parse(await readFile(join(vault, ".seeker-pulled.json"), "utf8")) as { version: number; packs: Record<string, { made_at: string; folder: string; pulled_on: string; letter_pdf: string; files: Record<string, string> }> };
    check("the record is written in the new format", migrated.version === 2);
    check("with the entry for the pack it did not touch exactly as it was", JSON.stringify(migrated.packs["xero-old-1"]) === JSON.stringify({ made_at: "2026-09-01T01:00:00.000Z", folder: "Xero", pulled_on: "2026-09-02", letter_pdf: "included", files: {} }), JSON.stringify(migrated.packs["xero-old-1"]));
    check("and the pulled pack's hashes now recorded", Object.keys(migrated.packs["recordpoint-data-analyst-1a2b3c4d"].files).includes("Research notes (Seeker 2026-10-18).md"));
    check("the pack that is not on the server is not pulled or touched", !(await listAll(vault)).some((f) => f.startsWith("Xero/")));

    // From here the copy it wrote is known, so the next remake that day replaces it.
    served.packs = [recordPoint("2026-10-18T06:00:00.000Z", "Server notes v3\n")];
    const third = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 18, 16, 0, 0));
    check("once recorded, the pull's own beside copy is replaced", third.code === 0 && (await readFile(join(folder, "Research notes (Seeker 2026-10-18).md"), "utf8")) === "Server notes v3\n" && (await readFile(join(folder, "Research notes.md"), "utf8")) === "Server notes v1\n", third.out);
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A record that will not read stops the run, whatever way it is wrong.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  const server = await startServer(served);
  try {
    const sha = "b".repeat(64);
    const wrong: Array<[string, string]> = [
      ["an unknown version", JSON.stringify({ version: 3, packs: {} })],
      ["a hash that is not a sha256", JSON.stringify({ version: 2, packs: { "rp-1": { made_at: "t", folder: "A", pulled_on: "d", letter_pdf: "none", files: { "JD.txt": "zz" } } } })],
      ["a pack that is filed outside the vault", JSON.stringify({ version: 2, packs: { "rp-1": { made_at: "t", folder: "../../outside", pulled_on: "d", letter_pdf: "none", files: { "JD.txt": sha } } } })],
      ["a new-format pack with no files", JSON.stringify({ version: 2, packs: { "rp-1": { made_at: "t", folder: "A", pulled_on: "d", letter_pdf: "none" } } })],
    ];
    for (const [name, text] of wrong) {
      await writeFile(join(vault, ".seeker-pulled.json"), text);
      const requestsBefore = served.requests.length;
      const run = await runPull(vault, server.url);
      check(`a record with ${name} stops the run`, run.code !== 0 && /seeker-pulled/.test(run.out), run.out);
      check("leaves it as it is", (await readFile(join(vault, ".seeker-pulled.json"), "utf8")) === text);
      check("and asks the server for nothing", served.requests.length === requestsBefore);
    }
    check("and writes no pack", (await listAll(vault)).join() === ".seeker-pulled.json");
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// Two advertisements at one employer: the first keeps the company's folder, the next gets a folder of its own.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const advert = (id: string, role: string, madeAt: string, jd: string): ServedPack => {
    const pack = recordPoint(madeAt, `${role} notes\n`);
    pack.id = id;
    pack.role = role;
    pack.files["JD.txt"] = { kind: "jd", data: jd };
    return pack;
  };
  const analyst = advert("recordpoint-data-analyst-1a2b3c4d", "Data Analyst", "2026-10-18T01:00:00.000Z", "JD of the data analyst\n");
  const business = advert("recordpoint-business-analyst-5e6f7a8b", "Business Analyst", "2026-10-18T02:00:00.000Z", "JD of the business analyst\n");
  const server = await startServer(served);
  try {
    // Newest first, as the server lists them; the earliest made is the first role and keeps the folder.
    served.packs = [business, analyst];
    const first = await runPull(vault, server.url);
    const all = await listAll(vault);
    check("both are pulled", first.code === 0 && /2 to pull/.test(first.out), first.out);
    check("the one made first has the company's folder", (await readFile(join(vault, "RecordPoint Pty Ltd", "JD.txt"), "utf8")) === "JD of the data analyst\n", all.join(","));
    check("the next has a folder for its role inside it", (await readFile(join(vault, "RecordPoint Pty Ltd", "Business Analyst", "JD.txt"), "utf8")) === "JD of the business analyst\n", all.join(","));
    check("neither JD was set beside the other", !all.some((f) => f.includes("(Seeker")), all.join(","));
    check("each folder holds one whole pack", all.filter((f) => f.startsWith("RecordPoint Pty Ltd/Business Analyst/")).length === 6 + 1, all.join(","));
    const record = JSON.parse(await readFile(join(vault, ".seeker-pulled.json"), "utf8")) as { packs: Record<string, { folder: string }> };
    check("the record says where each went", record.packs[analyst.id].folder === "RecordPoint Pty Ltd" && record.packs[business.id].folder === "RecordPoint Pty Ltd/Business Analyst", JSON.stringify(record));

    // The same role under another job id (a repost, another city) must not share the folder.
    const repost = advert("recordpoint-business-analyst-9c8d7e6f", "Business Analyst", "2026-10-19T01:00:00.000Z", "JD of the repost\n");
    served.packs = [repost, business, analyst];
    const second = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 19, 9, 0, 0));
    const afterRepost = await listAll(vault);
    check("an advertisement for a role another pack already has gets its own folder", second.code === 0 && (await readFile(join(vault, "RecordPoint Pty Ltd", "Business Analyst (9c8d7e6f)", "JD.txt"), "utf8")) === "JD of the repost\n", afterRepost.join(","));
    check("and the other two JDs are as they were", (await readFile(join(vault, "RecordPoint Pty Ltd", "Business Analyst", "JD.txt"), "utf8")) === "JD of the business analyst\n" && (await readFile(join(vault, "RecordPoint Pty Ltd", "JD.txt"), "utf8")) === "JD of the data analyst\n");
    check("three JDs, none beside another", !afterRepost.some((f) => f.includes("(Seeker")), afterRepost.join(","));

    // A remake goes where the pack already is, not wherever the rule would put it now.
    const remadeAnalyst = advert(analyst.id, "Data Analyst", "2026-10-20T01:00:00.000Z", "JD of the data analyst, changed\n");
    const remadeBusiness = advert(business.id, "Business Analyst", "2026-10-20T02:00:00.000Z", "JD of the business analyst, changed\n");
    served.packs = [remadeBusiness, remadeAnalyst, repost];
    const third = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 20, 9, 0, 0));
    const afterRemake = await listAll(vault);
    check("the first role's remake stays in the company folder and replaces its own JD", third.code === 0 && (await readFile(join(vault, "RecordPoint Pty Ltd", "JD.txt"), "utf8")) === "JD of the data analyst, changed\n", third.out);
    check("the second role's remake stays in its role folder", (await readFile(join(vault, "RecordPoint Pty Ltd", "Business Analyst", "JD.txt"), "utf8")) === "JD of the business analyst, changed\n", afterRemake.join(","));
    check("and nothing moved or was copied beside", afterRemake.length === afterRepost.length && !afterRemake.some((f) => f.includes("(Seeker")), afterRemake.join(","));

    // A role that cannot be a folder name is refused by name; the others are not held up by it.
    const device = advert("recordpoint-con-00000001", "CON", "2026-10-21T01:00:00.000Z", "JD of the device\n");
    const slashes = advert("recordpoint-slashes-00000002", "A/B: Lead?", "2026-10-21T02:00:00.000Z", "JD of the slashes\n");
    const climb = advert("recordpoint-climb-00000003", "../..", "2026-10-21T03:00:00.000Z", "JD of the climb\n");
    served.packs = [climb, slashes, device, remadeBusiness, remadeAnalyst, repost];
    const fourth = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 21, 9, 0, 0));
    const afterOdd = await listAll(root);
    check("a role named like a device is refused by its pack's id", fourth.code !== 0 && /recordpoint-con-00000001/.test(fourth.out) && /role name/.test(fourth.out), fourth.out);
    check("and so is one that climbs out", /recordpoint-climb-00000003/.test(fourth.out));
    check("a role with characters Windows refuses is pulled into a folder without them", (await readFile(join(vault, "RecordPoint Pty Ltd", "AB Lead", "JD.txt"), "utf8")) === "JD of the slashes\n", afterOdd.join(","));
    check("nothing was written outside the vault, and no folder was made for the refused ones", afterOdd.every((f) => f.startsWith("vault/")) && !afterOdd.some((f) => /\/CON\/|climb/.test(f)), afterOdd.join(","));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A company folder of his own, which the record has no pack in, is not shared (final review D, M5): the
// first pack goes in a folder of its own for the role inside it, and what he made is untouched.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  const server = await startServer(served);
  try {
    await mkdir(join(vault, "RecordPoint"), { recursive: true });
    await writeFile(join(vault, "RecordPoint", "My earlier application.txt"), "mine\n");
    const run = await runPull(vault, server.url);
    const all = await listAll(vault);
    check(
      "a folder of his own with no pack of the record's in it is not shared: the pack goes in a role folder inside it",
      run.code === 0 && all.includes("RecordPoint/Data Analyst/JD.txt") && !all.includes("RecordPoint/JD.txt") && (await readFile(join(vault, "RecordPoint", "My earlier application.txt"), "utf8")) === "mine\n",
      all.join(","),
    );
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A file he saves while the pull is running is his, even if the plan took it for the pull's own.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  const server = await startServer(served);
  try {
    await runPull(vault, server.url);
    const folder = join(vault, "RecordPoint Pty Ltd");
    const letter = join(folder, "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint.json");
    served.packs = [recordPoint("2026-10-18T05:00:00.000Z", "notes\n", LETTER_JSON.replace("One.", "One, changed."))];
    duringRender = async () => {
      await writeFile(letter, "SAVED WHILE THE PULL RAN\n");
    };
    const run = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 18, 15, 0, 0));
    duringRender = null;
    check("the pull stops at a file that changed under it", run.code !== 0 && /changed while the pull was running/.test(run.out), run.out);
    check("and leaves what he saved", (await readFile(letter, "utf8")) === "SAVED WHILE THE PULL RAN\n");
    check("and does not record the pack as pulled", (await readFile(join(vault, ".seeker-pulled.json"), "utf8")).includes("2026-10-18T01:00:00.000Z"));
    const again = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 18, 16, 0, 0));
    check("the next run takes his saved file as his and puts the new letter beside it", again.code === 0 && (await readFile(letter, "utf8")) === "SAVED WHILE THE PULL RAN\n" && (await readFile(join(folder, "Sam-Example-Cover-Letter-Data-Analyst-RecordPoint (Seeker 2026-10-18).json"), "utf8")).includes("One, changed."), again.out);
  } finally {
    duringRender = null;
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A hidden folder of the vault is not an employer's folder, however its name reads.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const pack = recordPoint("2026-10-18T01:00:00.000Z", "notes\n");
  pack.company = "Obsidian";
  served.packs = [pack];
  const server = await startServer(served);
  try {
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await writeFile(join(vault, ".obsidian", "app.json"), "{}");
    const run = await runPull(vault, server.url);
    const all = await listAll(vault);
    check("a company named like the vault's settings folder gets a folder of its own", run.code === 0 && all.some((f) => f.startsWith("Obsidian/") && f.endsWith("JD.txt")), all.join(","));
    check("and the settings folder is untouched", (await readdir(join(vault, ".obsidian"))).join() === "app.json");
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A file that arrives at the wrong size is not written.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const pack = recordPoint("2026-10-18T01:00:00.000Z", "notes\n");
  pack.files["JD.txt"] = { kind: "jd", data: "short", listedBytes: 9999 };
  served.packs = [pack];
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    check("a file the wrong size fails the run", run.code !== 0 && /JD\.txt/.test(run.out) && /size|bytes|truncated/i.test(run.out), run.out);
    check("and the pack writes nothing at all", (await listAll(vault)).filter((f) => f !== ".seeker-pulled.json").length === 0, (await listAll(vault)).join(","));
    check("and is not recorded as pulled, so the next run tries again", !(await listAll(vault)).includes(".seeker-pulled.json") || !(await readFile(join(vault, ".seeker-pulled.json"), "utf8")).includes("recordpoint"));
    pack.files["JD.txt"] = { kind: "jd", data: "short" };
    const again = await runPull(vault, server.url);
    check("the next run pulls it", again.code === 0 && (await readFile(join(vault, "RecordPoint Pty Ltd", "JD.txt"), "utf8")) === "short", again.out);
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A record of earlier pulls that will not read stops the run: it is never an empty one.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  const server = await startServer(served);
  try {
    await writeFile(join(vault, ".seeker-pulled.json"), "{ half a file");
    const run = await runPull(vault, server.url);
    check("an unreadable record of pulls stops the run", run.code !== 0 && /seeker-pulled/.test(run.out), run.out);
    check("and writes nothing over it", (await readFile(join(vault, ".seeker-pulled.json"), "utf8")) === "{ half a file" && (await listAll(vault)).length === 1);
    check("without asking the server for any pack", !served.requests.some((r) => r.path.includes("/files/")));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// A vault that is not there is not created.
{
  const { root } = await scratch();
  const served = fresh();
  served.packs = [recordPoint("2026-10-18T01:00:00.000Z", "notes\n")];
  const server = await startServer(served);
  try {
    const run = await runPull(join(root, "no", "such", "vault"), server.url);
    check("a missing vault directory is a configuration error, not a reason to make one", run.code !== 0 && /VAULT_APPLICATIONS/.test(run.out) && (await readdir(root)).join() === "vault", run.out);
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// ============================================================================================
// Fix round 1 (the review of 1988e58)
// ============================================================================================

const ch = (code: number): string => String.fromCodePoint(code);

/** One advertisement at RecordPoint, with a JD of its own. */
function advertFor(id: string, role: string, madeAt: string, jd: string): ServedPack {
  const pack = recordPoint(madeAt, `${role} notes\n`);
  pack.id = id;
  pack.role = role;
  pack.files["JD.txt"] = { kind: "jd", data: jd };
  return pack;
}

// 5. Invisible characters: refused in a file name, taken out of a folder name, and seen the way printable sees them.
{
  const invisible = [0x200b, 0x200d, 0xfeff, 0x202e, 0x2066, 0x00ad, 0x0085, 0x009f, 0x2028, 0x2029];
  for (const code of invisible) {
    const hex = `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
    check(`${hex} in a file name is refused`, fileNameProblem(`a${ch(code)}b.txt`) !== null);
    check(`${hex} in a company name is taken out of its folder`, folderFor([], `Acme${ch(code)}Co`) === "AcmeCo");
    check(`${hex} in a role name is taken out of its folder`, roleFolderFor(`Data${ch(code)}Analyst`, "id-12345678", []) === "DataAnalyst");
    check(`${hex} is what printable hides`, printable(`a${ch(code)}b`) === "a?b");
  }
  check("an escape in a company name is still refused, not tidied", refusedFolder(`Ac${ch(0x1b)}me`));
  check("a company that is only invisible characters has no folder", refusedFolder(`${ch(0x200b)}${ch(0x202e)}`));
}

// 12. A leading dot or a run of dots is made safe, not refused for good.
{
  check("a company starting with a dot gets a usable folder", folderFor([], ".NET Solutions") === "NET Solutions");
  check("a run of dots collapses to one", folderFor([], "Foo... Inc") === "Foo. Inc");
  check("separators go before dots are looked at, so a climb is just a name", folderFor([], "../../evil") === "evil" && folderFor([], "a/../b") === "a.b");
  check("a leading-dot company is never a hidden folder", !folderFor([], ".obsidian").startsWith("."));
  check("a name of nothing but dots still has no folder", refusedFolder("..") && refusedFolder("...."));
  check("a role starting with a dot gets a usable folder", roleFolderFor(".Net Developer", "id-12345678", []) === "Net Developer");
  check("a file name keeps the stricter rule", fileNameProblem(".hidden") !== null && fileNameProblem("a..b.txt") !== null);
}

// 1. The company folder renamed after the first pull is still the folder that holds a pack.
{
  const base = { existing: ["RecordPoint"], id: "b-5e6f7a8b", company: "RecordPoint Pty Ltd", role: "Business Analyst" };
  check("a new pack goes in a role folder when the first pack's folder has been renamed", placeFor({ ...base, packs: { a: { folder: "RecordPoint Pty Ltd" } } }).join("/") === "RecordPoint/Business Analyst");
  check("a role folder recorded under the old name is still taken", placeFor({ ...base, packs: { a: { folder: "RecordPoint Pty Ltd" }, c: { folder: "RecordPoint Pty Ltd/Business Analyst" } } }).join("/") === "RecordPoint/Business Analyst (5e6f7a8b)");
  check("and the other way round, the folder renamed to carry the legal name", placeFor({ ...base, existing: ["RecordPoint Pty Ltd"], packs: { a: { folder: "RecordPoint" } } }).join("/") === "RecordPoint Pty Ltd/Business Analyst");
  check("a folder with another employer's key is not this one", placeFor({ ...base, existing: ["Xero"], packs: { a: { folder: "Xero" } } }).join("/") === "RecordPoint Pty Ltd");
}
{
  const { root, vault } = await scratch();
  const served = fresh();
  const analyst = advertFor("recordpoint-data-analyst-1a2b3c4d", "Data Analyst", "2026-10-18T01:00:00.000Z", "JD of the data analyst\n");
  const business = advertFor("recordpoint-business-analyst-5e6f7a8b", "Business Analyst", "2026-10-19T01:00:00.000Z", "JD of the business analyst\n");
  const server = await startServer(served);
  try {
    served.packs = [analyst];
    await runPull(vault, server.url);
    await rename(join(vault, "RecordPoint Pty Ltd"), join(vault, "RecordPoint"));
    served.packs = [business, analyst];
    const run = await runPull(vault, server.url, TOKEN, new Date(2026, 9, 19, 9, 0, 0));
    const all = await listAll(vault);
    check("a second role pulled after he renamed the company folder goes in a role folder of the renamed one", run.code === 0 && (await readFile(join(vault, "RecordPoint", "Business Analyst", "JD.txt"), "utf8")) === "JD of the business analyst\n", `${run.out}\n${all.join(",")}`);
    check("the first role's JD is where he left it, and neither is beside the other", (await readFile(join(vault, "RecordPoint", "JD.txt"), "utf8")) === "JD of the data analyst\n" && !all.some((f) => f.includes("(Seeker")), all.join(","));
    check("and no folder under the old name is made again", !all.some((f) => f.startsWith("RecordPoint Pty Ltd/")), all.join(","));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// 12 (whole pull): a company that starts with a dot or climbs is pulled into a folder inside the vault.
{
  const { root, vault } = await scratch();
  const served = fresh();
  const net = recordPoint("2026-10-18T01:00:00.000Z", "x");
  net.id = "net-solutions-1";
  net.company = ".NET Solutions";
  const climbing = recordPoint("2026-10-18T02:00:00.000Z", "x");
  climbing.id = "climbing-1";
  climbing.company = "../../evil";
  served.packs = [net, climbing];
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    const all = await listAll(root);
    check("both are pulled", run.code === 0, run.out);
    check("into folders inside the vault, named without the dots", all.includes("vault/NET Solutions/JD.txt") && all.includes("vault/evil/JD.txt"), all.join(","));
    check("and nothing outside it", all.every((f) => f.startsWith("vault/")), all.join(","));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// 2. Run through a junction, the command still runs.
{
  const { root, vault } = await scratch();
  const scripts = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
  const link = join(root, "linked-scripts");
  try {
    await symlink(scripts, link, "junction");
    const env: NodeJS.ProcessEnv = { ...process.env, VAULT_APPLICATIONS: vault, SEEKER_URL: "http://127.0.0.1:9" };
    delete env.SEEKER_TOKEN;
    const result = spawnSync(process.execPath, [join(link, "pull-applications.mjs")], { env, encoding: "utf8" });
    const text = `${result.stdout}${result.stderr}`;
    check("launched through a junction it still says what is missing and exits 2, not 0 in silence", result.status === 2 && /SEEKER_TOKEN/.test(text), `${result.status} ${text}`);
  } finally {
    // The junction itself, never what it points at.
    await rmdir(link).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}

// 3 and 4. A name that is there is never written over by a new file; a part file does not outlive a failure.
{
  const { root, vault } = await scratch();
  try {
    const folder = join(vault, "F");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "X.txt"), "his");
    let refusal = "";
    try {
      await writeNew(vault, folder, "X.txt", Buffer.from("the pull's"));
    } catch (err: unknown) {
      refusal = err instanceof Error ? err.message : String(err);
    }
    check("a new file is refused a name that is taken", /already exists/.test(refusal), refusal);
    check("and the file is as it was, with nothing left beside it", (await readFile(join(folder, "X.txt"), "utf8")) === "his" && (await readdir(folder)).join() === "X.txt");

    const both = await Promise.allSettled([writeNew(vault, folder, "Y.txt", Buffer.from("one")), writeNew(vault, folder, "Y.txt", Buffer.from("two"))]);
    const winners = both.filter((r) => r.status === "fulfilled").length;
    const written = await readFile(join(folder, "Y.txt"), "utf8");
    check("two writers of one new name: exactly one gets it", winners === 1 && (written === "one" || written === "two"), JSON.stringify(both.map((r) => r.status)));
    check("and the other leaves nothing behind", (await readdir(folder)).sort().join() === "X.txt,Y.txt", (await readdir(folder)).join());

    let overwrite = "";
    try {
      await writeOver(vault, folder, "X.txt", Buffer.from("the pull's"), "0".repeat(64));
    } catch (err: unknown) {
      overwrite = err instanceof Error ? err.message : String(err);
    }
    check("a replacement of a file that is no longer the pull's own is refused", /changed while the pull was running/.test(overwrite), overwrite);
    check("with the file as it was and no part file left in his folder", (await readFile(join(folder, "X.txt"), "utf8")) === "his" && (await readdir(folder)).sort().join() === "X.txt,Y.txt", (await readdir(folder)).join());

    // The record cannot be renamed into place when its name is a folder with something in it.
    await mkdir(join(vault, ".seeker-pulled.json"), { recursive: true });
    await writeFile(join(vault, ".seeker-pulled.json", "inside.txt"), "x");
    let recordFailure = false;
    try {
      await writeRecord(vault, { version: 2, packs: {} });
    } catch {
      recordFailure = true;
    }
    check("a record that cannot be written is an error", recordFailure);
    check("and leaves no part file in the vault", (await readdir(vault)).filter((n) => n.endsWith(".part")).length === 0, (await readdir(vault)).join());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// 6. A pack whose paths would pass the Windows limit is skipped by name, and the run goes on.
{
  const limit = pathTooLong(`C:\\${"a".repeat(100)}`, ["b".repeat(128) + ".txt"]);
  const fits = pathTooLong(`C:\\${"a".repeat(100)}`, ["b".repeat(127) + ".txt"]);
  check("the longest name that fits, with room for a beside copy's tag, is accepted", fits === null, String(fits));
  check("one character more is not", limit !== null && /259/.test(limit), String(limit));
  check("a short path is fine", pathTooLong("C:\\v\\Company", ["JD.txt", "Research notes.md"]) === null);
  check("every name is considered, not the first", pathTooLong(`C:\\${"a".repeat(100)}`, ["a.txt", "b".repeat(200)]) !== null);
}
{
  const { root, vault } = await scratch();
  const served = fresh();
  const long = recordPoint("2026-10-18T01:00:00.000Z", "x");
  long.id = "long-path-1";
  long.company = "Long ".repeat(22).trim();
  long.files[`${"n".repeat(150)}.txt`] = { kind: "notes", data: "x" };
  const fine = recordPoint("2026-10-18T02:00:00.000Z", "notes\n");
  served.packs = [long, fine];
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    const all = await listAll(vault);
    check("the pack with the long path is skipped by its id, with the reason", /long-path-1/.test(run.out) && /259/.test(run.out) && /path/i.test(run.out), run.out);
    check("and the run reports it", run.code !== 0);
    check("nothing of it was written, and no file of it was even asked for", !all.some((f) => f.startsWith("Long ")) && !served.requests.some((r) => r.path.includes("long-path-1")), all.join(","));
    check("the other pack is pulled", all.includes("RecordPoint Pty Ltd/JD.txt"), all.join(","));
    check("and the skipped one is not recorded, so it is looked at again", !(await readFile(join(vault, ".seeker-pulled.json"), "utf8")).includes("long-path-1"));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// 7. A render that never finishes is killed with everything it started, and cleaning up after it cannot end the run.
{
  const work = await mkdtemp(join(tmpdir(), "seeker-pull-kill-"));
  let grandchild = 0;
  try {
    await writeFile(join(work, "child.cjs"), 'require("fs").writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 60000);\n');
    // Detached on Windows, where a child of a node process otherwise dies with the node process that started it
    // (libuv's job object) and the test would pass without the tree being killed; taskkill /t finds it by parentage.
    await writeFile(join(work, "parent.cjs"), 'const { spawn } = require("child_process"); const path = require("path"); spawn(process.execPath, [path.join(__dirname, "child.cjs"), process.argv[2]], { stdio: "ignore", detached: process.platform === "win32" }); setTimeout(() => {}, 60000);\n');
    const pidFile = join(work, "grandchild.pid");
    const started = Date.now();
    const result = await runCommand(process.execPath, [join(work, "parent.cjs"), pidFile], { cwd: work, env: process.env, timeoutMs: 2500 });
    check("a command that outlives its time is ended and says so", result.timedOut === true && Date.now() - started < 20000, JSON.stringify(result));
    grandchild = Number(await readFile(pidFile, "utf8"));
    const alive = (): boolean => {
      try {
        process.kill(grandchild, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 30 && alive(); i += 1) await new Promise((r) => setTimeout(r, 100));
    check("and so is what it started", grandchild > 0 && !alive(), `pid ${grandchild}`);

    const quick = await runCommand(process.execPath, ["-e", 'process.stdout.write("hello")'], { cwd: work, env: process.env, timeoutMs: 20000 });
    check("a command that finishes in time reports its output and code", quick.code === 0 && quick.text === "hello" && quick.timedOut === false, JSON.stringify(quick));
  } finally {
    if (grandchild > 0) {
      try {
        process.kill(grandchild);
      } catch {
        // already gone
      }
    }
    await rm(work, { recursive: true, force: true });
  }
}

// 11. The real renderer: the child starts, takes --letter-file and --out, and says what is wrong with a file that is not a letter. No MiKTeX.
{
  const notJson = await renderWithPipeline(Buffer.from("this is not json"));
  check("a letter file that will not read is reported by the pipeline's renderer", !notJson.ok && /could not be read/.test(notJson.detail), notJson.detail);
  const notALetter = await renderWithPipeline(Buffer.from("{}"));
  check("so is one that is not a letter", !notALetter.ok && /not a cover letter/.test(notALetter.detail), notALetter.detail);
  let removedTried = false;
  const survived = await renderWithPipeline(Buffer.from("{}"), process.env, {
    remove: async () => {
      removedTried = true;
      throw new Error("EBUSY: resource busy or locked");
    },
  });
  check("a temporary folder that cannot be removed does not end the run", removedTried && !survived.ok && /not a cover letter/.test(survived.detail), survived.detail);
  check("but it is said", /could not be removed/.test(survived.detail) && /EBUSY/.test(survived.detail), survived.detail);
}
{
  const empty = await mkdtemp(join(tmpdir(), "seeker-pull-path-"));
  try {
    const bare = process.platform === "win32" ? "pdflatex.exe" : "pdflatex";
    check("with nothing on the PATH there is no pdflatex", (await pdflatexOnPath({ PATH: empty, Path: empty })) === false);
    check("with PDFLATEX naming a file that is not there, there is none", (await pdflatexOnPath({ PATH: empty, PDFLATEX: join(empty, "nope", bare) })) === false);
    check("with no PATH at all, none", (await pdflatexOnPath({})) === false);
    await writeFile(join(empty, bare), "");
    check("a pdflatex on the PATH is found", (await pdflatexOnPath({ PATH: empty, Path: empty })) === true);
    check("so is one named by PDFLATEX", (await pdflatexOnPath({ PATH: "", PDFLATEX: join(empty, bare) })) === true);
    await mkdir(join(empty, "dir"), { recursive: true });
    await mkdir(join(empty, "dir", bare), { recursive: true });
    check("a folder of that name is not a program", (await pdflatexOnPath({ PATH: join(empty, "dir") })) === false);
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
}

// 10. --letter-file with no value is an error with a usage line; the renderer's other behaviour is as it was.
{
  const pipelineDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  const root = await mkdtemp(join(tmpdir(), "seeker-render-cli-"));
  try {
    await mkdir(join(root, "profiles", "t"), { recursive: true });
    await mkdir(join(root, "sync", "t", "cover-letters"), { recursive: true });
    await writeFile(join(root, "profiles", "t", "search.json"), JSON.stringify({ name: "t", label: "t", prefilter: { discipline: "software", titleAllowlist: "engineer" } }));
    const cli = (args: string[], extra: NodeJS.ProcessEnv = {}): { status: number | null; text: string } => {
      const r = spawnSync(process.execPath, ["--import", "tsx", join("src", "render-cover-letter.ts"), ...args], { cwd: pipelineDir, env: { ...process.env, SEEKER_ROOT: root, ...extra }, encoding: "utf8" });
      return { status: r.status, text: `${r.stdout}${r.stderr}` };
    };
    const bare = cli(["--letter-file"]);
    check("--letter-file with nothing after it exits 2 with a usage line", bare.status === 2 && /usage: .*--letter-file <letter\.json> --out <letter\.pdf>/i.test(bare.text), `${bare.status} ${bare.text}`);
    check("and does not go on to render every letter", !/no generated letters|rendered/.test(bare.text), bare.text);
    const flagNext = cli(["--letter-file", "--out", join(root, "x.pdf")]);
    check("--letter-file followed by another flag is the same error", flagNext.status === 2 && /usage:/i.test(flagNext.text), `${flagNext.status} ${flagNext.text}`);
    const noOut = cli(["--letter-file", join(root, "x.json")]);
    check("--letter-file without --out is still the error it was", noOut.status === 2 && /--out/.test(noOut.text), `${noOut.status} ${noOut.text}`);
    const unreadable = cli(["--letter-file", join(root, "missing.json"), "--out", join(root, "x.pdf")]);
    check("a letter file that is not there is a failure that says so", unreadable.status === 1 && /could not be read/.test(unreadable.text), `${unreadable.status} ${unreadable.text}`);

    const all = cli(["--profile", "t"]);
    check("without the flag the renderer does what it did: it reads the profile's letters", all.status === 0 && /render-cover-letters \[t\]: no generated letters found/.test(all.text), `${all.status} ${all.text}`);
    const wrongTemplate = cli(["--profile", "t"], { LETTER_TEMPLATE: "nonesuch" });
    check("and still refuses a template that does not exist", wrongTemplate.status === 1 && /unknown template "nonesuch"/.test(wrongTemplate.text), `${wrongTemplate.status} ${wrongTemplate.text}`);
    const unknown = cli(["--profile", "nosuchprofile"]);
    check("and a profile that does not exist", unknown.status === 1 && /unknown profile/.test(unknown.text), `${unknown.status} ${unknown.text}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// 8. Plain http to a host that is not on this machine or the tailnet is said, never refused.
{
  const warns = (url: string): boolean => plainHttpWarning(url) !== null;
  check("the default address, a bare host name, does not warn", !warns("http://seeker-host:8082"));
  check("loopback does not", !warns("http://127.0.0.1:4321") && !warns("http://localhost:8082") && !warns("http://[::1]:8082") && !warns("http://127.5.5.5"));
  check("an address on the tailnet does not", !warns("http://100.64.0.10:8082") && !warns("http://100.64.0.1") && !warns("http://100.127.255.254"));
  check("just outside the tailnet range does", warns("http://100.63.255.255") && warns("http://100.128.0.1"));
  check("a home network address does", warns("http://192.168.1.20:8082") && warns("http://10.0.0.5"));
  check("a dotted name does", warns("http://seeker-host.local:8082") && warns("http://example.com"));
  check("an IPv6 address that is not loopback does", warns("http://[2001:db8::1]:8082"));
  check("https never does", !warns("https://example.com") && !warns("https://192.168.1.20"));
  check("the warning says what is exposed and what to do", /token/.test(String(plainHttpWarning("http://example.com"))) && /https|Tailscale/.test(String(plainHttpWarning("http://example.com"))));
  check("an address that is not one gets none here", plainHttpWarning("not a url") === null);

  const lines: string[] = [];
  const code = await pull(
    { url: "http://example.com", token: TOKEN, profile: "danny", vault: tmpdir() },
    {
      log: (line: string) => lines.push(line),
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
      pdflatexAvailable: async () => false,
    },
  );
  const text = lines.join("\n");
  check("a pull over plain http to an outside host warns, then carries on and tries", /plain http/i.test(text) && /could not reach/.test(text) && code === 1, text);
  check("the warning is not the token", !text.includes(TOKEN));
  const quiet: string[] = [];
  await pull({ url: "http://seeker-host:8082", token: TOKEN, profile: "danny", vault: tmpdir() }, { log: (line: string) => quiet.push(line), fetch: async () => { throw new TypeError("fetch failed"); }, pdflatexAvailable: async () => false });
  check("the default address says nothing about it", !/plain http/i.test(quiet.join("\n")), quiet.join("\n"));
}

// 9. A refused token on a file download ends the run, with the same message as on the list.
{
  const { root, vault } = await scratch();
  const served = fresh();
  served.packs = [advertFor("recordpoint-one-11111111", "One", "2026-10-18T01:00:00.000Z", "one\n"), advertFor("recordpoint-two-22222222", "Two", "2026-10-18T02:00:00.000Z", "two\n"), advertFor("recordpoint-three-33333333", "Three", "2026-10-18T03:00:00.000Z", "three\n")];
  served.filesStatus = 401;
  const server = await startServer(served);
  try {
    const run = await runPull(vault, server.url);
    const fileRequests = served.requests.filter((r) => r.path.includes("/files/")).length;
    check("a 401 on a download ends the run", run.code !== 0 && fileRequests === 1, `${fileRequests} ${run.out}`);
    check("with the message that says how to make a token", /Make a token/.test(run.out) && /SEEKER_TOKEN/.test(run.out) && /401/.test(run.out), run.out);
    check("and the packs after it are not tried", !run.out.includes("recordpoint-two-22222222") && !run.out.includes("recordpoint-three-33333333"), run.out);
    check("nothing is written", (await listAll(vault)).length === 0, (await listAll(vault)).join(","));
  } finally {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// The command line: no token, no request.
{
  const { root, vault } = await scratch();
  try {
    const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "pull-applications.mjs");
    const env: NodeJS.ProcessEnv = { ...process.env, VAULT_APPLICATIONS: vault, SEEKER_URL: "http://127.0.0.1:9" };
    delete env.SEEKER_TOKEN;
    const result = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    const text = `${result.stdout}${result.stderr}`;
    check("with no token the command exits 2", result.status === 2, `${result.status} ${text}`);
    check("and says where to make one", /SEEKER_TOKEN/.test(text) && /(AI page|Make a token)/i.test(text), text);
    check("and has not touched the vault", (await listAll(vault)).length === 0);

    const withToken = spawnSync(process.execPath, [script], { env: { ...env, SEEKER_TOKEN: TOKEN }, encoding: "utf8" });
    const out = `${withToken.stdout}${withToken.stderr}`;
    check("with a token but no server the command fails and does not print the token", withToken.status === 1 && !out.includes(TOKEN) && /could not reach/i.test(out), `${withToken.status} ${out}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

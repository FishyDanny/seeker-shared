// A person's own documents are shown as the standard, never as evidence.
//
// Added 12 October 2026. The header is required, the same family comes first,
// and the section tells the writer the blocks win.

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exemplarLevelOf, exemplarSection, loadExemplars, parseExemplar, pickExemplars, type Exemplar } from "../src/ai/exemplars.js";
import { classifyRole } from "../src/role-families.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const letter = "family: software\r\nkind: letter\r\nsource: test\r\n---\r\nI am applying for the [title] role.\r\n";
const parsed = parseExemplar(letter, "a.txt");
check("a file with a header is read, CRLF or not", parsed?.kind === "letter" && parsed.family === "software" && parsed.text === "I am applying for the [title] role.");
check("a file with no header is refused", parseExemplar("I am applying.", "b.txt") === null);
check("a file of another kind is refused", parseExemplar("kind: essay\n---\ntext", "c.txt") === null);

const all = [
  { family: "data", kind: "letter" as const, source: "", text: "D", file: "d" },
  { family: "software", kind: "letter" as const, source: "", text: "S", file: "s" },
  { family: "finance", kind: "letter" as const, source: "", text: "F", file: "f" },
  { family: "software", kind: "resume" as const, source: "", text: "R", file: "r" },
];
const forSoftware = pickExemplars(all, "letter", "software");
check("the same family comes first, and two letters at most", forSoftware.length === 2 && forSoftware[0]?.text === "S", forSoftware.map((e) => e.text).join(""));
check("one resume at most, of the right kind", pickExemplars(all, "resume", "data").map((e) => e.text).join("") === "R");
check("no family still gets examples", pickExemplars(all, "letter", null).length === 2);
const section = exemplarSection(forSoftware, "letter").join("\n");
check("the section says they are not evidence and the blocks win", section.includes("They are not evidence") && section.includes("the blocks win"));
check("no examples, no section", exemplarSection([], "letter").length === 0);

// 18 October 2026: a header may carry a level, and the pick prefers the family
// and the level together, then the family, then the level, then any.
console.log("level");
const programmeFile = "family: general\nkind: letter\nlevel: graduate-programme\nsource: test\n---\nI am applying for the program.\n";
const withLevel = parseExemplar(programmeFile, "p.txt");
check("a level is read from the header", withLevel?.level === "graduate-programme");
check("a header with no level has none", parsed?.level === undefined);
check("a level the pipeline does not know is refused, not ignored", parseExemplar(programmeFile.replace("graduate-programme", "graduate-program"), "q.txt") === null);

const softwareLetter: Exemplar = { family: "software", kind: "letter", source: "", text: "S", file: "s", level: "other" };
const programmeLetter: Exemplar = { family: "general", kind: "letter", source: "", text: "P", file: "p", level: "graduate-programme" };
const earlyDataLetter: Exemplar = { family: "data", kind: "letter", source: "", text: "D", file: "d", level: "early-career" };
const softwareEarly: Exemplar = { family: "software", kind: "letter", source: "", text: "SE", file: "se", level: "early-career" };
const pickedTexts = (picked: Exemplar[]): string => picked.map((e) => e.text).join();
check(
  "a programme exemplar is picked for a programme",
  pickExemplars([softwareLetter, programmeLetter], "letter", null, "graduate-programme")[0]?.level === "graduate-programme",
);
check(
  "the family and the level together come first",
  pickedTexts(pickExemplars([softwareLetter, programmeLetter, softwareEarly], "letter", "software", "early-career")) === "SE,S",
  pickedTexts(pickExemplars([softwareLetter, programmeLetter, softwareEarly], "letter", "software", "early-career")),
);
check(
  "then the family alone, before the level alone",
  pickedTexts(pickExemplars([programmeLetter, softwareLetter], "letter", "software", "graduate-programme")) === "S,P",
);
check(
  "then the level alone, before any",
  pickExemplars([softwareLetter, earlyDataLetter], "letter", "finance", "early-career")[0]?.text === "D",
);
check(
  "no level asked for, the pick is the family-first pick it always was",
  pickedTexts(pickExemplars([programmeLetter, earlyDataLetter, softwareLetter], "letter", "software")) === "S,P",
);
check(
  "exemplars with no level (every file installed before this) are picked exactly as before when a level is asked for",
  pickedTexts(pickExemplars(all, "letter", "software", "early-career")) === pickedTexts(pickExemplars(all, "letter", "software")),
);
check("the level of a programme title", exemplarLevelOf(classifyRole("2027 Graduate Program - Technology")) === "graduate-programme");
check("the level of a graduate job that is not a programme", exemplarLevelOf(classifyRole("Graduate Software Engineer")) === "early-career");
check("the level of everything else", exemplarLevelOf(classifyRole("Software Engineer II - Backend")) === "other");

const dir = await mkdtemp(join(tmpdir(), "seeker-exemplars-"));
check("a profile with no exemplars directory has none", (await loadExemplars(dir)).exemplars.length === 0);
await mkdir(join(dir, "exemplars"));
await writeFile(join(dir, "exemplars", "good.txt"), letter);
await writeFile(join(dir, "exemplars", "bad.txt"), "no header here");
const loaded = await loadExemplars(dir);
check("good files load and bad ones are named", loaded.exemplars.length === 1 && loaded.skipped.join() === "bad.txt");

if (failures > 0) {
  console.error(`exemplars: ${String(failures)} failed`);
  process.exit(1);
}
console.log("exemplars: all passed");

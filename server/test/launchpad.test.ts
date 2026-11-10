// The pieces the launchpad stands on: what a friend can hand Seeker, what
// their use of the shared AI is recorded as, when the banner says too little
// is known, and what the buttons are allowed to start.
//
// Every refusal is paired with the ordinary case succeeding, so a function that
// refused everything could not pass -- the vacuous pass docs/checks.md names.

import { readFileSync } from "node:fs";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-launchpad-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "sync"), { recursive: true });

const intake = await import("../src/intake.js");
const usage = await import("../src/usage.js");
const { assess, GOOD_ENTRY_COUNT } = await import("../src/completeness.js");
const run = await import("../src/pipeline-run.js");
const { parseHash, hrefFor } = await import("../../dashboard/src/router.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

/** The smallest zip a reader can walk: one deflated member, a central directory and an end record. */
function zipOf(members: Array<{ name: string; data: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const m of members) {
    const name = Buffer.from(m.name, "utf8");
    const raw = Buffer.from(m.data, "utf8");
    const packed = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

console.log("\nWord documents\n");
{
  const xml =
    '<?xml version="1.0"?><w:document><w:body>' +
    "<w:p><w:r><w:t>Barista</w:t></w:r><w:r><w:tab/><w:t>2023 &amp; 2024</w:t></w:r></w:p>" +
    "<w:p><w:r><w:t>Served 200 customers a day</w:t></w:r></w:p>" +
    "</w:body></w:document>";
  const docx = zipOf([
    { name: "[Content_Types].xml", data: "<Types/>" },
    { name: "word/document.xml", data: xml },
  ]);
  const read = intake.docxToText(docx);
  check("a Word file's text is read", read.ok, read.ok ? "" : read.problem);
  if (read.ok) {
    check("paragraphs become lines", read.text.split("\n").length === 2, JSON.stringify(read.text));
    check("tabs survive and entities decode", read.text.startsWith("Barista\t2023 & 2024"), JSON.stringify(read.text));
    check("the numbers are carried exactly", read.text.includes("200 customers"), read.text);
  }
  const notWord = intake.docxToText(zipOf([{ name: "other.xml", data: "<x/>" }]));
  check("a zip that is not Word is refused by name", !notWord.ok && notWord.problem === "not_word");
  const notZip = intake.docxToText(Buffer.from("just text, called resume.docx"));
  check("a renamed text file is refused", !notZip.ok && notZip.problem === "not_a_zip");
  const empty = intake.docxToText(zipOf([{ name: "word/document.xml", data: "<w:document/>" }]));
  check("an empty document says so", !empty.ok && empty.problem === "empty");
}

console.log("\nGoogle links\n");
{
  const doc = intake.parseDriveLink("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit?usp=sharing");
  check("a Google Doc link is understood", doc.ok && doc.link.kind === "document" && doc.link.id === "1AbCdEfGhIjKlMnOp");
  const file = intake.parseDriveLink("https://drive.google.com/file/d/1ZyXwVuTsRqPoNm/view?usp=drive_link");
  check("a Drive file link is understood", file.ok && file.link.kind === "file");
  const open = intake.parseDriveLink("https://drive.google.com/open?id=1ZyXwVuTsRqPoNm");
  check("an open?id= link is understood", open.ok && open.link.id === "1ZyXwVuTsRqPoNm");
  const folder = intake.parseDriveLink("https://drive.google.com/drive/folders/1ZyXwVuTsRqPoNm");
  check("a folder is refused as a folder", !folder.ok && folder.problem === "folder");
  const elsewhere = intake.parseDriveLink("https://evil.example/document/d/1AbCdEfGhIjKlMnOp");
  check("a non-Google host is refused", !elsewhere.ok && elsewhere.problem === "not_google");
  const lookalike = intake.parseDriveLink("https://docs.google.com.evil.example/document/d/1AbCdEfGhIjKlMnOp");
  check("a lookalike host is refused", !lookalike.ok && lookalike.problem === "not_google");
  const internal = intake.parseDriveLink("http://169.254.169.254/latest/meta-data");
  check("an internal address is refused", !internal.ok);
  check(
    "a Doc is fetched as text",
    doc.ok && intake.exportUrl(doc.link) === "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/export?format=txt",
  );
}

console.log("\nFetching a Google document\n");
{
  const link = { kind: "file" as const, id: "1ZyXwVuTsRqPoNm" };
  const redirect = (to: string): Response => new Response(null, { status: 302, headers: { location: to } });
  const pdfBytes = Buffer.from("%PDF-1.4 resume", "latin1");

  const ok = await intake.fetchGoogleDocument(link, 1000, async (url) =>
    url.includes("drive.google.com")
      ? redirect("https://drive.usercontent.google.com/download?id=1ZyXwVuTsRqPoNm")
      : new Response(pdfBytes, { status: 200, headers: { "content-type": "application/pdf" } }),
  );
  check("a shared PDF is fetched through Google's own redirect", ok.ok, ok.ok ? "" : ok.problem);
  if (ok.ok) {
    const stored = intake.storableFromFetched(link, ok.doc);
    check("and stored as a PDF", stored.ok && stored.name.endsWith(".pdf"), JSON.stringify(stored.ok ? stored.name : stored));
  }

  const signIn = await intake.fetchGoogleDocument(link, 1000, async () =>
    redirect("https://accounts.google.com/ServiceLogin?continue=x"),
  );
  check("a private document reads as not shared", !signIn.ok && signIn.problem === "not_shared");

  const html = await intake.fetchGoogleDocument(link, 1000, async () =>
    new Response("<html>request access</html>", { status: 200, headers: { "content-type": "text/html" } }),
  );
  check("a request-access page reads as not shared", !html.ok && html.problem === "not_shared");

  let followed = false;
  const away = await intake.fetchGoogleDocument(link, 1000, async (url) => {
    if (url.includes("evil")) followed = true;
    return redirect("http://evil.example/steal");
  });
  check("a redirect off Google is not followed", !away.ok && away.problem === "redirected_elsewhere" && !followed);

  const big = await intake.fetchGoogleDocument(link, 10, async () =>
    new Response(Buffer.alloc(50, 65), { status: 200, headers: { "content-type": "text/plain" } }),
  );
  check("an oversized body is refused while streaming", !big.ok && big.problem === "too_big");
}

console.log("\nNotes\n");
{
  const note = intake.noteAsUpload("Cafe job 2023", "Barista at Bean There, 2023.\u0007");
  check("a note becomes a text upload", note.ok && note.name === "note-Cafe job 2023.txt");
  check("with control characters removed", note.ok && !note.bytes.toString("utf8").includes("\u0007"));
  check("an empty note is refused", !intake.noteAsUpload("x", "   ").ok);
}

console.log("\nUsage and what it costs\n");
{
  const log = [
    { at: "2026-09-02", step: "score", route: "api-key", model: "gpt-4.1-2026-04-14", prompt_tokens: 1_000_000, completion_tokens: 100_000, ok: true },
    { at: "2026-09-03", step: "letters", route: "api-key", model: "gpt-4o-mini", prompt_tokens: null, completion_tokens: null, ok: true },
    { at: "2026-09-03", step: "score", route: "local-router", model: "auto/best-fast", prompt_tokens: null, completion_tokens: null, ok: true },
    { at: "2026-08-30", step: "score", route: "api-key", model: "mystery-model", prompt_tokens: 10, completion_tokens: 10, ok: true },
  ]
    .map((l) => JSON.stringify(l))
    .join("\n");
  const lines = usage.parseUsageLog(`${log}\n{"at":"2026-09-0`);
  check("a torn last line is skipped, not fatal", lines.length === 4, String(lines.length));
  const summary = usage.summarise("tester", lines, usage.BUILT_IN_PRICES, "built-in estimate", new Date("2026-09-29T00:00:00Z"));
  // Danny's Claude subscription (23 October 2026): paid by the month, so a
  // known price of zero, with its token counts kept for the record.
  const cli = usage.summarise(
    "tester",
    usage.parseUsageLog(
      JSON.stringify({ at: "2026-09-03", step: "write", route: "claude-cli", model: "opus", prompt_tokens: 9_000_000, completion_tokens: 900_000, ok: true, web_search_calls: 5, cost_usd: 0 }),
    ),
    usage.BUILT_IN_PRICES,
    "built-in estimate",
    new Date("2026-09-29T00:00:00Z"),
  );
  check("a call on the Claude subscription is a known price of zero", cli.this_month.priced_calls === 1 && cli.this_month.unpriced_calls === 0 && cli.this_month.estimated_usd === 0, JSON.stringify(cli.this_month));
  check("and its tokens are still counted", cli.this_month.prompt_tokens === 9_000_000 && cli.this_month.completion_tokens === 900_000);
  check("the month is counted apart from all time", summary.this_month.calls === 3 && summary.all_time.calls === 4);
  check(
    "a priced call is costed by the longest matching prefix",
    Math.abs(summary.this_month.estimated_usd - (2 + 0.8)) < 1e-6,
    String(summary.this_month.estimated_usd),
  );
  check("a call with no token counts is unpriced, not free", summary.this_month.unpriced_calls === 1);
  check("the local router is a known price of zero", summary.this_month.priced_calls === 2);
  check("a model with no price is unpriced", summary.all_time.unpriced_calls === 2);
  check("steps are broken out", summary.by_step.score?.calls === 2 && summary.by_step.letters?.calls === 1);
  check("gpt-4.1-mini does not take gpt-4.1's price", usage.priceFor("gpt-4.1-mini", usage.BUILT_IN_PRICES)?.input === 0.4);
}

console.log("\nThe banner\n");
{
  const report = (placeable: number, extra: Partial<{ blockers: boolean; unanswered: number; total: number }> = {}) => ({
    profile: "tester",
    generated_at: "",
    blocks_total: placeable,
    blocks_available: placeable,
    blocks_blocked: [],
    blocks_placeable: placeable,
    answers_total: extra.total ?? 10,
    answers_answered: (extra.total ?? 10) - (extra.unanswered ?? 0),
    answers_unanswered: Array.from({ length: extra.unanswered ?? 0 }, (_, i) => `q${String(i)}`),
    findings: extra.blockers
      ? [{ code: "no-contact-line", severity: "blocker" as const, title: "No contact line", detail: "", items: [] }]
      : [],
  });
  const empty = assess(report(0), 3, null);
  check("no entries is empty, however many uploads", empty.level === "empty");
  check("and it says the uploads were not added yet", empty.missing[0]?.includes("no entries have been added") === true);
  check("a couple of entries is thin", assess(report(GOOD_ENTRY_COUNT - 1), 1, null).level === "thin");
  check("enough entries is good", assess(report(GOOD_ENTRY_COUNT + 2), 1, null).level === "good");
  check("a blocker keeps it thin", assess(report(8, { blockers: true }), 1, null).level === "thin");
  check("most form answers missing keeps it thin", assess(report(8, { unanswered: 8 }), 1, null).level === "thin");
  const broken = assess(null, 2, "spawn failed");
  check("a check that did not run is not called an empty profile", broken.level === "thin" && broken.error !== null);
}

console.log("\nWhat the buttons may start\n");
{
  const all = Object.values(run.SEQUENCES).flatMap((s) => [...s.steps]);
  check("no sequence contains anything that applies", !all.some((step) => /apply|autopilot|submit/i.test(step)));
  // Final review A, finding 7 (22 October 2026; reverses ruling 333): letters
  // for sendable roles come only from prepare, from the role's research. A
  // sequence that wrote letters spent the day's ceiling on letters the
  // autopilot never sends, and left prepare nothing for the ones it does.
  const withLetters = (Object.keys(run.SEQUENCES) as Array<keyof typeof run.SEQUENCES>).filter((name) =>
    (run.SEQUENCES[name].steps as readonly string[]).includes("write_letters"),
  );
  check("no sequence writes letters", withLetters.length === 0, withLetters.join(", "));
  check("tailor renders both documents", ["render_resumes", "render_letters"].every((s) => (run.SEQUENCES.tailor.steps as readonly string[]).includes(s)));
  check("and so it spends nothing", !run.usesModel("tailor"));
  check("after_gathering and everything still score, and still render", ["after_gathering", "everything"].every((name) => (run.SEQUENCES[name as keyof typeof run.SEQUENCES].steps as readonly string[]).includes("score") && (run.SEQUENCES[name as keyof typeof run.SEQUENCES].steps as readonly string[]).includes("render_resumes")));
  check("gather does not spend the AI", !run.usesModel("gather"));
  check("scoring spends the AI", run.usesModel("score_found") && run.usesModel("after_gathering") && run.usesModel("score"));
  // Re-review N2 (22 October 2026): the whole-profile write_letters was still a
  // step anybody could start, from POST /api/run/write_letters or the MCP
  // seeker_run_step tool, and with the host-wide ceiling one press could spend
  // every profile's day on letters the autopilot never sends.
  check("write_letters is not a step that can be started", !run.isRunnableStep("write_letters"));
  check("and is not offered among the steps", !run.runnableSteps().some((s) => s.id === "write_letters"), run.runnableSteps().map((s) => s.id).join(","));
  check("one role's letter, from its page, still spends the AI", run.usesModel("write_letter:some-role"));
  // Re-review N6: the PDF card says where letters come from on this host, and
  // research needs a provider key, whatever judges the scoring. Since 23
  // October 2026 Danny's Claude subscription through the CLI does too, for a
  // profile it researches and writes for: the same rule as the button's.
  const index = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts"), "utf8");
  check(
    "the launchpad tells the page whether this server researches and writes, with a key or the CLI",
    /prepares_documents: \["api-key", "claude-cli"\]\.includes\(providerRouteKind\(judgement, cli\)\)/.test(index),
  );
  check("a render does not", !run.usesModel("render_resumes"));
  check("nothing unknown is a step", !run.isRunnableStep("autopilot") && !run.isSequence("apply"));
}

console.log("\nThe app's working copy of what it applies with\n");
{
  const { writeApplyBundle } = await import("../../desktop/src/core/bundle.js");
  const { readdir, readFile, writeFile: write } = await import("node:fs/promises");
  const syncRoot = join(ROOT, "worker", "sync", "alex");
  await mkdir(join(syncRoot, "jobs"), { recursive: true });
  await write(join(syncRoot, "jobs", "dropped-by-server.json"), "{}");
  const bundle = {
    min_score: 70,
    roles: [
      { id: "good-role", evaluation: { fitness_score: 80 }, raw: { id: "good-role" }, copies: { "good-copy": { id: "good-copy" }, "../evil": {} }, letter: { paragraphs: ["x"] }, letter_edit: { paragraphs: ["y"] }, resume_file: "Good.pdf" },
      { id: "../escape", evaluation: {}, raw: {} },
      { id: "no-pdf", evaluation: { fitness_score: 75 }, raw: {}, resume_file: "../../etc.pdf" },
    ],
    files: { queue: "{}", applyability: null, liveness: null, answers: "{}" },
  };
  const fetched: string[] = [];
  const result = await writeApplyBundle(syncRoot, {
    fetchBundle: async () => ({ status: 200, body: JSON.stringify(bundle) }),
    fetchResume: async (name: string) => {
      fetched.push(name);
      return Buffer.from("%PDF-");
    },
  });
  const jobs = await readdir(join(syncRoot, "jobs"));
  check("roles with safe ids are written", result.ready === 2 && jobs.includes("good-role.json") && jobs.includes("no-pdf.json"), jobs.join(","));
  check("a role the server no longer sends does not stay eligible", !jobs.includes("dropped-by-server.json"));
  check("an id that is a path is skipped", !jobs.some((j) => j.includes("escape")));
  check("a copy with a path for an id is skipped", !(await readdir(join(syncRoot, "raw"))).some((f) => f.includes("evil")));
  check("an unsafe resume name is never fetched", fetched.length === 1 && fetched[0] === "Good.pdf", fetched.join(","));
  check("and counts as missing a resume", result.missingResume === 1);
  const edits = JSON.parse(await readFile(join(syncRoot, "cover-letter-edits.json"), "utf8")) as Record<string, unknown>;
  check("the operator's letter edit travels with it", JSON.stringify(edits["good-role"]) === '{"paragraphs":["y"]}');
  const refused = await writeApplyBundle(syncRoot, {
    fetchBundle: async () => ({ status: 401, body: "" }),
    fetchResume: async () => null,
  });
  check("a server that will not answer is null, not zero roles", refused.ready === null && refused.problem !== null);
}

console.log("\nThe launchpad route\n");
{
  const route = parseHash("#/launchpad?profile=alex");
  check("#/launchpad opens the launchpad", route.name === "launchpad" && route.profile === "alex", JSON.stringify(route));
  check("and is written back the same way", hrefFor(route) === "#/launchpad?profile=alex", hrefFor(route));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

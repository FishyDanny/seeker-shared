// What docs/claude-cli-route.md and CLAUDE.md say about a model and an effort
// per step, held to what the code reads.
//
// A setting copied out of the doc into config/seeker.json is what Danny will
// do on the Pi after the measurement, so the doc's example must read as the
// arrangement it describes, through the reader the run uses; and the
// measurement's command, copied out of the doc, must be one the script takes.
// The design is docs/superpowers/specs/2026-10-23-claude-cli-effort-design.md,
// item 7.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "..");
// Read as LF whatever the checkout wrote: with core.autocrlf the root folder
// holds both files as CRLF, and every pattern below is written with \n.
const readText = (path: string): string => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const doc = readText(join(root, "docs", "claude-cli-route.md"));
const guide = readText(join(root, "CLAUDE.md"));

const { coerceClaudeCli } = await import("../src/config.js");
const { parseCompareInstruments, readOptions } = await import("../src/ai-score.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

console.log("");
console.log("docs/claude-cli-route.md");
// The fenced JSON that sets the arrangement: the one naming the rewrite step.
const blocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1] ?? "");
const arrangement = blocks.find((b) => b.includes('"rewrite"'));
check("it shows the arrangement as config/seeker.json takes it", arrangement !== undefined, `${String(blocks.length)} json block(s)`);
let read: ReturnType<typeof coerceClaudeCli> = {};
try {
  read = coerceClaudeCli((JSON.parse(`{${arrangement ?? ""}}`) as { claudeCli?: unknown }).claudeCli);
} catch (err: unknown) {
  check("and it parses", false, String(err));
}
check(
  "it reads as the design's table: Haiku scores, rewrites and answers, Sonnet researches, writes and reviews",
  read.score?.model === "haiku" && read.score.effort === "medium" &&
    read.research?.model === "sonnet" && read.research.effort === "medium" &&
    read.write?.model === "sonnet" && read.write.effort === "medium" &&
    read.rewrite?.model === "haiku" && read.rewrite.effort === "medium" &&
    read.answer?.model === "haiku" && read.answer.effort === "low" &&
    read.review?.model === "sonnet" && read.review.effort === "high",
  JSON.stringify(read),
);
check("no Opus in it", !Object.values(read).some((s) => s?.model === "opus"));
check("it still shows the alias form a step may take", /"score": "sonnet"/.test(doc));
check("it names the five efforts", ["low", "medium", "high", "xhigh", "max"].every((e) => doc.includes(`\`${e}\``)));
check("it says what the instrument reads with an effort", doc.includes("claude-cli:<model>@<effort>"));

const command = /npm run score:ai -- (--profile \S+ --compare-score \S+ --limit \d+)/.exec(doc)?.[1];
check("it gives the measurement's command", command !== undefined);
const options = readOptions((command ?? "").split(" ").filter((a) => a !== "--profile" && a !== "danny"));
check("which the script reads as two instruments and a limit", typeof options.compareScore === "string" && Array.isArray(parseCompareInstruments(options.compareScore)) && (options.limit ?? 0) > 0, JSON.stringify(options));
check("and says it writes nothing but the usage record, under calibration", /calibration/.test(doc) && /writes nothing/.test(doc));
check("it says the morning applier runs only for listed profiles", /pi-skill-apply\.sh[\s\S]{0,300}claudeCliProfiles/.test(doc));
// Fix round 1: M2, M3 and M6.
// Read as prose: a phrase may break across lines.
const measurement = /### The measurement before Haiku scores[\s\S]*?(?=\n## )/.exec(doc)?.[0]?.replace(/\s+/g, " ") ?? "";
check("the measurement's section is there", measurement !== "");
check("it says every figure is over the roles every instrument answered, and names the ones left out", /every instrument answered/.test(measurement) && /left out/.test(measurement));
check("it compares the instruments with each other", /each pair/.test(measurement));
check(
  "it says the recorded scores were made under older outcome lessons, so agreement between the two Claude instruments is the cleaner signal",
  /older outcome lessons/.test(measurement) && /cleaner signal/.test(measurement),
);
check("it says the measurement holds the model-run lock while it runs, and what waits for it", /holds the model-run lock/.test(measurement) && /exits 4/.test(measurement));
check("and that the flag in any form is the measurement, refused with no instrument before anything is locked", /--compare-score=/.test(measurement) && /before the lock/.test(measurement));

console.log("");
console.log("CLAUDE.md");
const route = /\*\*Danny's Claude subscription answers through the CLI[\s\S]*?\n\n/.exec(guide)?.[0] ?? "";
check("the route's paragraph is there", route !== "");
check("it says a step may run at an effort, and the instrument names it", /effort/.test(route) && route.includes("@<effort>"), route.slice(0, 200));
check("it says pi-skill-apply runs only for profiles on the list", /pi-skill-apply\.sh[^.]*claudeCliProfiles|claudeCliProfiles[^.]*pi-skill-apply\.sh/.test(route.replace(/\n/g, " ")));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

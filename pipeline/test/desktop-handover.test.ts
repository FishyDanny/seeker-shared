/**
 * The desktop app's reading of the hand-over list (desktop/src/core/handover.ts):
 * which rows it can fill, where a live fill opens, and the letter text it types
 * into a "Cover letter" box. Pure parsing, no window.
 */

import { fetchHandovers, letterText, liveFillTarget } from "../../desktop/src/core/handover.js";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
}

const LIST = JSON.stringify({
  items: [
    { id: "gh", title: "Analyst", company: "A", kind: "prefill", apply_url: "https://boards.greenhouse.io/a/jobs/1", answered: 9, outstanding: 1 },
    { id: "ash", title: "Graduate", company: "Marloo", kind: "live-fill", apply_url: "https://jobs.ashbyhq.com/marloo/x/application", answered: null, outstanding: null },
    { id: "sheet", title: "Engineer", company: "C", kind: "answer-sheet", apply_url: "https://careers.example.com/1" },
    { id: "bad", title: "X", company: "D", kind: "live-fill", apply_url: "javascript:alert(1)" },
  ],
});

console.log("rows the app can fill");
const rows = await fetchHandovers(async () => ({ status: 200, body: LIST }));
check("prefill and live-fill rows, never an answer sheet", rows.map((r) => r.jobId), ["gh", "ash", "bad"]);
check("a live-fill row says so", rows.find((r) => r.jobId === "ash")?.live, true);
check("a prefill row is not live", rows.find((r) => r.jobId === "gh")?.live, false);

console.log("where a live fill opens");
check("the server's own address for the role", liveFillTarget(LIST, "ash"), "https://jobs.ashbyhq.com/marloo/x/application");
check("a prefill role is not live-filled", liveFillTarget(LIST, "gh"), null);
check("an unknown role opens nothing", liveFillTarget(LIST, "nope"), null);
check("only an https address is opened", liveFillTarget(LIST, "bad"), null);

console.log("the letter as text");
check(
  "greeting, paragraphs, sign-off and name",
  letterText(JSON.stringify({ greeting: "Dear Hiring Manager,", paragraphs: ["One.", "Two."], sign_off: "Kind regards,", sender: { name: "Sam Example" } })),
  "Dear Hiring Manager,\n\nOne.\n\nTwo.\n\nKind regards,\nSam Example",
);
check("no paragraphs is no letter", letterText(JSON.stringify({ greeting: "Dear Hiring Manager," })), null);

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}

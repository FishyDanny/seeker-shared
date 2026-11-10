// A fallback scores early-career titles first, and the Claude route may score
// 100 a run where a key or the router keeps 40 (Danny, 26 October 2026: the 40
// went to ASX and BOQ roles at 8 to 38 while graduate roles waited).

import { fallbackScoreCap, orderForScoring, scoredFirst } from "../src/ai-score.js";
import type { ModelRoute } from "../src/model-route.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail === "" ? "" : ` -- ${detail}`}`);
  }
}

console.log("\nWhich titles are scored first\n");
for (const title of [
  "Graduate Software Engineer",
  "Junior Data Analyst",
  "Data Science Intern",
  "2027 Graduate Program - Technology",
  "Associate Software Engineer",
  "Associate Consultant, Data & AI",
  "Entry-Level Business Analyst",
  "Actuarial Cadet",
]) {
  check(`first: ${title}`, scoredFirst(title));
}
for (const title of [
  "Java Full Stack Engineer",
  "DevOps Engineer",
  "Associate Director, Pricing",
  "Senior Associate - Risk",
  "Associate Product Manager",
  "Software Engineer",
]) {
  check(`not first: ${title}`, !scoredFirst(title));
}

console.log("\nThe order\n");
const rows = [
  { id: "asx-java", title: "Java Full Stack Engineer" },
  { id: "aussie-grad", title: "Graduate Software Engineer" },
  { id: "boq-pm", title: "Product Manager - Acquisitions" },
  { id: "resmed-assoc", title: "Associate Software Engineer" },
  { id: "telstra-intern", title: "Data Intern" },
];
const order = orderForScoring(rows);
check(
  "early-career first, each group in the order given",
  order.join(",") === "aussie-grad,resmed-assoc,telstra-intern,asx-java,boq-pm",
  order.join(","),
);
check("nothing is dropped or repeated", new Set(order).size === rows.length && order.length === rows.length);
check("an empty list stays empty", orderForScoring([]).length === 0);
check("a list with no early-career title keeps its order", orderForScoring(rows.filter((r) => !scoredFirst(r.title))).join(",") === "asx-java,boq-pm");

console.log("\nThe cap per route\n");
const cli: ModelRoute = { kind: "claude-cli", model: "sonnet" } as ModelRoute;
const key: ModelRoute = { kind: "api-key", model: "gpt-4.1" } as ModelRoute;
const router: ModelRoute = { kind: "local-router", model: "seeker-judge" } as ModelRoute;
check("the Claude route scores up to 100 a run", fallbackScoreCap(cli) === 100, String(fallbackScoreCap(cli)));
check("a key keeps 40", fallbackScoreCap(key) === 40, String(fallbackScoreCap(key)));
check("the router keeps 40", fallbackScoreCap(router) === 40, String(fallbackScoreCap(router)));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

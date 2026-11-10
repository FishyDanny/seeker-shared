// The debriefs file's name and shape are declared twice: in server/src/debriefs.ts,
// which writes it, and in pipeline/src/debriefs.ts, which reads it for the
// next-steps document. Added 9 November 2026. If the two drifted, the server
// would write a field the reader never quotes, or a file the reader never finds,
// and the document would say nothing with no error anywhere.

import * as pipeline from "../../pipeline/src/debriefs.js";
import * as server from "../src/debriefs.js";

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

check("the file name is the same", server.DEBRIEFS_FILE === pipeline.DEBRIEFS_FILE, `${server.DEBRIEFS_FILE} / ${pipeline.DEBRIEFS_FILE}`);
check("the kinds are the same, in order", JSON.stringify(server.DEBRIEF_KINDS) === JSON.stringify(pipeline.DEBRIEF_KINDS));
check("the text fields are the same, in order", JSON.stringify(server.DEBRIEF_TEXT_FIELDS) === JSON.stringify(pipeline.DEBRIEF_TEXT_FIELDS));
check("every field has a label in the document", pipeline.DEBRIEF_TEXT_FIELDS.every((f) => typeof pipeline.DEBRIEF_FIELD_LABELS[f] === "string"));

// What the server writes, the reader reads, field for field.
const written = server.coerceDebriefs([{ kind: "interview", date: "2026-11-02", format: "Panel", asked: "Why us?", went_well: "Story", change: "Slower", result: "Through", notes: "Ask about the team" }]);
const read = pipeline.parseDebriefs(JSON.stringify({ r1: { entries: written, updated_at: "" } }));
const fields = read.roles[0]?.entries[0]?.fields ?? {};
check("every field the server writes is one the reader quotes", pipeline.DEBRIEF_TEXT_FIELDS.every((f) => typeof fields[f] === "string"), JSON.stringify(fields));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

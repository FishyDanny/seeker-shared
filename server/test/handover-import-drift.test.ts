// The channel report knows a hand-over send by the words "I sent it" writes.
//
// If the server's wording moved, every application sent from the hand-over
// list would count as "sent another way", and the report would say the
// hand-over channel was never used -- the one question it exists to answer.
//
//   npx tsx --test server/test/handover-import-drift.test.ts

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { handSentEntry } from "../src/handovers.js";
import { channelOf, HAND_OVER_IMPORT } from "../../pipeline/src/channel-report.js";

test("an 'I sent it' ledger entry is the report's hand-over channel", () => {
  const entry = handSentEntry(
    { id: "x", company: "Acme", job_title: "Graduate Analyst", url: "https://boards.greenhouse.io/acme/jobs/1" },
    "https://boards.greenhouse.io/acme/jobs/1",
    new Date("2026-10-16T00:00:00Z"),
  );
  assert.ok(String(entry.imported_from).startsWith(HAND_OVER_IMPORT), String(entry.imported_from));
  assert.equal(
    channelOf({
      company: entry.company,
      title: entry.title,
      submitted_at: entry.submitted_at,
      authorised_by: entry.authorised_by,
      imported_from: entry.imported_from,
    }),
    "hand-over",
  );
});

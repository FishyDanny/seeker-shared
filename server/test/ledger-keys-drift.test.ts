// The ledger's employer and role keys exist twice and the two must agree.
//
// `server/src/handovers.ts` leaves a role off the "send it yourself" list when
// the submission ledger already records it, matching on these keys because a
// repost mints a new ad id. If the server's copy drifted from the pipeline's,
// nothing would throw: a role already sent would be offered for sending again,
// to an employer who can see both.
//
//   npx tsx --test server/test/ledger-keys-drift.test.ts

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { companyKey as serverCompany, titleKey as serverTitle } from "../src/ledger-keys.js";
import { companyKey as pipelineCompany, titleKey as pipelineTitle } from "../../pipeline/src/apply/ledger.js";

const COMPANIES = [
  "Acme Australia Pty Ltd",
  "Genesis IT Recruitment",
  "Australia Post",
  "AT&T Inc",
  "Westpac Banking Corporation",
  "  Canva  ",
  "ANZ",
  "",
];

const TITLES = [
  "Data Analyst (Power BI) - 3/4 month contract",
  "Software Engineer - Sydney (Remote)",
  "Remote Sensing Engineer",
  "Senior Engineer | Hybrid",
  "Graduate Program 2027",
  "",
];

test("the two companyKey implementations agree", () => {
  for (const c of COMPANIES) assert.equal(serverCompany(c), pipelineCompany(c), c);
});

test("the two titleKey implementations agree", () => {
  for (const t of TITLES) assert.equal(serverTitle(t), pipelineTitle(t), t);
});

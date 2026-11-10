// The privacy notice is a description of what the software does, and it drifted.
//
// On 24 September 2026 it still said OpenAI was used "only to classify a
// mailbox message" and "writes no score, no resume and no letter", three weeks
// after the API-key route started sending the advertisement and the record to
// a provider for scoring, resumes and letters. It said "nothing is kept on a
// schedule" while a backup ran every night, and that the export was
// "everything" while it left uploads out.
//
// This reads the source and pins each claim to the code that makes it true or
// false. A sentence that stops being true has to be changed here first, which
// is the point: the notice cannot quietly outlive the behaviour it describes.
//
//   node dashboard/test/legal-claims.test.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const legal = readFileSync(join(HERE, "..", "src", "components", "LegalPages.tsx"), "utf8");
const route = readFileSync(join(REPO, "pipeline", "src", "model-route.ts"), "utf8");
const aiScore = readFileSync(join(REPO, "pipeline", "src", "ai-score.ts"), "utf8");
const draft = readFileSync(join(REPO, "pipeline", "src", "draft-blocks.ts"), "utf8");
const mail = readFileSync(join(REPO, "server", "src", "mail.ts"), "utf8");
const daily = readFileSync(join(REPO, "scripts", "pi-daily.sh"), "utf8");
const exporter = readFileSync(join(REPO, "server", "src", "export.ts"), "utf8");

let passed = 0;
let failed = 0;
function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

// What the code does, read from the code rather than assumed.
const providerWritesProse = /OPENAI_API_KEY/.test(route) && /letter/i.test(aiScore);
const draftsUseOpenAI = /api\.openai\.com/.test(draft);
const resendIsATransport = /SEEKER_RESEND_KEY/.test(mail);
const nightlyBackup = /backup\.sh/.test(daily);
const exportHasUploads = /uploads/.test(exporter);

check("fixture: the provider route writes scores and letters", providerWritesProse);
check("fixture: drafting sends the resume to OpenAI", draftsUseOpenAI);
check("fixture: Resend is a mail transport", resendIsATransport);
check("fixture: a backup runs nightly", nightlyBackup);
check("fixture: the export walks uploads", exportHasUploads);

// The sentences that were false.
check("no longer claims OpenAI writes no score, resume or letter", !/writes no score,\s*no resume and no letter/.test(legal));
check("no longer claims OpenAI is only for the mailbox", !/the one thing in Seeker that calls OpenAI/.test(legal));
check("no longer claims nothing is kept on a schedule", !/Nothing is kept on a schedule/.test(legal));

// The sentences that have to be there instead.
check("names the provider route for scoring and letters", /score|scoring/.test(legal) && /OpenAI[\s\S]{0,400}?(?:letter|resume|scor)/i.test(legal));
check("names the local model router", /router|model this install runs itself|on this machine/i.test(legal));
check("names Resend", /Resend/.test(legal));
check("names Hunter", /Hunter/.test(legal));
check("names Adzuna", /Adzuna/.test(legal));
check("says a backup is taken", /backup/i.test(legal));
check("says uploads are held", /upload/i.test(legal));
check("the version is later than the day it drifted", !/LEGAL_VERSION = "20 August 2026"/.test(legal));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

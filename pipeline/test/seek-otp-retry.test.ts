// The sign-in reads the mailbox again when Himalaya refuses once. On 23 October
// 2026 the 16:03 and 19:13 apply cycles each lost their emailed-code sign-in to a
// single "Resource temporarily unavailable" while the mail labeller held the
// mailbox, and sent nothing.

import { retrying } from "../src/apply/seek-otp.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

const refusal = new Error("Command failed: /usr/local/bin/himalaya -a work envelope list --page-size 30");
const said: string[] = [];
const say = (message: string): void => {
  said.push(message);
};

console.log("a mailbox that refuses once");
{
  let calls = 0;
  const value = await retrying(async () => {
    calls += 1;
    if (calls === 1) throw refusal;
    return "envelopes";
  }, 3, 1, say);
  check("is read on the second attempt", value === "envelopes" && calls === 2, `${value} after ${calls}`);
  check("and the retry is said out loud", said.length === 1 && said[0].includes("attempt 1 of 3"), JSON.stringify(said));
}

console.log("a mailbox that never answers");
{
  said.length = 0;
  let calls = 0;
  let thrown: unknown = null;
  try {
    await retrying(async () => {
      calls += 1;
      throw refusal;
    }, 3, 1, say);
  } catch (err) {
    thrown = err;
  }
  check("is tried three times", calls === 3, String(calls));
  check("and the last refusal is what the caller sees", thrown === refusal, String(thrown));
  check("with a line for each retry, not for the last failure", said.length === 2, JSON.stringify(said));
}

console.log("a mailbox that answers");
{
  let calls = 0;
  const value = await retrying(async () => {
    calls += 1;
    return 7;
  }, 3, 1, say);
  check("is read once", value === 7 && calls === 1, `${value} after ${calls}`);
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");

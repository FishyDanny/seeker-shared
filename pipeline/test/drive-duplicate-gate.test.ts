/**
 * A supervised drive that cannot check for a duplicate does not send.
 *
 * Reviewed on 26 September 2026: the drive's duplicate check ran only when the
 * evaluation carried a company and a title, so an evaluation missing either
 * skipped the check and sent. docs/checks.md names that shape: an absence is
 * satisfied by nothing. Now the send is refused, by name, and the drive falls
 * back to a dry run for that role.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "src", "apply.ts"), "utf8");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const gate = script.indexOf("cannot check the ledger for a duplicate");
// A regex rather than a string with a newline in it: the checkout may be CRLF.
const dup = script.search(/checkDuplicate\(\s*ledger,/);
check("the drive refuses to send when it cannot check for a duplicate", gate !== -1);
check("and that refusal sits before the duplicate check", gate !== -1 && dup !== -1 && gate < dup);
check("the refusal turns the send into a dry run for that role", /cannot check the ledger for a duplicate[\s\S]{0,400}submitThis = false/.test(script));

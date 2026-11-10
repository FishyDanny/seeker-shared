/**
 * A role only a person can send gets its letter, whatever the autopilot has waiting.
 *
 * Added 16 October 2026. `--letters-only` put the roles the autopilot could
 * send before everything else and capped the batch, so a graduate actuarial
 * role on an employer's own form waited behind every Quick Apply role for a
 * letter that might never come. A third of each batch is now kept for them.
 */

import { HANDOVER_LETTER_SHARE, needsAPerson, withShare } from "../src/work-list.js";

function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) throw new Error(`FAIL: ${name}${extra ? ` -- ${extra}` : ""}`);
  console.log(`ok - ${name}`);
}

const linkOut = new Set(["seek-linkout"]);
check("an employer's own form needs a person", needsAPerson("https://unswconnect.unsw.edu.au/campaign/x", "a", linkOut));
check("a Jora listing needs a person", needsAPerson("https://au.jora.com/job/x", "b", linkOut));
check("a SEEK link-out needs a person", needsAPerson("https://www.seek.com.au/job/1", "seek-linkout", linkOut));
check("a SEEK ad not known to hand off does not", !needsAPerson("https://www.seek.com.au/job/2", "seek-quick", linkOut));

const ordered = [...Array.from({ length: 40 }, (_, i) => `quick${i}`), ...Array.from({ length: 40 }, (_, i) => `person${i}`)];
const isPerson = (id: string): boolean => id.startsWith("person");
const batch = withShare(ordered, isPerson, 25, HANDOVER_LETTER_SHARE);
check("the batch is full", batch.length === 25, String(batch.length));
check("a third of it, rounded up, is for a person to send", batch.filter(isPerson).length === 9, batch.join(","));
check("each side keeps its own order", batch.filter(isPerson)[0] === "person0" && batch[0] === "quick0");

const fewPerson = withShare([...ordered.slice(0, 40), "person0", "person1"], isPerson, 25, HANDOVER_LETTER_SHARE);
check("unused places go back to the rest", fewPerson.length === 25 && fewPerson.filter(isPerson).length === 2);

const fewQuick = withShare(["quick0", ...ordered.slice(40)], isPerson, 25, HANDOVER_LETTER_SHARE);
check("and the other way round", fewQuick.length === 25 && fewQuick.filter(isPerson).length === 24);
check("a small backlog is written whole", withShare(["quick0", "person0"], isPerson, 25, HANDOVER_LETTER_SHARE).length === 2);

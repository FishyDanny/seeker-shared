/**
 * The morning applier falls back when Claude cannot score, and says so.
 *
 * On 25 September 2026 the Pi's Claude Code login had expired. All four
 * scoring workers wrote "Failed to authenticate: OAuth session expired" and
 * DONE_1, the script reported "scoring finished after 0s (4 of 4 workers
 * reported)", wrote zero letters, and went on to validate and apply. Nothing
 * was scored, the run exited 0, and the log read like a quiet morning.
 *
 * A worker that reported without exiting 0 is a failure, named. And this host
 * has a second route -- score:ai through the api-key -- so the todo list is
 * scored by that rather than by nobody. The instrument is recorded in
 * scored_by either way; the policy accepts both.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "..", "scripts", "pi-skill-apply.sh"), "utf8");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const at = (needle: string): number => {
  const i = script.indexOf(needle);
  if (i === -1) throw new Error(`FAIL: script lacks ${needle}`);
  return i;
};

check("a worker that did not exit 0 is counted as failed", /DONE_0/.test(script) && /CLAUDE_FAILED/.test(script));
check("the failure is said out loud with the worker's own last line", /say "FAILED: .*claude/.test(script) || /say ".*worker.*failed/.test(script));
check("the todo list is then scored through score:ai with explicit ids", /score:ai -- --profile "\$SLUG" \$\(/.test(script) || /score:ai -- --profile "\$SLUG" \$IDS/.test(script) || /score:ai[^\n]*skill-todo/.test(script));
check("the fallback runs after the workers and before the render", at("CLAUDE_FAILED") < at("rendering resumes"));
// Since 21 October 2026 the autopilot sends only documents written from the
// role's current research, and a letter written here is written from none, so
// it would never be sent: Claude is no longer asked for letters, and the two
// fallbacks that ran --letters-only are gone. The apply cycle's prepare step
// writes each role's letter just in time, on the key (Danny's decision).
check("no letters-only fallback: such a letter is never sent", !script.includes("--letters-only"));
check("Claude is not asked for letters", !/sa-letters|letters-todo|write-cover-letters/.test(script));
check("and the script still scores with Claude", /claude -p/.test(script) && /skill-todo\.json/.test(script));

// The todo list: estimates only, newest first. An api-key or router score is a
// real score the policy accepts, and asking the skill for a second number is
// re-scoring with a different instrument. And the fallback takes the first
// sixty, so the order decides whether a fresh ad is scored on its first
// morning or after it has aged past the policy window.
check("only an estimate is re-scored by the skill", /startswith\("deterministic"\)/.test(script) && !script.includes('if d.get("scored_by") == "skill" or d.get("restricted")'));
check("the todo list is sorted newest first before it is written", /todo\.sort\(key=scraped, reverse=True\)/.test(script) && at("todo.sort(key=scraped") < at("json.dump(todo, sys.stdout)"));

// The todo is filtered through the one work list before any model sees it.
// It knew quick-apply and estimates but not that dedupe makes a fresh listing
// the primary of a role already scored under an older one, so it handed that
// listing to a model as new: 205 of 359 roles scored twice between 28
// September and 3 October 2026.
check("the todo is filtered through work-list --model-scorer", /work-list -- --profile "\$SLUG" --model-scorer/.test(script));
check("after the todo is built and before any worker starts", at("json.dump(todo, sys.stdout)") < at("--model-scorer") && at("--model-scorer") < at("setsid nohup"));
check("and before the score:ai fallback reads it", at("--model-scorer") < at("score:ai -- --profile"));
check("a work-list failure is said, not silent", /work-list failed/.test(script));

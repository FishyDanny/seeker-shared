/**
 * The version pin is written when images are built, not when the app restarts.
 *
 * On 25 September 2026 `deploy-pi.mjs --apply --build` built
 * seeker-pipeline:cc52e78 and reported a complete install, and the Pi's .env
 * still said SEEKER_VERSION=c488ba9. Compose reads that file, so the nightly's
 * `docker compose run pipeline` and every timer would have gone on running
 * the previous pipeline image, with the deploy log saying otherwise. The pin
 * lived inside `if (restart)`, and a pipeline-only change needs no restart.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "..", "scripts", "deploy-pi.mjs"), "utf8");

function check(name: string, ok: boolean): void {
  if (!ok) throw new Error(`FAIL: ${name}`);
  console.log(`ok - ${name}`);
}

const pin = script.indexOf("echo SEEKER_VERSION=${SEEKER_VERSION}) > .env.tmp");
const restartBlock = script.indexOf("if (restart) {");
check("the .env pin exists", pin !== -1);
check("the restart block exists", restartBlock !== -1);
check("the .env pin is written before, and outside, the restart block", pin < restartBlock);
check("the pin is gated on having built images", /if \(build\) \{[\s\S]{0,3000}echo SEEKER_VERSION=\$\{SEEKER_VERSION\}\) > \.env\.tmp/.test(script));

// The post-restart check has to ask about the image just built. Until 26
// September 2026 it inspected `seeker-app:1`, a tag from before images were
// versioned, so every versioned deploy ended with a warning that the container
// was on the wrong image and an exit code of 1 -- while /api/health reported
// the new version. A check that is wrong in the alarming direction gets
// ignored, and then it is not a check.
check(
  "the running-image check inspects the versioned tag, not seeker-app:1",
  script.includes("docker image inspect seeker-app:${SEEKER_VERSION}") && !script.includes("docker image inspect seeker-app:1 "),
);

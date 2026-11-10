// Bundle the app, and bundle the pipeline into it.
//
// The second half is the part that matters. `pipeline/src/worker.ts` spawns
// `npx tsx src/scrape.ts` from a checkout, which is exactly right on a machine
// that has one and impossible on a machine that does not — and a machine that
// does not is the entire point of this app. So the scrapers are compiled to
// plain CommonJS here, at build time, and the app forks those instead.
//
// **The pipeline source is the input, never a copy of it.** There is one
// implementation of a board sweep in this repository and this does not add a
// second; it compiles the one that already exists. If a scraper changes, this
// picks the change up on the next build, and if it stops compiling the build
// fails rather than the app silently shipping last week's version.
//
// `playwright` stays external. It is a real dependency of this app with native
// pieces and a browser registry on disk, and bundling it would break both.

import { build } from "esbuild";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const PIPELINE = join(REPO, "pipeline", "src");
const OUT = join(HERE, "dist");

/**
 * The pipeline steps this app can run.
 *
 * Short on purpose. The five board sweeps gather ads; the server does the
 * filtering, the scoring and the rendering, because that is where the record is
 * and where the guardrails already run. Compiling `score.ts` in here would put a
 * second place judgements are made.
 *
 * ## `apply.ts`, and the reversal it represents
 *
 * This list deliberately excluded it. The reasoning was: an application needs a
 * standing policy, an authorisation recorded against a specific plan, and that
 * plan's hash, and a desktop app has none of the three.
 *
 * That was a statement about what this app HAD, not about what it could have,
 * and all three are now real:
 *
 *   - the policy is pulled from the server, in the shape `loadPolicy` parses,
 *     and cannot be edited here — a worker that could rewrite its own limits
 *     would not be bound by them;
 *   - the authorisation goes through `POST /api/jobs/:id/apply/authorise` with
 *     the plan's hash, exactly as it does on the Pi, using a personal token that
 *     reaches only this account's own profiles;
 *   - the submission ledger is pulled before the run and each entry pushed the
 *     moment it is written, so this machine's duplicate check can see what every
 *     other machine has already sent.
 *
 * The last of those is the one that made the rule right at the time. Without it
 * a laptop applies to employers the server already wrote to, where they can see
 * it. `autopilot.ts` now refuses to consider anything if it cannot read the
 * shared record — an empty ledger and an unreachable one look identical to a
 * duplicate check.
 *
 * What has NOT changed: nothing here decides to apply. The policy does, and the
 * policy is off until somebody types a phrase into the website to turn it on.
 */
const STEPS = [
  "scrape.ts",
  "jora.ts",
  "workforce.ts",
  "employers.ts",
  "workable.ts",
  "vc-boards.ts",
  "apply.ts",
  // Reading this person's replies, on the machine that holds their mailbox
  // password. That machine is this one for everybody except the operator:
  // desktop/src/core/mailbox.ts records why the credential belongs on their own
  // computer, and pipeline/src/mail-account.ts records what happened when the
  // server guessed instead.
  "email-scan.ts",
];

await mkdir(OUT, { recursive: true });

const common = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  logLevel: "info",
};

/**
 * `import.meta.url`, in CommonJS.
 *
 * `pipeline/src/paths.ts` derives its own location from it. Compiled to CJS with
 * no substitution, esbuild leaves it empty and `REPO_ROOT` silently becomes the
 * filesystem root -- which is the worst kind of wrong here, because `ROOT` falls
 * back to `REPO_ROOT` whenever `SEEKER_ROOT` is unset, and a scraper reading and
 * writing under the wrong root does not fail. It works perfectly, on nothing.
 *
 * The runner always sets `SEEKER_ROOT`, so this is a trap rather than a live
 * bug. It is closed anyway: a later step that reads a path from the checkout
 * layout would inherit the bug with no symptom.
 */
const IMPORT_META = {
  define: { "import.meta.url": "__seekerModuleUrl" },
  banner: {
    js: "const __seekerModuleUrl = require('node:url').pathToFileURL(__filename).href;",
  },
};

// --- the Electron halves -----------------------------------------------------
await build({
  ...common,
  entryPoints: [join(HERE, "src", "main.ts")],
  outfile: join(OUT, "main.cjs"),
  external: ["electron", "playwright"],
});

await build({
  ...common,
  entryPoints: [join(HERE, "src", "preload.ts")],
  outfile: join(OUT, "preload.cjs"),
  external: ["electron"],
});

// The bridge the website's own view gets. Separate from the window's preload
// on purpose: the site must not be able to reach the wizard's channels.
await build({
  ...common,
  entryPoints: [join(HERE, "src", "site-preload.ts")],
  outfile: join(OUT, "site-preload.cjs"),
  external: ["electron"],
});

// The window's own UI. Browser target, no Node — it talks to the main process
// through the preload bridge and nothing else.
await build({
  ...common,
  platform: "browser",
  format: "iife",
  entryPoints: [join(HERE, "src", "shell.ts")],
  outfile: join(OUT, "shell.js"),
});

// --- the pipeline ------------------------------------------------------------
const stepsOut = join(OUT, "steps");
// Cleared, not merged. A step dropped from the list above would otherwise stay
// on disk from an earlier build, and the app forks whatever is there -- so a
// step deliberately removed would go on running, which is the one outcome
// removing it was meant to prevent.
await rm(stepsOut, { recursive: true, force: true });
await mkdir(stepsOut, { recursive: true });

const missing = STEPS.filter((s) => !existsSync(join(PIPELINE, s)));
if (missing.length > 0) {
  // Named and fatal. A step that quietly vanished from the bundle is a button
  // that does nothing, and "it found no jobs" is what that looks like.
  throw new Error(`these pipeline steps are missing from ${PIPELINE}: ${missing.join(", ")}`);
}

await build({
  ...common,
  ...IMPORT_META,
  entryPoints: STEPS.map((s) => join(PIPELINE, s)),
  outdir: stepsOut,
  outExtension: { ".js": ".cjs" },
  external: ["playwright"],
});

// A manifest, so the app never guesses at what was compiled. If the build list
// and what is on disk disagree, the app can say so rather than reporting a
// missing step as a step that found nothing.
const built = (await readdir(stepsOut)).filter((f) => f.endsWith(".cjs"));
await writeFile(
  join(OUT, "steps.json"),
  JSON.stringify({ steps: built.map((f) => f.replace(/\.cjs$/, "")) }, null, 2),
  "utf8",
);

console.log(`\nbundled ${String(built.length)} pipeline step(s): ${built.join(", ")}`);
if (built.length !== STEPS.length) {
  throw new Error(`expected ${String(STEPS.length)} steps, bundled ${String(built.length)}`);
}

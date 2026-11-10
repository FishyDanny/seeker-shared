// Push Seeker's source to seeker-host and rebuild its images.
//
//   node scripts/deploy-pi.mjs              # dry run: say what would go
//   node scripts/deploy-pi.mjs --apply      # copy the source across
//   node scripts/deploy-pi.mjs --apply --build   # ...and rebuild both images
//   node scripts/deploy-pi.mjs --apply --build --restart  # ...and restart the app
//
// ## Why this exists separately from sync-pi.mjs
//
// `sync-pi.mjs` moves `sync/` — the record. This moves the code. They are
// deliberately different scripts because they have opposite safety properties:
// the record is irreplaceable and merges, the source is disposable and is meant
// to be overwritten wholesale by whatever the workstation has.
//
// The Pi's copy at /home/pi/seeker is not a git checkout and is not intended
// to become one. Making it one would invite `git pull` on a box that is meant to
// run exactly what was tested here, and would mean a deploy could land a commit
// nobody ran locally.
//
// ## What is excluded, and why each one matters
//
// - `sync/` — the record. It has its own script, and a source deploy that
//   overwrote status overrides with a stale local copy would destroy the
//   operator's own work silently. Excluded here even though `--delete` is not
//   offered, because a future `--delete` must not be able to reach it.
// - `node_modules/` — platform-specific. The workstation's are win32-x64 and the
//   Pi is aarch64; copying them across produces a container that builds and then
//   cannot launch a browser.
// - `.git/`, editor and OS noise — no purpose on a runtime host.
//
// Environment: SEEKER_PI_HOST (default pi@seeker-host.local) and SEEKER_PI_SRC
// (default /home/pi/seeker).

import { spawn, execSync } from "node:child_process";
import { join } from "node:path";

const PI_HOST = process.env.SEEKER_PI_HOST ?? "pi@seeker-host.local";
const PI_SRC = process.env.SEEKER_PI_SRC ?? "/home/pi/seeker";
// The version the images are built as and tagged with: the short git SHA,
// with -dirty when the working tree has uncommitted changes. /api/health
// reports it, and the previous tag stays on the Pi for a rollback.
const SEEKER_VERSION = (() => {
  try {
    const sha = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
    const dirty = execSync("git status --porcelain", { encoding: "utf8" }).trim() !== "";
    return `${sha}${dirty ? "-dirty" : ""}`;
  } catch {
    return "dev";
  }
})();
const REPO = join(import.meta.dirname, "..");

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const build = argv.includes("--build");
const restart = argv.includes("--restart");
/**
 * Send `profiles/` and `config/` to the Pi, overwriting what is there.
 *
 * Deliberate and one-way. Those directories are edited on the Pi through the
 * settings page, so this destroys somebody's typing if they have used it — which
 * is exactly why it is a flag with a warning rather than part of a deploy.
 * Use it to seed a new host, or to push a profile authored here.
 */
const pushProfiles = argv.includes("--push-profiles");
/** Bring the Pi's copies back to this machine. The other direction, same rules. */
const pullProfiles = argv.includes("--pull-profiles");

/**
 * Paths tar must not carry.
 *
 * Written as tar exclude patterns rather than filtered afterwards, so a file
 * that should never leave this machine is never read into the stream at all.
 */
const EXCLUDES = [
  "./sync",
  "./.git",
  "./node_modules",
  "./*/node_modules",
  "./dashboard/dist",
  // `.claude/settings.json` and `.claude/skills/` are source: they are the
  // permissions and the instructions the scoring pass runs under, and the Pi
  // now runs that pass itself. Excluding the whole directory left the Pi with a
  // copy from before the Write()/Edit() fix -- rules naming `./sync/jobs/**`,
  // which matches nothing on a per-profile tree -- and Claude Code there
  // ignored every allow entry. Only the two per-machine files are held back.
  "./.claude/settings.local.json",
  "./.claude/*.local.json",
  // Worktrees agents make for themselves inside the repository. Each holds a
  // full checkout and node_modules junctions into the real packages, which tar
  // follows: on 20 October 2026 two deploys sat "copying source" for over half
  // an hour pushing five of them, gigabytes, to the Pi. Never source.
  "./.claude/worktrees",
  "./*.log",
  "./.env.local",
  "./dashboard/.env.local",
  // The three the dashboard's settings page writes, and which docker-compose.yml
  // now bind-mounts from this directory rather than baking into the image.
  //
  // They stopped being source on 12 August 2026. Before that they were read-only
  // inputs and overwriting them with the workstation's copy was the point; now
  // the Pi's copies are edited by a person through the settings page, and a
  // deploy that carried a stale local USER.md across would silently revert their
  // work rights to whatever this machine last had — the same failure `sync/` is
  // excluded to prevent, with a shorter fuse because a deploy is routine.
  //
  // `--push-profiles` sends them deliberately. There is no automatic direction.
  "./profiles",
  "./config",
  // A per-host secret. It was never excluded, which meant every deploy pushed
  // this machine's OPENAI_API_KEY over the Pi's.
  "./.env",
];

/** The three above, for the deliberate one-way copies. */
const OPERATOR_PATHS = ["./profiles", "./config"];

/**
 * Files inside those paths that a push or pull must NEVER carry.
 *
 * `--push-profiles` replaces the destination wholesale, which is correct for a
 * USER.md and catastrophic for these two: `config/users.json` holds every
 * account and password hash on the receiving host, and `config/session-secret`
 * signs its login cookies. Pushing the workstation's copies across would
 * delete accounts belonging to other people and sign everybody out, and pulling
 * the Pi's across would do the same in reverse.
 *
 * They are per-host by nature, the way `email-signals.json` is per-host in
 * sync-pi.mjs. There is no direction in which copying one is the right thing,
 * so unlike profiles/ there is no flag that moves them: seeding a second host
 * is a deliberate one-off, done by hand, by somebody who has decided to.
 */
const NEVER_SYNCED = ["config/users.json", "config/session-secret"];


function run(cmd, args, { input = null, quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (!quiet) process.stdout.write(d);
    });
    child.stderr.on("data", (d) => {
      err += d;
      if (!quiet) process.stderr.write(d);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(0, 400)}`));
    });
    if (input !== null) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

/** Stream a tar of the working tree straight into tar on the Pi. */
function deploy() {
  return new Promise((resolve, reject) => {
    const tarArgs = ["-czf", "-", "-C", REPO];
    for (const pattern of EXCLUDES) tarArgs.push(`--exclude=${pattern}`);
    tarArgs.push(".");

    const producer = spawn("tar", tarArgs, { stdio: ["ignore", "pipe", "pipe"] });
    const consumer = spawn(
      "ssh",
      ["-o", "BatchMode=yes", PI_HOST, `mkdir -p ${PI_SRC} && tar -xzf - -C ${PI_SRC}`],
      { stdio: ["pipe", "inherit", "inherit"] },
    );

    let tarErr = "";
    producer.stderr.on("data", (d) => {
      tarErr += d;
    });
    producer.stdout.pipe(consumer.stdin);
    producer.on("error", reject);
    consumer.on("error", reject);
    consumer.on("close", (code) => {
      // tar warns about files that changed while being read, which is normal on a
      // working tree and is not a failed deploy. A non-zero ssh exit is.
      if (code === 0) resolve();
      else reject(new Error(`deploy failed (ssh exit ${code}); tar said: ${tarErr.slice(0, 400)}`));
    });
  });
}

/**
 * Copy profiles/ and config/ in one direction, replacing the destination.
 *
 * Streamed through tar rather than rsync, because rsync is not present on the
 * workstation this runs from -- the first attempt to use this flag failed at
 * `rsync: command not found`, which is a poor way to find out that the escape
 * hatch does not open. tar is already the transport `deploy()` uses.
 *
 * The destination is replaced rather than merged, which is the same property
 * rsync's `--delete` was there for: without it, a profile or a resume variant
 * deleted on one side lingers on the other, and a stale USER.md that still
 * scores ads is worse than a missing one that fails loudly.
 *
 * It lands beside the live directories and swaps them in afterwards, so an
 * interrupted transfer leaves the destination as it was. A half-extracted
 * USER.md is a Source of Truth with some of somebody's history missing, and
 * every downstream step would read it without complaint.
 */
async function moveOperatorPaths(direction) {
  const names = OPERATOR_PATHS.map((p) => p.replace("./", ""));
  const staging = names.map((n) => `${n}.incoming`);
  // Carry the never-synced files from the live directory into the staged one
  // before the swap. Excluding them from the tar keeps them off the wire; this
  // is what keeps them on the disk, because the swap replaces the directory
  // rather than merging into it.
  const preserve = NEVER_SYNCED.map((f) => {
    // "config/users.json" -> "config.incoming/users.json". The first path
    // segment is the directory tar renamed on the way in, so the staged copy has
    // to be addressed by its staged name.
    const slash = f.indexOf("/");
    const staged = `${f.slice(0, slash)}.incoming${f.slice(slash)}`;
    return `if [ -f ${f} ]; then mkdir -p $(dirname ${staged}) && cp -p ${f} ${staged}; fi`;
    // Joined with && rather than ';' — and this is load-bearing, not style.
    //
    // ';' terminates a list. With it, everything after the last preserve block
    // becomes a SECOND list that the shell runs unconditionally, so the swap
    // below would move the live directories aside even when the tar extract
    // before it had failed. That destroys the exact property this function
    // documents: an interrupted transfer must leave the destination as it was.
    //
    // '&&' is safe here because an `if` whose test is false still exits 0, so a
    // host that simply has no users.json does not abort the chain.
  }).join(" && ");
  const swap = names
    .map((n) => `rm -rf ${n}.previous && mv ${n} ${n}.previous && mv ${n}.incoming ${n} && rm -rf ${n}.previous`)
    .join(" && ");

  if (direction === "push") {
    const tarArgs = ["-czf", "-", "-C", REPO];
    // Accounts and the cookie-signing key stay on the host that owns them.
    for (const f of NEVER_SYNCED) tarArgs.push(`--exclude=${f}`);
    // Rename on the way out, so the stream cannot land on the live directory
    // even if the extract is cut off part-way.
    for (const n of names) tarArgs.push(`--transform=s|^${n}|${n}.incoming|`);
    tarArgs.push(...names);
    const remote = `cd ${PI_SRC} && rm -rf ${staging.join(" ")} && tar -xzf - -C ${PI_SRC} && ${preserve} && ${swap}`;
    await pipeTar("tar", tarArgs, ["-o", "BatchMode=yes", PI_HOST, remote]);
    return;
  }

  const remoteExcludes = NEVER_SYNCED.map((f) => `--exclude=${f}`).join(" ");
  const remoteTar = `cd ${PI_SRC} && tar -czf - ${remoteExcludes} ${names.join(" ")}`;
  const producer = spawn("ssh", ["-o", "BatchMode=yes", PI_HOST, remoteTar], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  // '&&', for the reason spelled out beside `preserve`: with ';' the swap runs
  // even when the extract that was meant to populate the staging directory did
  // not.
  const localSwap = `${preserve} && ` + names
    .map((n) => `rm -rf ${n}.previous && mv ${n} ${n}.previous && mv ${n}.incoming ${n} && rm -rf ${n}.previous`)
    .join(" && ");
  await new Promise((resolve, reject) => {
    const consumer = spawn(
      "bash",
      [
        "-c",
        `cd "${REPO}" && rm -rf ${staging.join(" ")} && tar -xzf - -C "${REPO}" ${names
          .map((n) => `--transform=s|^${n}|${n}.incoming|`)
          .join(" ")} && ${localSwap}`,
      ],
      { stdio: ["pipe", "inherit", "inherit"] },
    );
    producer.stdout.pipe(consumer.stdin);
    producer.on("error", reject);
    consumer.on("error", reject);
    consumer.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`pull failed (exit ${code})`))));
  });
}

/** Stream a local tar into a command on the Pi. Shared by deploy() and the profile moves. */
function pipeTar(tarCmd, tarArgs, sshArgs) {
  return new Promise((resolve, reject) => {
    const producer = spawn(tarCmd, tarArgs, { stdio: ["ignore", "pipe", "pipe"] });
    const consumer = spawn("ssh", sshArgs, { stdio: ["pipe", "inherit", "inherit"] });
    let tarErr = "";
    producer.stderr.on("data", (d) => {
      tarErr += d;
    });
    producer.stdout.pipe(consumer.stdin);
    producer.on("error", reject);
    consumer.on("error", reject);
    consumer.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`transfer failed (ssh exit ${code}); tar said: ${tarErr.slice(0, 400)}`));
    });
  });
}

console.log(`source ${REPO}`);
console.log(`pi     ${PI_HOST}:${PI_SRC}`);
console.log(`excluding: ${EXCLUDES.join(" ")}`);
console.log(
  "note: profiles/, config/ and .env are edited on the Pi through the settings page and are\n" +
    "      never carried by a deploy. config/users.json and config/session-secret are never\n" +
    "      carried in EITHER direction, even by --push-profiles: they are per-host.\n" +
    "      never carried by a deploy. Use --push-profiles or --pull-profiles to move them\n" +
    "      deliberately; either one overwrites the destination.",
);

if (pushProfiles || pullProfiles) {
  if (pushProfiles && pullProfiles) {
    console.error("pick one direction: --push-profiles or --pull-profiles, not both.");
    process.exit(1);
  }
  const direction = pushProfiles ? "push" : "pull";
  if (!apply) {
    console.log(`\ndry run. Re-run with --apply to ${direction} profiles/ and config/.`);
    process.exit(0);
  }
  console.log(`\n${direction}ing profiles/ and config/ — this overwrites the destination.`);
  await moveOperatorPaths(direction);
  console.log(`${direction} complete.`);
  process.exit(0);
}

if (!apply) {
  console.log("\ndry run. Re-run with --apply to copy, --apply --build to rebuild images.");
  process.exit(0);
}

await deploy();
console.log("source copied.");

// Copied is not running, and saying only the first is how three separate
// changes this week were tested against code that was not on the machine.
//
// Every one of `server/`, `pipeline/`, `dashboard/` and `docs/` is COPIED INTO
// the image at build time. The bind mounts are `profiles/`, `config/`, `.env`
// and `downloads/` -- and nothing else. So a `--apply` without `--build`
// updates the checkout on the Pi and changes nothing whatever about what the
// containers execute, while printing a cheerful "source copied." and exiting 0.
//
// That is the exact shape this repository keeps arguing against: a report that
// is true about the thing it looked at, and silent about the thing that
// actually decided the outcome.
if (!build) {
  console.log("");
  console.log("  NOTE: the running containers still have the PREVIOUS code.");
  console.log("        Everything except profiles/, config/, .env and downloads/ is baked");
  console.log("        into the image, so copying the source changes nothing until you rebuild:");
  console.log("");
  console.log("          node scripts/deploy-pi.mjs --apply --build --restart");
  console.log("");
}

if (build) {
  console.log("\nbuilding images on the Pi (this takes a few minutes on a Pi)...");
  // Falls back to host networking, because buildkit losing DNS on its bridge
  // network presents as `npm error EAI_AGAIN registry.npmjs.org` -- which reads
  // as "npm is down" or "the Pi has no internet" and is neither. DNS resolves
  // from the host and from an ordinary container; only the builder cannot see
  // it. `--network=host` gets the builder the host resolver and the build
  // completes unchanged.
  try {
    await run("ssh", [
      "-o",
      "BatchMode=yes",
      PI_HOST,
      // --profile batch, or the pipeline service is skipped: it sits behind a
      // compose profile, and a plain `compose build` built only the app. The
      // nightly then ran whatever seeker-pipeline image was last built by hand.
      `cd ${PI_SRC} && SEEKER_VERSION=${SEEKER_VERSION} docker compose --profile batch build`,
    ]);
  } catch (err) {
    console.log("");
    console.log("  the build failed; retrying with host networking, which fixes the");
    console.log("  case where the builder cannot resolve the npm registry.");
    console.log("");
    await run("ssh", [
      "-o",
      "BatchMode=yes",
      PI_HOST,
      `cd ${PI_SRC} && docker build --network=host --build-arg SEEKER_VERSION=${SEEKER_VERSION} -t seeker-app:${SEEKER_VERSION} . && ` +
        `docker build --network=host -f Dockerfile.pipeline -t seeker-pipeline:${SEEKER_VERSION} .`,
    ]);
    void err;
  }
  console.log("images built.");
  // The version goes into the Pi's .env, which compose reads from its project
  // directory, so the nightly's `docker compose run pipeline` and any hand
  // `docker compose up -d` start the images just built rather than the last
  // pinned tag. This used to happen only under --restart, and a pipeline-only
  // deploy needs no restart: it built seeker-pipeline:cc52e78, reported a
  // complete install, and left every timer running c488ba9.
  await run("ssh", [
    "-o",
    "BatchMode=yes",
    PI_HOST,
    `cd ${PI_SRC} && (grep -v '^SEEKER_VERSION=' .env 2>/dev/null; echo SEEKER_VERSION=${SEEKER_VERSION}) > .env.tmp && cat .env.tmp > .env && rm .env.tmp`,
  ]);
  console.log(`pinned SEEKER_VERSION=${SEEKER_VERSION} in the Pi's .env.`);
}

if (restart) {
  // Only the app container. The pipeline container is not long-running: it is
  // started by the timer, does one run and exits, so there is nothing to restart
  // and `up -d` on it would leave a container sitting idle. The version pin
  // in .env is written by the build step, whether or not this runs.
  //
  // Detached on the Pi, and its output to a file there. On 30 October 2026 the
  // session running this deploy ended during `up -d`, in the ssh session's
  // foreground. Compose had removed the old container and created the new one,
  // and died before starting it. A container that has never run is not one
  // `restart: unless-stopped` starts, so the site was down for two and a third
  // days and all 16 autopilot runs stopped at their first authorisation. Compose
  // now finishes on the Pi whatever happens to this end.
  await run("ssh", [
    "-o",
    "BatchMode=yes",
    PI_HOST,
    `cd ${PI_SRC} && (SEEKER_VERSION=${SEEKER_VERSION} setsid nohup sh -c 'docker compose up -d seeker; echo "compose exit $?"' > /tmp/seeker-up.log 2>&1 < /dev/null &)`,
  ]);
  // What the container is once compose has finished, not what compose said:
  // `Created` is how the outage above looked from outside, and the checks
  // further down only ran if this script lived to reach them. Compose's own exit
  // first, because the container being replaced reads as running too.
  let state = "";
  let composeExit = "";
  for (let i = 0; i < 60 && !(composeExit !== "" && state === "running"); i += 1) {
    await new Promise((done) => setTimeout(done, 3000));
    try {
      const seen = await run(
        "ssh",
        ["-o", "BatchMode=yes", PI_HOST, "tail -n 1 /tmp/seeker-up.log; docker inspect seeker --format '{{.State.Status}}' 2>/dev/null"],
        { quiet: true },
      );
      const [last = "", status = ""] = seen.trim().split(/\r?\n/);
      composeExit = last.startsWith("compose exit ") ? last.slice("compose exit ".length).trim() : "";
      state = status.trim();
    } catch {
      state = "";
    }
  }
  if (composeExit !== "0" || state !== "running") {
    console.log("");
    console.log(`  NOT RUNNING  compose ${composeExit === "" ? "has not finished" : `exited ${composeExit}`}, and the app container's state is "${state || "unknown"}".`);
    console.log("               Created means it was made and never started. The site is down and");
    console.log("               nothing can be sent until it runs. See what compose said, then start it:");
    console.log("");
    console.log(`                 ssh ${PI_HOST} 'cat /tmp/seeker-up.log; cd ${PI_SRC} && docker compose up -d seeker'`);
    console.log("");
    process.exit(1);
  }
  console.log("app container restarted.");
}

// ---------------------------------------------------------------------------
// Is the container people are actually using running the image just built?
//
// `--build` builds an image; it does not replace a running container, and
// `docker compose build` prints nothing suggesting it should have. So a deploy
// with `--build` and no `--restart` finishes, says "images built", and leaves
// every request being served by whatever was running before.
//
// That is not a hypothetical. On 31 August 2026 the live site was found serving
// from an image built two days earlier: `write-evaluations.ts` inside it was the
// version that never stamped `scored_by`, so 31 evaluations written through the
// public API that morning landed unstamped and the autopilot -- which requires
// the field -- ignored every one of them. The board looked right. The fix had
// been committed, deployed and built, and was not running.
//
// The shape is the one this repository is written against: a step that reports
// success while the thing it was meant to change did not change. So the deploy
// asks the host which image the container is on, rather than assuming the build
// it just ran is what answers the next request.
// ---------------------------------------------------------------------------
{
  const query =
    `docker inspect seeker --format '{{.Image}}' 2>/dev/null; ` +
    // The tag just built, not `seeker-app:1`. That tag is from before images
    // were versioned, and inspecting it made every versioned deploy end with
    // this warning and exit 1 while /api/health reported the new version.
    `docker image inspect seeker-app:${SEEKER_VERSION} --format '{{.Id}}' 2>/dev/null`;
  let running = "";
  let built = "";
  try {
    const out = await run("ssh", ["-o", "BatchMode=yes", PI_HOST, query], { quiet: true });
    [running = "", built = ""] = out.trim().split(/\r?\n/);
  } catch {
    // The host answered nothing useful. Silence is the right outcome: this is a
    // check on top of the deploy, and a broken check must not read as a broken
    // deploy.
    running = "";
  }
  if (running !== "" && built !== "" && running !== built) {
    console.log("");
    console.log("  WARNING  the running app container is NOT on the image that was just built.");
    console.log(`             running: ${running.slice(0, 19)}`);
    console.log(`             built:   ${built.slice(0, 19)}`);
    console.log("           Every request to the site is still being served by the old code,");
    console.log("           and nothing else will say so. Fix it with:");
    console.log("");
    console.log(`             ssh ${PI_HOST} 'cd ${PI_SRC} && docker compose up -d seeker'`);
    console.log("");
    console.log("           or re-run this deploy with --restart.");
  } else if (running !== "" && running === built) {
    console.log("app container is running the current image.");
  }
}

// ---------------------------------------------------------------------------
// Did the deploy actually leave a working install?
//
// Copying the source is one of three things a working deploy needs, and the
// other two are deliberately not copied:
//
//   - SEEKER_SERVICE_TOKEN lives in the Pi's own .env, which this script
//     excludes. Without it the autopilot's authorisation POST is refused and
//     NOTHING IS SENT — which looks exactly like a night with no eligible roles.
//   - config/users.json is never synced in either direction. Without it the Pi
//     serves the first-run page and answers 503 to everything else.
//
// Neither failure announces itself, and the first one is silent for weeks. So
// the deploy asks, rather than reporting success on the strength of having
// copied some files.
//
// Nothing here is a reason to undo the deploy. It is a reason not to walk away.
// ---------------------------------------------------------------------------

/** The hostname to reach the app on, without the ssh user. */
const PI_HOST_NAME = PI_HOST.includes("@") ? PI_HOST.split("@")[1] : PI_HOST;

/**
 * Addresses to try, in order, and why there is more than one.
 *
 * On 20 August 2026 this probe reported UNREACHABLE after a deploy that had
 * worked perfectly: the app was serving, the container was healthy, and
 * `/api/health` answered on the Pi's own loopback and over the tailnet. What it
 * did not answer on was `seeker-host.local:8082`, which is the LAN address and is
 * the only one this asked.
 *
 * Measured the same day from a workstation on the same /24: port 22 on
 * 192.168.1.50 answers, port 8082 does not, and `seeker-host:8082` over Tailscale
 * MagicDNS returns `{"ok":true}`. `docs/multi-user.md` argues that binding to the
 * tailnet is the stronger position anyway, so the LAN address not answering is
 * the intended end state rather than a fault.
 *
 * A probe that reports a successful deploy as a failure is worse than no probe.
 * It is the same class of defect this file's own header is about, inverted: the
 * first one is a failure that looks like success, and this was a success that
 * looked like a failure, which teaches whoever runs it to ignore the output.
 *
 * `SEEKER_PI_APP_HOST` overrides the list entirely for a host reached some other
 * way.
 */
function probeHosts() {
  const override = (process.env.SEEKER_PI_APP_HOST ?? "").trim();
  if (override !== "") return [override];
  // The ssh hostname first, because on a host where it works it is the one the
  // operator thinks in. Then the same name with any `.local` suffix stripped,
  // which is what Tailscale MagicDNS answers to.
  const bare = PI_HOST_NAME.replace(/\.local$/, "");
  return bare === PI_HOST_NAME ? [PI_HOST_NAME] : [PI_HOST_NAME, bare];
}

/** Which address answered, once one has. Reported so the log says where it looked. */
let reachedVia = null;

/** One HTTP status from the Pi, or null if no address answered at all. */
async function probe(path) {
  const hosts = reachedVia === null ? probeHosts() : [reachedVia];
  for (const host of hosts) {
    try {
      const res = await fetch(`http://${host}:8082${path}`, {
        signal: AbortSignal.timeout(8000),
      });
      reachedVia = host;
      return { status: res.status, body: await res.text() };
    } catch {
      // Try the next address. Only an exhausted list is unreachable.
    }
  }
  return null;
}

if (restart || build) {
  console.log("\nchecking what the Pi is actually serving...");

  const health = await probe("/api/health");
  if (health === null) {
    console.log("  UNREACHABLE  none of " + probeHosts().join(", ") + " answered on 8082.");
    console.log("               The source is copied. The app may still be serving:");
    console.log("               check on the Pi itself before concluding otherwise, with");
    console.log("               `ssh " + PI_HOST + " curl -s http://127.0.0.1:8082/api/health`.");
    console.log("               If that answers, the deploy worked and only this probe");
    console.log("               could not reach it; set SEEKER_PI_APP_HOST to the address");
    console.log("               that does. If it does not, look at `docker compose logs seeker`.");
    process.exit(1);
  }
  console.log("  reachable    /api/health answered " + health.status + " via " + reachedVia);

  const session = await probe("/api/auth/session");
  if (session === null || session.status === 404) {
    console.log("  OLD BUILD    /api/auth/session is not there.");
    console.log("               The container is running code from before the login landed.");
    console.log("               Re-run with --build so the image is rebuilt, not just replaced.");
    process.exit(1);
  }
  console.log("  auth build   /api/auth/session answered " + session.status);

  let bootstrapNeeded = false;
  try {
    bootstrapNeeded = JSON.parse(session.body)?.bootstrap_required === true;
  } catch {
    // Unparseable is its own kind of wrong, and the status above already said
    // the route exists. Fall through and let the account check report it.
  }
  if (bootstrapNeeded) {
    console.log("  NO ACCOUNTS  the Pi is in first-run mode and answers 503 to everything else.");
    console.log("               config/users.json is never synced, by design, so this is expected");
    console.log("               on a first deploy and has to be done on the Pi:");
    console.log("");
    console.log(`                 ssh ${PI_HOST} 'cd ${PI_SRC} && docker compose logs seeker | grep First-run'`);
    console.log("");
    console.log("               then open the dashboard and use that code, or run");
    console.log("               `npm run user -- add` on the Pi itself.");
  } else {
    console.log("  accounts     at least one account exists");
  }

  // The service token is checked by asking the app what it saw, rather than by
  // reading the Pi's .env over ssh. The value must not travel, and does not need
  // to: presence is the whole question.
  let tokenSet = null;
  try {
    tokenSet = JSON.parse(session.body)?.service_token_configured;
  } catch {
    tokenSet = null;
  }
  if (tokenSet === false) {
    console.log("  NO TOKEN     SEEKER_SERVICE_TOKEN is not set on the Pi.");
    console.log("               The autopilot will read every form, refuse every authorisation,");
    console.log("               and look exactly like a night with no eligible roles. Fix with:");
    console.log("");
    console.log(`                 ssh ${PI_HOST}`);
    console.log(`                 echo "SEEKER_SERVICE_TOKEN=$(openssl rand -hex 32)" >> ${PI_SRC}/.env`);
    console.log(`                 cd ${PI_SRC} && docker compose up -d seeker`);
    console.log("");
    console.log("               Generate it ON THE PI. Two hosts sharing one token is worse");
    console.log("               than two tokens, and .env is deliberately never copied.");
  } else if (tokenSet === true) {
    console.log("  token        SEEKER_SERVICE_TOKEN is set");
  }

  if (bootstrapNeeded || tokenSet === false) {
    console.log("");
    console.log("deploy finished, install INCOMPLETE. See the lines above.");
    // `process.exitCode` rather than `process.exit()`. The probes above use
    // `AbortSignal.timeout`, which leaves a live timer handle behind, and
    // exiting on top of one trips a libuv assertion on Windows:
    //
    //   Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\winsync.c
    //
    // Printed after "deploy finished", which makes a correct run look like a
    // crash. That is the same defect as the probe above it -- output nobody can
    // believe -- and it is one word to fix.
    process.exitCode = 1;
  } else {
    console.log("\ndeploy finished, and the Pi is serving a complete install.");
  }
}

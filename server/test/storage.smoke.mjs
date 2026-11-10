// An unreadable store must not answer like an empty one.
//
// This is the single rule storage.ts exists for, and it is the one that cannot
// be verified by reading the code: every one of these endpoints returns a
// perfectly well-formed empty result when it goes wrong, and an empty result is
// exactly what a quiet week looks like.
//
// Run against a server with SEEKER_ROOT pointing at a scratch tree. The test
// breaks a directory, asks, and puts it back.
//
// ## Why it replaces the directory with a file
//
// chmod is the obvious way to make a directory unreadable and it does not work
// here: the suite runs on Windows too, where the permission bits do not produce
// EACCES on readdir, and it does nothing at all when the process is root, which
// is what it is inside the container. Replacing the directory with a regular
// file produces ENOTDIR on every platform and for every user — a different errno
// from the one the code special-cases, which is the point.

import { rename, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:4399";
const ROOT = process.env.SEEKER_ROOT ?? "";

let passed = 0;
let failed = 0;

function check(name, ok, extra = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function call(path, cookie) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "content-type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
  });
  const text = await res.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 120);
    }
  }
  return { status: res.status, body };
}

/** Make `dir` unreadable as a directory, run `fn`, then put it back. */
async function whileBroken(dir, fn) {
  const aside = `${dir}.aside`;
  await rename(dir, aside);
  await writeFile(dir, "not a directory", "utf8");
  try {
    return await fn();
  } finally {
    await rm(dir, { force: true });
    await rename(aside, dir);
  }
}

const run = async () => {
  console.log(`\nSeeker storage smoke test against ${BASE}\n`);

  if (ROOT === "") {
    console.log("  SEEKER_ROOT is not set; refusing to break directories under a real install.");
    process.exit(1);
  }

  const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "smoke_a", password: "smoke-test-password-a" }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  // The baseline. Without this every assertion below could be passing because
  // the endpoint is broken for some other reason entirely — the vacuous pass
  // this repository has now shipped three times.
  const ok = await call("/api/jobs?profile=smoke_one", cookie);
  check("the board answers 200 when everything is fine", ok.status === 200, `got ${ok.status}`);

  const jobsDir = join(ROOT, "sync", "smoke_one", "jobs");
  const broken = await whileBroken(jobsDir, () => call("/api/jobs?profile=smoke_one", cookie));
  check(
    "an unreadable evaluations directory answers 503, not an empty board",
    broken.status === 503,
    `got ${broken.status} ${JSON.stringify(broken.body)}`,
  );
  check(
    "and says so in a way that names the problem",
    broken.body?.error === "storage_unavailable",
    JSON.stringify(broken.body),
  );
  check(
    "and states that empty and unavailable are different",
    typeof broken.body?.detail === "string" && broken.body.detail.includes("NOT the same"),
    JSON.stringify(broken.body?.detail),
  );

  const afterwards = await call("/api/jobs?profile=smoke_one", cookie);
  check(
    "the board recovers once the directory is back",
    afterwards.status === 200,
    `got ${afterwards.status}`,
  );

  const rawDir = join(ROOT, "sync", "smoke_one", "raw");
  const rawBroken = await whileBroken(rawDir, () => call("/api/raw?profile=smoke_one", cookie));
  check(
    "an unreadable raw-ads directory does not answer as no ads scraped",
    rawBroken.status >= 500,
    `got ${rawBroken.status} ${JSON.stringify(rawBroken.body)}`,
  );

  // The one that matters most: an unreadable profiles/ used to render as "this
  // account owns nothing", which is the empty state every new person sees.
  const profilesDir = join(ROOT, "profiles");
  const profilesBroken = await whileBroken(profilesDir, () => call("/api/profiles", cookie));
  check(
    "an unreadable profiles directory does not answer as owning no profiles",
    profilesBroken.status >= 500,
    `got ${profilesBroken.status} ${JSON.stringify(profilesBroken.body)}`,
  );

  const profilesBack = await call("/api/profiles", cookie);
  check(
    "and profiles come back afterwards",
    profilesBack.status === 200 && (profilesBack.body?.profiles ?? []).length > 0,
    JSON.stringify(profilesBack.body),
  );

  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("storage smoke crashed:", err);
  process.exit(1);
});

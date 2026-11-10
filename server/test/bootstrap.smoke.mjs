// The first-run path, end to end, on an install with profiles already on disk.
//
// Run against a server with SEEKER_ROOT pointing at a scratch tree that has
// profile directories but no config/users.json. scripts/run-smoke.sh does that.
//
// The case this exists for: the first account used to be created owning nothing,
// and landed on a board saying "Nothing here yet" with every scored role sitting
// on the disk beside it. The fix was a CLI command nobody new would know to run.

const BASE = process.env.BASE ?? "http://127.0.0.1:4398";
const CODE = process.env.BOOTSTRAP_CODE ?? "";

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

async function call(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers ?? {}) },
  });
  const text = await res.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 200);
    }
  }
  return { status: res.status, body, cookie: res.headers.get("set-cookie") };
}

const run = async () => {
  console.log(`\nSeeker bootstrap smoke test against ${BASE}\n`);

  const session = await call("/api/auth/session");
  check(
    "an install with no accounts reports bootstrap_required",
    session.body?.bootstrap_required === true,
    JSON.stringify(session.body),
  );

  const jobs = await call("/api/jobs?profile=adopt_me");
  check("and refuses data with 503, not 200", jobs.status === 503, `got ${jobs.status}`);

  // The listing is gated on the code. This is the part worth asserting: a
  // profile slug is a person's name, and the login page is reachable by anything
  // on the LAN.
  const listNoCode = await call("/api/auth/bootstrap/profiles", {
    method: "POST",
    body: JSON.stringify({ code: "WRONGWRONG" }),
  });
  check(
    "the profile listing refuses a wrong first-run code",
    listNoCode.status === 403,
    `got ${listNoCode.status}`,
  );

  const list = await call("/api/auth/bootstrap/profiles", {
    method: "POST",
    body: JSON.stringify({ code: CODE }),
  });
  check("with the code, it lists what is on disk", list.status === 200, `got ${list.status}`);
  const slugs = (list.body?.profiles ?? []).map((p) => p.slug);
  check("and finds the profile sitting there", slugs.includes("adopt_me"), JSON.stringify(slugs));

  const badAdopt = await call("/api/auth/bootstrap", {
    method: "POST",
    body: JSON.stringify({
      code: CODE,
      username: "first",
      password: "a-perfectly-long-password",
      adopt: ["does_not_exist"],
    }),
  });
  check("adopting a profile that does not exist is refused", badAdopt.status === 400, `got ${badAdopt.status}`);

  const created = await call("/api/auth/bootstrap", {
    method: "POST",
    body: JSON.stringify({
      code: CODE,
      username: "first",
      display_name: "First Admin",
      password: "a-perfectly-long-password",
      adopt: ["adopt_me"],
    }),
  });
  check("the first account is created", created.status === 201, `got ${created.status} ${JSON.stringify(created.body)}`);
  check("it is an administrator", created.body?.user?.admin === true, JSON.stringify(created.body?.user));
  check(
    "and it owns the profile it adopted",
    (created.body?.user?.profiles ?? []).includes("adopt_me"),
    JSON.stringify(created.body?.user?.profiles),
  );

  const cookie = (created.cookie ?? "").split(";")[0];
  const board = await call("/api/jobs?profile=adopt_me", { headers: { Cookie: cookie } });
  check(
    "the very first screen has data on it, rather than being empty",
    board.status === 200,
    `got ${board.status}`,
  );

  // The property the empty default was protecting, and it must survive.
  const other = await call("/api/jobs?profile=not_mine", { headers: { Cookie: cookie } });
  check(
    "a profile it did NOT adopt is still not readable",
    other.status === 404,
    `got ${other.status}`,
  );

  const again = await call("/api/auth/bootstrap", {
    method: "POST",
    body: JSON.stringify({ code: CODE, username: "second", password: "another-long-password" }),
  });
  check("bootstrap is closed once an account exists", again.status === 409, `got ${again.status}`);

  const listAfter = await call("/api/auth/bootstrap/profiles", {
    method: "POST",
    body: JSON.stringify({ code: CODE }),
  });
  check(
    "and so is the profile listing it depends on",
    listAfter.status === 409,
    `got ${listAfter.status}`,
  );

  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("bootstrap smoke crashed:", err);
  process.exit(1);
});

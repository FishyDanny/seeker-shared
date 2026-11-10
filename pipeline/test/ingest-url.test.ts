// A job nobody scraped: a pasted link, fetched through the guard, or pasted ad text.
//
// A link goes through robots.txt and the guarded fetch (a private address, or a
// redirect into one, is never requested), SEEK's own job pages are not fetched
// at all, and pasted text is the person's own act: written as plain text under
// `source: "pasted"`, never read as markup.
//
// Nothing here touches the network. `FetchDeps` is injected and the fake records
// every URL it was asked for, so a test can say what was never requested.

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FetchDeps } from "../src/extract/guarded-fetch.js";
import { buildAdId, canonicaliseUrl, hash8 } from "../src/extract/identity.js";
import type { Profile } from "../src/profile.js";
import type { RawAd } from "../src/types.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

/** Whether the promise rejects with a message matching the pattern. */
async function rejects(promise: Promise<unknown>, pattern: RegExp): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (err) {
    return pattern.test(err instanceof Error ? err.message : String(err));
  }
}

/** The message a promise rejects with, or "" when it does not reject. */
async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const PIPELINE = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = await mkdtemp(join(tmpdir(), "seeker-ingest-url-"));
process.env.SEEKER_ROOT = root;

const profileDir = join(root, "profiles", "t");
const syncDir = join(root, "sync", "t");
const rawDir = join(syncDir, "raw");
await mkdir(profileDir, { recursive: true });
await mkdir(syncDir, { recursive: true });
await writeFile(
  join(profileDir, "search.json"),
  JSON.stringify({ name: "T", label: "T", prefilter: { discipline: "software", titleAllowlist: "engineer" } }),
  "utf8",
);

const profile: Profile = {
  slug: "t",
  search: {} as Profile["search"],
  sotPath: join(profileDir, "USER.md"),
  rawDir,
  jobsDir: join(syncDir, "jobs"),
  resumesDir: join(syncDir, "resumes"),
  queueFile: join(syncDir, "queue.json"),
  variantsDir: join(profileDir, "resume-variants"),
  employersFile: join(profileDir, "employers.json"),
  coverLettersDir: join(syncDir, "cover-letters"),
  coverLetterEditsFile: join(syncDir, "cover-letter-edits.json"),
  contactsDir: join(syncDir, "contacts"),
  correspondenceFile: join(syncDir, "correspondence.json"),
  applyAnswersFile: join(syncDir, "apply-answers.json"),
  applyPlansDir: join(syncDir, "apply-plans"),
};

async function rawFiles(): Promise<string[]> {
  try {
    return (await readdir(rawDir)).filter((n) => n.endsWith(".json")).sort();
  } catch {
    return [];
  }
}
async function readRaw(id: string): Promise<RawAd> {
  return JSON.parse(await readFile(join(rawDir, `${id}.json`), "utf8")) as RawAd;
}

// --- a fake network -------------------------------------------------------------

type Reply = [status: number, bodyOrLocation: string];
interface Fake {
  deps: FetchDeps;
  /** Every URL the fake fetch was asked for, in order. */
  fetched: string[];
}
/**
 * Hosts map to the address they resolve to; a host not listed does not resolve.
 * A URL not listed answers 404 with nothing in it, which is what a site with no
 * robots.txt says.
 */
function makeDeps(hosts: Record<string, string>, replies: Record<string, Reply> = {}): Fake {
  const fetched: string[] = [];
  const deps: FetchDeps = {
    lookup: async (host) => {
      const address = hosts[host];
      if (address === undefined) throw new Error(`ENOTFOUND ${host}`);
      return [{ address }];
    },
    fetch: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetched.push(url);
      const [status, body] = replies[url] ?? [404, ""];
      if (status >= 300 && status < 400) return new Response(null, { status, headers: { location: body } });
      return new Response(body, { status });
    },
  };
  return { deps, fetched };
}

const AD_PARAGRAPH =
  "You will design and build search and ranking services used by thousands of customers every day. " +
  "We work in small teams, review each other's code and ship every week. You will own features end to end, " +
  "from the first sketch to the production dashboard that tells us whether it worked.";
const LONG_AD = `${AD_PARAGRAPH}\n\nRequirements\n- A degree in computer science or similar\n- Experience with TypeScript\n`;

const LD_PAGE = `<html><head><title>Ignored title</title><script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "JobPosting",
  title: "Staff Search Engineer",
  description: `<p>${AD_PARAGRAPH}</p>`,
  hiringOrganization: { "@type": "Organization", name: "Canva" },
  jobLocation: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Sydney", addressCountry: "Australia" } },
})}</script></head><body></body></html>`;

const PLAIN_PAGE = `<html><head><title>Data Analyst</title></head><body><main><p>${AD_PARAGRAPH}</p></main></body></html>`;

// --- importing the module -------------------------------------------------------

console.log("\nImporting the module\n");

// Until this task, importing ingest-url.ts ran main(), which printed a usage
// line and exited 2. Run in a child with no arguments, an import must print
// nothing, exit 0 and write nothing; and the same file run as the entry point
// with no arguments must still print its usage, so the guard is not simply off.
const probe = join(root, "probe.mjs");
await writeFile(probe, 'await import(process.argv[2]);\nconsole.log("imported");\n', "utf8");
const imported = spawnSync(process.execPath, ["--import", "tsx", probe, pathToFileURL(join(PIPELINE, "src", "ingest-url.ts")).href], {
  cwd: PIPELINE,
  env: { ...process.env, SEEKER_ROOT: root },
  encoding: "utf8",
});
const importedWithoutSideEffects =
  imported.status === 0 && imported.stdout.trim() === "imported" && imported.stderr.trim() === "" && (await rawFiles()).length === 0;
check("importing the module runs nothing", importedWithoutSideEffects, `exit ${String(imported.status)}: ${imported.stdout}${imported.stderr}`.slice(0, 300));

const bare = spawnSync(process.execPath, ["--import", "tsx", join("src", "ingest-url.ts")], {
  cwd: PIPELINE,
  env: { ...process.env, SEEKER_ROOT: root },
  encoding: "utf8",
});
check("run as the entry point with no arguments it says how to use it", bare.status === 2 && /usage/i.test(bare.stderr), `exit ${String(bare.status)}: ${bare.stderr}`.slice(0, 300));

const mod = await import("../src/ingest-url.js");
check("the module exports ingest", typeof mod.ingest === "function");

// --- a pasted link --------------------------------------------------------------

console.log("\nA pasted link\n");

check(
  "a private address is refused",
  await rejects(mod.ingest(profile, { url: "https://intranet.example/job" }, makeDeps({ "intranet.example": "10.1.2.3" }).deps), /private/),
);
{
  const fake = makeDeps({ "intranet.example": "10.1.2.3" });
  await rejects(mod.ingest(profile, { url: "https://intranet.example/job" }, fake.deps), /./);
  check("and nothing was requested from it", fake.fetched.length === 0, fake.fetched.join(", "));
}
check("a refused link wrote nothing", (await rawFiles()).length === 0);

{
  const fake = makeDeps(
    { "careers.example": "93.184.216.34", "intranet.example": "10.1.2.3" },
    { "https://careers.example/jobs/9": [302, "https://intranet.example/inside"] },
  );
  check("a redirect into a private address is refused", await rejects(mod.ingest(profile, { url: "https://careers.example/jobs/9", title: "x", company: "y" }, fake.deps), /private/));
  check("and the private hop was never requested", !fake.fetched.some((u) => u.includes("intranet.example")), fake.fetched.join(", "));
}

{
  const fake = makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/robots.txt": [200, "User-agent: *\nDisallow: /jobs/\n"] });
  check(
    "a page robots.txt disallows says to paste the text instead",
    await rejects(mod.ingest(profile, { url: "https://careers.example/jobs/1" }, fake.deps), /paste the ad text instead/i),
  );
  check("and the page itself was never requested", !fake.fetched.includes("https://careers.example/jobs/1"), fake.fetched.join(", "));
}

{
  // robots.txt was read for the host the link named. A redirect lands on another
  // host with a robots.txt of its own, which is read too, as research/verify.ts
  // does, and a page it disallows is discarded: fetched, never written.
  const hosts = { "careers.example": "93.184.216.34", "ats.example": "93.184.216.35", "www.seek.com.au": "104.18.0.1" };
  const count = (await rawFiles()).length;

  const refused = makeDeps(hosts, {
    "https://careers.example/jobs/5": [302, "https://ats.example/p/5"],
    "https://ats.example/robots.txt": [200, "User-agent: *\nDisallow: /p/\n"],
    "https://ats.example/p/5": [200, LD_PAGE],
  });
  const message = await mod.ingest(profile, { url: "https://careers.example/jobs/5" }, refused.deps).then(
    () => "",
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );
  check(
    "a redirect to a page the final host's robots.txt disallows is refused, naming where it landed",
    /redirected to https:\/\/ats\.example\/p\/5/.test(message) && /robots\.txt disallows/.test(message) && /paste the ad text instead/i.test(message),
    message,
  );
  check("the final host's robots.txt was read", refused.fetched.includes("https://ats.example/robots.txt"), refused.fetched.join(", "));
  check("the page that was fetched is discarded, not written", (await rawFiles()).length === count);

  const allowed = makeDeps(hosts, {
    "https://careers.example/jobs/6": [302, "https://ats.example/p/6"],
    "https://ats.example/p/6": [200, LD_PAGE],
  });
  const landed = await mod.ingest(profile, { url: "https://careers.example/jobs/6" }, allowed.deps);
  check("a redirect to a page the final host allows is read", landed.tier === "json-ld" && (await rawFiles()).length === count + 1, landed.tier);
  check(
    "and the final host's robots.txt was read after the page it guards, not before the redirect was known",
    allowed.fetched.indexOf("https://ats.example/robots.txt") > allowed.fetched.indexOf("https://ats.example/p/6") && allowed.fetched.includes("https://ats.example/robots.txt"),
    allowed.fetched.join(", "),
  );

  const toSeek = makeDeps(hosts, { "https://careers.example/jobs/7": [302, "https://www.seek.com.au/job/777"], "https://www.seek.com.au/job/777": [200, LD_PAGE] });
  check(
    "a redirect into SEEK is refused whatever SEEK's robots.txt says, and the page is discarded",
    await rejects(mod.ingest(profile, { url: "https://careers.example/jobs/7" }, toSeek.deps), /SEEK.*paste the ad text instead/i),
  );
  // The same redirect with the landing host spelled with a trailing dot.
  const toSeekDotted = makeDeps(hosts, { "https://careers.example/jobs/8": [302, "https://www.seek.com.au./job/777"], "https://www.seek.com.au./job/777": [200, LD_PAGE] });
  check(
    "and so is one that lands on SEEK spelled with a trailing dot",
    await rejects(mod.ingest(profile, { url: "https://careers.example/jobs/8" }, toSeekDotted.deps), /SEEK.*paste the ad text instead/i),
  );
  check("and wrote nothing", (await rawFiles()).length === count + 1);
}

{
  // SEEK's own robots.txt disallows its job pages, and its terms prohibit
  // automated reading. A pasted SEEK link is refused before any request, the
  // robots.txt fetch included, so even a SEEK that re-allowed them changes nothing.
  const fake = makeDeps({ "www.seek.com.au": "104.18.0.1", "seek.com.au": "104.18.0.1" });
  const results = await Promise.all(
    [
      "https://www.seek.com.au/job/12345678",
      "https://seek.com.au/job/12345678?type=standard",
      "https://www.seek.co.nz/job/1",
      // A fully qualified name is the same host, and a test on the name alone misses it.
      "https://www.seek.com.au./job/12345678",
    ].map((url) =>
      rejects(mod.ingest(profile, { url }, fake.deps), /paste the ad text/i),
    ),
  );
  check("a SEEK link is refused with a request to paste the ad text", results.every(Boolean), results.join(","));
  check("and SEEK was not asked for anything", fake.fetched.length === 0, fake.fetched.join(", "));
}

{
  const fake = makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/1?utm_source=chat": [200, LD_PAGE], "https://careers.example/jobs/1": [200, LD_PAGE] });
  const result = await mod.ingest(profile, { url: "https://careers.example/jobs/1?utm_source=chat" }, fake.deps);
  const ad = await readRaw(result.id);
  check("a JSON-LD page is read through the guard", result.tier === "json-ld" && ad.job_title === "Staff Search Engineer" && ad.company === "Canva", JSON.stringify({ tier: result.tier, title: ad.job_title, company: ad.company }));
  check("robots.txt is read before the page", fake.fetched[0] === "https://careers.example/robots.txt" && fake.fetched.length === 2, fake.fetched.join(", "));
  check("a link keeps its employer source and loses its tracking query", ad.source === "employer" && ad.url === "https://careers.example/jobs/1");
  check("the id is the shared scheme", result.id === buildAdId("Canva", "Staff Search Engineer", "https://careers.example/jobs/1"));
  check("the first ingest did not exist", result.existed === false);
  const again = await mod.ingest(profile, { url: "https://careers.example/jobs/1?utm_source=chat" }, makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/1?utm_source=chat": [200, LD_PAGE] }).deps);
  check("ingesting it again reports that it existed, under the same id", again.existed === true && again.id === result.id);
}

{
  // The paste form's link mode (final review D1 = C6, 22 October 2026): a link
  // a person pasted is his role, stored as pasted with the link in `url`, so
  // the autopilot's pasted gate, liveness and the closed-ad recheck all leave
  // it alone by construction, as they do pasted text. The command line's
  // `--url` for a special request keeps the employer source.
  const fake = makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/9?utm_source=chat": [200, LD_PAGE] });
  const result = await mod.ingest(profile, { url: "https://careers.example/jobs/9?utm_source=chat", pasted: true }, fake.deps);
  const ad = await readRaw(result.id);
  check("a pasted link is stored as pasted", ad.source === "pasted", String(ad.source));
  check("with the link it was read from in its own field", ad.url === "https://careers.example/jobs/9", ad.url);
  check("still read through the guard, robots.txt first", fake.fetched[0] === "https://careers.example/robots.txt", fake.fetched.join(", "));
}

{
  const fake = makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/2": [200, PLAIN_PAGE] });
  const result = await mod.ingest(profile, { url: "https://careers.example/jobs/2", company: "Atlassian" }, fake.deps);
  const ad = await readRaw(result.id);
  check("a page with no JSON-LD falls back to its text and says so", result.tier === "dom" && ad.job_title === "Data Analyst" && ad.company === "Atlassian", `${result.tier} / ${ad.job_title}`);
}

check(
  "a page naming no company is refused rather than guessed",
  await rejects(mod.ingest(profile, { url: "https://careers.example/jobs/3" }, makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/3": [200, PLAIN_PAGE] }).deps), /company/),
);
check(
  "a page whose body is too short to be an ad is refused",
  await rejects(
    mod.ingest(
      profile,
      { url: "https://careers.example/jobs/4", company: "Atlassian" },
      makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/4": [200, "<html><head><title>Role</title></head><body><p>Loading.</p></body></html>"] }).deps,
    ),
    /too short/,
  ),
);

// --- pasted text ----------------------------------------------------------------

console.log("\nPasted text\n");

const before = (await rawFiles()).length;
const pasted = await mod.ingest(profile, { title: "Search Engineer", company: "Xero", text: LONG_AD });
const pastedAd = await readRaw(pasted.id);
check("pasted text becomes a raw ad", pastedAd.source === "pasted");
check("it carries the title, company and the text as typed", pastedAd.job_title === "Search Engineer" && pastedAd.company === "Xero" && pastedAd.body === LONG_AD.trim());
check("with no link it is pasted:<hash8>", /^pasted:[0-9a-f]{8}$/.test(pastedAd.url) && pastedAd.url === `pasted:${hash8(LONG_AD.trim())}`, pastedAd.url);
check("its id is the shared scheme over that address", pasted.id === buildAdId("Xero", "Search Engineer", pastedAd.url));
check("the tier says it was pasted", pasted.tier === "pasted" && pasted.existed === false);
check("the body hash is of the body", pastedAd.body_hash === hash8(pastedAd.body));
check("exactly one ad was written", (await rawFiles()).length === before + 1);

{
  const fake = makeDeps({});
  const path = join(profile.rawDir, `${pasted.id}.json`);
  const inodeBefore = (await stat(path, { bigint: true })).ino;
  const again = await mod.ingest(profile, { title: "Search Engineer", company: "Xero", text: `  ${LONG_AD}\n\n` }, fake.deps);
  check("the same paste again is the same ad", again.id === pasted.id && again.existed === true);
  check("a paste fetches nothing", fake.fetched.length === 0);
  // Final review D, M6: written in place, a write cut short by the 90-second
  // kill leaves a torn raw ad the pre-filter queues as unreadable. Written to a
  // temporary file and renamed over it, the file is the old ad or the new one;
  // a rename makes a new file, which a write in place does not.
  const inodeAfter = (await stat(path, { bigint: true })).ino;
  check(
    "the raw ad is replaced by a rename, never written in place (final review D, M6)",
    inodeBefore === 0n || inodeAfter !== inodeBefore,
    `${String(inodeBefore)} then ${String(inodeAfter)}`,
  );
  check("and leaves no temporary file behind", (await readdir(profile.rawDir)).every((f) => f.endsWith(".json")), (await readdir(profile.rawDir)).join(","));
}

{
  const link = "https://careers.xero.example/jobs/55?utm_source=chat#apply";
  const withLink = await mod.ingest(profile, { title: "Search Engineer", company: "Xero", text: LONG_AD, url: link }, makeDeps({ "careers.xero.example": "93.184.216.34" }).deps);
  const ad = await readRaw(withLink.id);
  check("a paste with a link keeps the link, canonicalised", ad.source === "pasted" && ad.url === canonicaliseUrl(link) && ad.url === "https://careers.xero.example/jobs/55", ad.url);
  check("and is filed apart from the same text with no link", withLink.id !== pasted.id);
}

console.log("\nA link given with pasted text\n");

{
  // The link is recorded, not fetched, but later steps load a stored address in
  // a browser, so it is held to the guard's refusals: nothing is written and
  // nothing is requested for any of these.
  const hosts = { "careers.example": "93.184.216.34", "intranet.example": "10.1.2.3", "www.seek.com.au": "104.18.0.1" };
  const probes: Array<[name: string, url: string, why: RegExp]> = [
    ["a private IPv4 address", "http://10.1.2.3/admin", /private address/],
    ["a loopback address with a port and a path", "http://127.0.0.1:8082/api/health", /private address/],
    ["a loopback address in decimal form", "http://2130706433/", /private address/],
    ["the link-local address cloud hosts answer metadata on", "http://169.254.169.254/latest/meta-data/", /private address/],
    ["a loopback IPv6 address", "http://[::1]/", /private address/],
    ["an IPv4-mapped loopback address", "http://[::ffff:127.0.0.1]/", /private address/],
    ["localhost", "http://localhost/", /private name/],
    ["a subdomain of localhost", "http://app.localhost:3000/", /private name/],
    ["a .local name", "http://printer.local/", /private name/],
    ["an .internal name", "http://wiki.corp.internal/jobs/1", /private name/],
    ["a name with no dot", "http://intranet/jobs/1", /not a public host name/],
    ["a public name that resolves to a private address", "https://intranet.example/jobs/1", /resolves to a private address/],
    ["a name that does not resolve", "https://nosuch.example/jobs/1", /does not resolve/],
    ["a user name and password in the address", "https://user:secret@careers.example/jobs/1", /user name or password/],
    ["a user name alone", "https://admin@careers.example/jobs/1", /user name or password/],
    ["a host name ending in a dot", "https://careers.example./jobs/1", /ends in a dot/],
    ["SEEK spelled with a trailing dot", "https://www.seek.com.au./job/1", /ends in a dot/],
    ["an address that is not http", "ftp://careers.example/jobs/1", /not a web address/],
    ["a javascript address", "javascript:alert(1)", /not a web address/],
  ];
  const before = (await rawFiles()).length;
  const fake = makeDeps(hosts);
  for (const [name, url, why] of probes) {
    check(`${name} is refused: ${url}`, await rejects(mod.ingest(profile, { title: "Probe Engineer", company: "Probe Co", text: LONG_AD, url }, fake.deps), why));
  }
  check("none of them wrote anything", (await rawFiles()).length === before, `${String((await rawFiles()).length)} vs ${String(before)}`);
  check("and none of them was requested", fake.fetched.length === 0, fake.fetched.join(", "));

  // A refusal is printed, and the CLI's output is kept in a run record, so no
  // message may quote a password or a token from the address it refused. Each of
  // these is refused (a message is there) and carries none of the secret.
  const SECRET = "hunter2secret";
  const secretive: Array<[name: string, input: { url: string; text?: string }]> = [
    ["a password in a pasted link", { url: `https://user:${SECRET}@careers.example/jobs/1`, text: LONG_AD }],
    ["a password beside a private address", { url: `https://user:${SECRET}@10.1.2.3/admin`, text: LONG_AD }],
    ["a password in an address that is not http", { url: `ftp://user:${SECRET}@careers.example/jobs/1`, text: LONG_AD }],
    ["a token in the query of a refused pasted link", { url: `https://careers.example./jobs/1?token=${SECRET}`, text: LONG_AD }],
    ["a token in the query of a private pasted link", { url: `http://localhost/?token=${SECRET}`, text: LONG_AD }],
    ["a password in a link to fetch", { url: `https://user:${SECRET}@careers.example/jobs/1` }],
    ["a password in a link to fetch that is not http", { url: `ftp://user:${SECRET}@careers.example/jobs/1` }],
  ];
  for (const [name, input] of secretive) {
    const message = await messageOf(mod.ingest(profile, { title: "Probe Engineer", company: "Probe Co", ...input }, fake.deps));
    check(`${name} is refused without quoting it`, message !== "" && !message.includes(SECRET), message);
  }
  const disallowing = makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/robots.txt": [200, "User-agent: *\nDisallow: /jobs/\n"] });
  const disallowed = await messageOf(mod.ingest(profile, { url: `https://careers.example/jobs/1?token=${SECRET}` }, disallowing.deps));
  check("a page robots.txt disallows is refused without quoting the query", disallowed !== "" && !disallowed.includes(SECRET), disallowed);
  check("and what the message does show is where the link went", /careers\.example\/jobs\/1/.test(disallowed), disallowed);
  check("the credential refusal still says what was wrong", /user name or password/.test(await messageOf(mod.ingest(profile, { title: "Probe Engineer", company: "Probe Co", text: LONG_AD, url: `https://user:${SECRET}@careers.example/jobs/1` }, fake.deps))));
  check("a link to fetch with credentials is refused before anything is requested", fake.fetched.length === 0, fake.fetched.join(", "));

  // The same ad with a public link is taken, so the refusals above are about the link.
  const good = await mod.ingest(profile, { title: "Probe Engineer", company: "Probe Co", text: LONG_AD, url: "https://careers.example/jobs/77" }, fake.deps);
  check("a public link is accepted", (await readRaw(good.id)).url === "https://careers.example/jobs/77");
  const literal = await mod.ingest(profile, { title: "Literal Engineer", company: "Probe Co", text: LONG_AD, url: "http://93.184.216.34/jobs/1" }, fake.deps);
  check("so is a public address typed as the host", (await readRaw(literal.id)).url === "http://93.184.216.34/jobs/1");
  const seek = await mod.ingest(profile, { title: "Seek Engineer", company: "Probe Co", text: LONG_AD, url: "https://www.seek.com.au/job/12345678" }, fake.deps);
  check("and a SEEK link given with pasted text is recorded, since it is only recorded", (await readRaw(seek.id)).url === "https://www.seek.com.au/job/12345678");
  check("with nothing requested from SEEK either", fake.fetched.length === 0, fake.fetched.join(", "));
}

{
  const markup = `${AD_PARAGRAPH}\n<script>alert(1)</script> Salary &amp; benefits: **bold** and <b>tags</b> stay as typed.`;
  const result = await mod.ingest(profile, { title: "Markup Test", company: "Plain Co", text: markup });
  check("pasted text is stored as plain text and never read as markup", (await readRaw(result.id)).body === markup.trim());
}

{
  const crlf = LONG_AD.replace(/\n/g, "\r\n");
  const result = await mod.ingest(profile, { title: "Line Endings", company: "Plain Co", text: crlf });
  check("Windows line endings are stored as newlines", !(await readRaw(result.id)).body.includes("\r"));
}

const afterPastes = (await rawFiles()).length;
check("a short paste is refused", await rejects(mod.ingest(profile, { title: "x", company: "y", text: "too short" }), /too short/));
check("a paste with no title is refused", await rejects(mod.ingest(profile, { title: "  ", company: "Xero", text: LONG_AD }), /title/));
check("a paste with no company is refused", await rejects(mod.ingest(profile, { title: "Search Engineer", text: LONG_AD }), /company/));
check("a paste over 64 KB is refused", await rejects(mod.ingest(profile, { title: "Big", company: "Xero", text: "a".repeat(64 * 1024 + 1) }), /too long/));
check("a paste of exactly 64 KB is accepted", (await mod.ingest(profile, { title: "Exact", company: "Xero", text: "a".repeat(64 * 1024) })).tier === "pasted");
check("a link that is not a web address is refused", await rejects(mod.ingest(profile, { title: "Search Engineer", company: "Xero", text: LONG_AD, url: "javascript:alert(1)" }), /web address/));
check("a title and company no id can be made from are refused", await rejects(mod.ingest(profile, { title: "日本語", company: "株式会社", text: LONG_AD }), /letters or digits/));
check("nothing at all is refused",await rejects(mod.ingest(profile, {}), /link or the ad text/));
check("the refusals above wrote nothing", (await rawFiles()).length === afterPastes + 1, `${String((await rawFiles()).length)} vs ${String(afterPastes + 1)}`);

// --- the command line ------------------------------------------------------------

console.log("\nThe command line\n");

{
  // `--pasted` is the paste form's link (server/src/pipeline-run.ts passes it);
  // a link fetched without it is a special request's, under the employer
  // source. The command line's arguments are read by `inputFromArgs`, run here
  // and fed to the ingest through the fake guard, since the CLI itself fetches
  // over the network (final review C-N3, 22 October 2026: this was a match on
  // the source text).
  const withFlag = mod.inputFromArgs(["--url", "https://careers.example/jobs/9", "--title", "Data Analyst", "--company", "Canva", "--pasted"]);
  check("--pasted is read into the input", withFlag.pasted === true && withFlag.url === "https://careers.example/jobs/9" && withFlag.title === "Data Analyst" && withFlag.company === "Canva", JSON.stringify(withFlag));
  const withoutFlag = mod.inputFromArgs(["--url", "https://careers.example/jobs/9"]);
  check("and without it the link is a special request's", withoutFlag.pasted !== true, JSON.stringify(withoutFlag));
  const fake = makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/9": [200, LD_PAGE] });
  const asPasted = await mod.ingest(profile, withFlag, fake.deps);
  check("the ad it makes is stored as pasted", (await readRaw(asPasted.id)).source === "pasted");
  const asRequest = await mod.ingest(profile, mod.inputFromArgs(["--url", "https://careers.example/jobs/9", "--title", "Another Role", "--company", "Canva"]), makeDeps({ "careers.example": "93.184.216.34" }, { "https://careers.example/jobs/9": [200, LD_PAGE] }).deps);
  check("and without --pasted, as an employer's", (await readRaw(asRequest.id)).source === "employer");
}

function cli(args: string[]): { status: number | null; out: string; err: string } {
  const run = spawnSync(process.execPath, ["--import", "tsx", join("src", "ingest-url.ts"), "--profile", "t", ...args], {
    cwd: PIPELINE,
    env: { ...process.env, SEEKER_ROOT: root },
    encoding: "utf8",
  });
  return { status: run.status, out: run.stdout, err: run.stderr };
}

{
  const file = join(root, "paste.json");
  await writeFile(file, JSON.stringify({ title: "Platform Engineer", company: "Linktree", text: LONG_AD }), "utf8");
  const run = cli(["--from-file", file]);
  const lines = run.out.split(/\r?\n/).filter((l) => l.trim() !== "");
  const last = lines[lines.length - 1] ?? "";
  let id = "";
  try {
    id = (JSON.parse(last) as { id?: string }).id ?? "";
  } catch {
    id = "";
  }
  check("--from-file exits 0 and prints a final {\"id\"} line", run.status === 0 && id !== "", `exit ${String(run.status)}: ${run.out}${run.err}`.slice(0, 400));
  const written = id === "" ? null : await readRaw(id).catch(() => null);
  check("and the ad it names was written as pasted", written !== null && written.source === "pasted" && written.company === "Linktree");
}

{
  const count = (await rawFiles()).length;
  const file = join(root, "unknown-field.json");
  await writeFile(file, JSON.stringify({ title: "Platform Engineer", company: "Linktree", text: LONG_AD, source: "seek" }), "utf8");
  const run = cli(["--from-file", file]);
  check("--from-file refuses a field it does not know", run.status !== 0 && /source/.test(run.err), `exit ${String(run.status)}: ${run.err}`.slice(0, 300));
  const notJson = join(root, "not-json.json");
  await writeFile(notJson, "{ nope", "utf8");
  const bad = cli(["--from-file", notJson]);
  check("--from-file refuses a file that is not JSON", bad.status !== 0 && /JSON/i.test(bad.err), bad.err.slice(0, 300));
  // The parser's own message quotes a stretch of the text, and the text may hold a link.
  const tornWithSecret = join(root, "torn-with-secret.json");
  await writeFile(tornWithSecret, '{ "url": "https://user:hunter2secret@careers.example/jobs/1", "text": ', "utf8");
  const torn = cli(["--from-file", tornWithSecret]);
  check("--from-file does not quote a torn file back", torn.status !== 0 && /not valid JSON/.test(torn.err) && !torn.err.includes("hunter2secret"), torn.err.slice(0, 300));
  const missing = cli(["--from-file", join(root, "does-not-exist.json")]);
  check("--from-file refuses a file that is not there", missing.status !== 0);
  check("none of those wrote anything", (await rawFiles()).length === count);
}

{
  const run = cli(["--url", "https://www.seek.com.au/job/777"]);
  check("--url with a SEEK link exits 1 and asks for the ad text", run.status === 1 && /paste the ad text/i.test(run.err), `exit ${String(run.status)}: ${run.err}`.slice(0, 300));
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

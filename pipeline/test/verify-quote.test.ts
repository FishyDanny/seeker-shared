// A quote is used only after this install has read it on the page.
//
// The model finds sources and proposes sentences, but the provider's own fetch
// cannot honour this install's robots.txt or private-address rules, so nothing
// it proposes is trusted until `verifyQuote` has fetched the page itself and
// found the sentence in it. Each check here is a way a plausible quote could be
// wrongly accepted or a true one wrongly refused.
//
// Nothing here touches the network: `FetchDeps` is injected.

import type { FetchDeps } from "../src/extract/guarded-fetch.js";
import { normaliseForMatch, verifyQuote } from "../src/research/verify.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

type Reply = [status: number, bodyOrLocation: string];

interface Fake {
  deps: FetchDeps;
  fetched: string[];
}

/** A URL not listed answers 404, which is what lets robots.txt permit. */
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

const publicHosts = { "ok.example": "93.184.216.34", "other.example": "93.184.216.35" };
const QUOTE = "you cannot govern AI without first governing your data";

/** A fake serving `html` at https://ok.example/p, and nothing else. */
function page(html: string): Fake {
  return makeDeps(publicHosts, { "https://ok.example/p": [200, html] });
}

console.log("\nWhat is normalised before two strings are compared\n");
{
  check("entities are decoded", normaliseForMatch("data&#8217;s &amp; more") === "data's & more", normaliseForMatch("data&#8217;s &amp; more"));
  check("whitespace of every kind collapses to one space", normaliseForMatch("a \n\t b  c") === "a b c");
  check("curly quotes become straight ones", normaliseForMatch("“It’s ours”") === '"it\'s ours"', normaliseForMatch("“It’s ours”"));
  check("en and em dashes become a hyphen", normaliseForMatch("a–b—c") === "a-b-c");
  check("case is dropped", normaliseForMatch("AI Governance") === "ai governance");
  check("zero-width characters are dropped", normaliseForMatch("govern​ing") === "governing");
  check("an ellipsis character and three dots are the same", normaliseForMatch("wait…") === normaliseForMatch("wait..."));
  check("nothing is invented: an unrelated word stays unrelated", normaliseForMatch("govern") !== normaliseForMatch("governance"));
}

console.log("\nA quote that is on the page is verified, and one that is not is not\n");
{
  const entity = await verifyQuote("https://ok.example/p", QUOTE, page("<p>You cannot govern AI without first governing your data&#8217;s</p>").deps);
  check("an entity-encoded page matches its quote", entity.verified, JSON.stringify(entity));
  check("and the page it was read on is named", entity.verified && entity.finalUrl === "https://ok.example/p");

  const paraphrase = await verifyQuote(
    "https://ok.example/p",
    "governing data comes before governing AI, the CEO said",
    page("<p>You cannot govern AI without first governing your data</p>").deps,
  );
  check("a paraphrase does not", !paraphrase.verified, JSON.stringify(paraphrase));

  const scriptOnly = await verifyQuote("https://ok.example/p", QUOTE, page("<script>render()</script>").deps);
  check("a page with only script content does not", !scriptOnly.verified);

  const inScript = await verifyQuote(
    "https://ok.example/p",
    QUOTE,
    page(`<script>var s = "${QUOTE}";</script><p>Nothing else here.</p>`).deps,
  );
  check("a quote that appears only inside a script does not", !inScript.verified);

  const inStyle = await verifyQuote("https://ok.example/p", QUOTE, page(`<style>/* ${QUOTE} */</style><p>x</p>`).deps);
  check("nor one inside a stylesheet", !inStyle.verified);

  const split = await verifyQuote(
    "https://ok.example/p",
    QUOTE,
    page("<p>You cannot  govern AI\n   without <b>first</b>\n governing your data.</p>").deps,
  );
  check("markup and line breaks inside the sentence do not hide it", split.verified, JSON.stringify(split));

  const curly = await verifyQuote(
    "https://ok.example/p",
    "the platform is built for teams that don't want to choose between speed and control",
    page("<p>The platform is built for teams that don’t want to choose between speed and control.</p>").deps,
  );
  check("a straight apostrophe in the quote matches a curly one on the page", curly.verified, JSON.stringify(curly));

  const dashed = await verifyQuote(
    "https://ok.example/p",
    "a records-management platform for regulated industries - built in Sydney",
    page("<p>A records-management platform for regulated industries — built in Sydney</p>").deps,
  );
  check("a hyphen in the quote matches an em dash on the page", dashed.verified, JSON.stringify(dashed));

  const casing = await verifyQuote("https://ok.example/p", QUOTE.toUpperCase(), page(`<p>${QUOTE}</p>`).deps);
  check("case does not matter", casing.verified);

  const wrongPage = await verifyQuote("https://ok.example/other", QUOTE, page(`<p>${QUOTE}</p>`).deps);
  check("a quote is checked against the page it was cited to, not another", !wrongPage.verified, JSON.stringify(wrongPage));
}

console.log("\nA quote too short to prove anything is refused before any request\n");
{
  const fake = page(`<p>${QUOTE}</p>`);
  const short = await verifyQuote("https://ok.example/p", "governing your data", fake.deps);
  check("a quote under forty characters is refused", !short.verified && /too short/.test(short.why), JSON.stringify(short));
  check("and nothing was fetched for it", fake.fetched.length === 0, fake.fetched.join(","));

  const padded = await verifyQuote("https://ok.example/p", `   ${"a".repeat(30)}   `, fake.deps);
  check("padding does not lengthen a quote", !padded.verified);

  const forty = "x".repeat(40);
  const exact = await verifyQuote("https://ok.example/p", forty, makeDeps(publicHosts, { "https://ok.example/p": [200, `<p>${forty}</p>`] }).deps);
  check("forty characters is long enough", exact.verified, JSON.stringify(exact));
}

console.log("\nThe page is only read where robots.txt and the address rules allow it\n");
{
  const blocked = makeDeps(publicHosts, {
    "https://ok.example/robots.txt": [200, "User-agent: *\nDisallow: /p"],
    "https://ok.example/p": [200, `<p>${QUOTE}</p>`],
  });
  const refused = await verifyQuote("https://ok.example/p", QUOTE, blocked.deps);
  check("a page robots.txt disallows is not verified", !refused.verified && /robots\.txt/.test(refused.why), JSON.stringify(refused));
  check("and was never requested", !blocked.fetched.includes("https://ok.example/p"), blocked.fetched.join(","));

  const unreadableRobots = makeDeps(publicHosts, {
    "https://ok.example/robots.txt": [500, "boom"],
    "https://ok.example/p": [200, `<p>${QUOTE}</p>`],
  });
  check("a robots.txt that cannot be read stops it", !(await verifyQuote("https://ok.example/p", QUOTE, unreadableRobots.deps)).verified);

  const lan = makeDeps({ "intranet.example": "192.168.1.9" }, { "https://intranet.example/p": [200, `<p>${QUOTE}</p>`] });
  const privateHost = await verifyQuote("https://intranet.example/p", QUOTE, lan.deps);
  check("a private address is not verified", !privateHost.verified);
  check("and was not requested at all", lan.fetched.length === 0, lan.fetched.join(","));

  const moved = makeDeps(publicHosts, { "https://ok.example/old": [301, "https://other.example/new"], "https://other.example/new": [200, `<p>${QUOTE}</p>`] });
  const followed = await verifyQuote("https://ok.example/old", QUOTE, moved.deps);
  check("a redirect is followed and the page it ended on is named", followed.verified && followed.finalUrl === "https://other.example/new", JSON.stringify(followed));

  const redirectedOut = makeDeps(publicHosts, {
    "https://ok.example/old": [301, "https://other.example/new"],
    "https://other.example/robots.txt": [200, "User-agent: *\nDisallow: /new"],
    "https://other.example/new": [200, `<p>${QUOTE}</p>`],
  });
  const redirectRefused = await verifyQuote("https://ok.example/old", QUOTE, redirectedOut.deps);
  check("a redirect onto a page its own robots.txt disallows is not verified", !redirectRefused.verified && /robots\.txt/.test(redirectRefused.why), JSON.stringify(redirectRefused));

  const missing = makeDeps(publicHosts);
  const notFound = await verifyQuote("https://ok.example/p", QUOTE, missing.deps);
  check("a page that is not there is not verified", !notFound.verified && /HTTP 404/.test(notFound.why), JSON.stringify(notFound));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

// Ingest one job ad that no scraper reaches: from a link, or from text pasted in.
//
//   npm run ingest-url -- --profile danny --url https://employer.example/jobs/123
//   npm run ingest-url -- --profile danny --from-file ad.json
//
// where ad.json is `{ "title": "...", "company": "...", "text": "...", "url": "..." }`
// (`url` optional). Both end with a final stdout line `{"id": "..."}`.
//
// ## Why this exists alongside ingest-email
//
// `ingest-email.ts` canonicalises SEEK and Jora links, because those are the two
// shapes that arrive in the operator's mail. Anything else returns null and is
// reported. But an ad reaches a person by many routes -- a friend's referral, a
// company page, a link in a chat -- and the alternative to this command is
// writing a raw ad by hand, which is the one thing that lets two writers disagree
// about an id and file one vacancy twice.
//
// ## A link is fetched through the guard, and SEEK's is not fetched at all
//
// The address in a pasted link is text this install did not write, so it goes
// through the same two functions every other page nobody chose does:
// `robotsAllow` (robots.txt first, and a refusal to read it is a refusal to
// fetch) and `guardedFetch` (every hop resolved and checked, a private address
// or a redirect into one refused). A page the guard will not read is answered
// with a request to paste the ad text instead, which is always open to the
// person: it is their own act. When the link redirects, robots.txt is read again
// for the host it landed on (as `research/verify.ts` does), and a page that host
// disallows is discarded unread.
//
// A SEEK link is refused before any request, robots.txt included. SEEK's
// robots.txt disallows its job pages and its terms prohibit automated reading;
// the first is a file that can change and the second cannot, so the refusal
// does not wait on the file.
//
// ## It reads structured text, in the documented order
//
// Same tiers as every other source, for the reason CLAUDE.md gives: a body that
// varies between runs is a resume whose evidence varies.
//
//   1. `schema.org/JobPosting` in a JSON-LD block, the contract publishers keep
//      with search engines.
//   2. Failing that, the page's readable text, through the shared `htmlToText`.
//
// It says which tier answered. Silence there is the failure that matters -- an
// empty body reads as an employer who is not hiring.
//
// ## Pasted text is the person's own act, and is stored as they typed it
//
// A paste needs a title and a company (it cannot be guessed from prose), is at
// most 64 KB, and keeps the 200-character floor a fetched page has: a few lines
// of a summary is how "the ad did not come through" presents, and it would
// otherwise be scored as a role with almost no requirements. It is written under
// `source: "pasted"`, which is the honest label, with `url` the link they gave or
// `pasted:<hash8>` of the text when they gave none (the hand-over list draws no
// link for that, and one paste twice is one id).
//
// A link the person pastes (the paste form's link mode, `--pasted`) is his role
// in the same way, so it is written under `source: "pasted"` too, with the link
// in `url` (final review D1 = C6, 22 October 2026). Until then it was written
// as `employer`, and every rule that leaves a pasted role alone missed it: the
// autopilot could send it through a SEEK listing in its duplicate group, and
// liveness and the closed-ad recheck opened its address on the host, which a
// name re-pointed at a private address since the paste would have loaded. A
// link read without `--pasted` (a special request, from the command line) keeps
// the `employer` source.
//
// A link given with the text is recorded, not fetched, but it is held to the
// guard's refusals all the same: later steps load a stored address in a
// browser, so an address with a user name in it, one that is the machine itself,
// or one that is or resolves to a private address is not taken (and a host name
// ending in a dot is not, since it is the same host spelled to miss a test on
// the name). `liveness.ts` and `recheck-closed.ts` also leave a pasted ad alone,
// because a name can resolve somewhere else tomorrow.
//
// The text is written as plain text. It is not passed through `htmlToText` and
// nothing downstream may read it as markup; the only changes are line endings
// and control characters, which are not content.
//
// ## What it will not do
//
// It writes `sync/<slug>/raw/<id>.json` and nothing else. It does not score, does
// not pre-filter, and does not decide the ad is worth applying for. The id comes
// from the shared `buildAdId`, so this ad dedupes against every other source
// exactly as a scraped one does.
//
// ## It runs nothing on import
//
// `main()` runs only when this file is the entry point. Until this change,
// importing it ran a whole ingest (and exited), which is the shape CLAUDE.md's
// note on step scripts that run on import warns about, and it would have made
// `ingest` impossible to call from the server or a test.

import { existsSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";
import { mkdir, readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic-write.js";
import { guardedFetch, isPrivateAddress, robotsAllow, type FetchDeps } from "./extract/guarded-fetch.js";
import { htmlToText } from "./extract/html-text.js";
import { buildAdId, canonicaliseLinkUrl, hash8 } from "./extract/identity.js";
import { postingsFromHtml } from "./extract/jobposting.js";
import { loadProfile, resolveSlug, type Profile } from "./profile.js";
import type { RawAd } from "./types.js";

/** What a person can hand over. Text wins over a link when both are given. */
export interface IngestInput {
  /** A link. With `text` it is only recorded, never fetched. */
  url?: string;
  /**
   * The link is one the person pasted (the paste form), so the ad is written
   * as `pasted` rather than `employer`. Text is always pasted.
   */
  pasted?: boolean;
  /** Required with `text`; with a link only an override for a page that does not name the role. */
  title?: string;
  /** Required with `text`; with a link only an override for a page that does not name the employer. */
  company?: string;
  /** The ad as pasted. */
  text?: string;
}

export interface IngestResult {
  id: string;
  /** `json-ld`, `dom`, or `pasted`. */
  tier: string;
  /** Whether a raw ad with this id was already on disk (it is replaced). */
  existed: boolean;
}

/** The shortest body taken as an ad, fetched or pasted. */
const MIN_BODY = 200;

/** The most a paste may be, in bytes. */
const MAX_TEXT_BYTES = 64 * 1024;

/** The longest a title or company may be. Both become part of a file name's slug. */
const MAX_NAME = 200;

/** Ids become file names, and the server refuses one that does not start with a letter or digit. */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,199}$/;

/** SEEK, wherever it is hosted. Its job pages are never fetched from here. */
const SEEK_HOST = /(^|\.)seek\.(com\.au|com|co\.nz)$/;

const PASTE_INSTEAD = "You can paste the ad text instead.";

/**
 * Whether a host name is SEEK's. A trailing dot is the same host (a fully
 * qualified name), and `new URL` keeps it, so it is stripped first or
 * `www.seek.com.au.` would slip past the test.
 */
function isSeekHost(hostname: string): boolean {
  return SEEK_HOST.test(hostname.toLowerCase().replace(/\.+$/, ""));
}

/** Name resolution for a pasted link: the system resolver, every answer. */
const DEFAULT_LOOKUP: FetchDeps["lookup"] = (host) => dnsLookup(host, { all: true });

function arg(name: string, argv: string[]): string {
  const index = argv.indexOf(`--${name}`);
  if (index !== -1 && index + 1 < argv.length) return argv[index + 1];
  const inline = argv.find((a) => a.startsWith(`--${name}=`));
  return inline === undefined ? "" : inline.slice(name.length + 3);
}

/** The `<title>` text, used only when nothing better names the role. */
function titleTag(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match === null ? "" : htmlToText(match[1]).trim();
}

/**
 * A link as it may appear in a message: no user name, password or query string.
 *
 * Refusals are printed, and the CLI's output is kept in a run record, so a
 * message that quoted the address it refused would copy a password in a pasted
 * link (`https://user:secret@host/`) into a log. An address keeps its secrets
 * in the user information and in the query, so only the scheme, host and path
 * are shown; an address that is not a web address is not shown at all.
 */
function shown(link: string): string {
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return "that text";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return `a ${parsed.protocol} address`;
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.slice(0, 120);
}

/** The parsed address, or null when it is not a web address. */
function webAddress(link: string): URL | null {
  try {
    const parsed = new URL(link);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * A paste as it will be stored: newlines, no control characters, trimmed.
 *
 * Those are formatting of the transport and not content. Everything else is
 * left exactly as typed, markup characters included.
 */
function tidyPaste(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
}

interface BuiltAd {
  ad: RawAd;
  tier: string;
}

/**
 * Refuse a link that is not safe to store beside a pasted ad.
 *
 * A link given with pasted text is never fetched here, only recorded. But the
 * record is read later by steps that do load an ad's address in a browser
 * (`liveness.ts`, `recheck-closed.ts`), and the account that pasted it is not
 * necessarily the one that runs the install, so "only recorded" is not a
 * reason to take an address the guard would refuse. The same refusals apply:
 * credentials in the address, a name that is the machine itself or a
 * private-network shorthand, a private or loopback address typed as the host,
 * and a name that resolves to one (or to nothing). A trailing dot is refused
 * too: it is the same host spelled so that a test on the name misses it.
 *
 * What this cannot do is make the address stay public: a name can resolve
 * differently tomorrow. That is why those two steps also leave a pasted ad
 * alone.
 */
async function refuseUnsafeLink(link: string, parsed: URL, resolve: FetchDeps["lookup"]): Promise<void> {
  const refuse = (why: string): never => {
    throw new Error(`the link ${shown(link)} was not taken: ${why}. Leave the link out to keep the ad, or give a public one.`);
  };
  if (parsed.username !== "" || parsed.password !== "") refuse("it carries a user name or password");

  const host = parsed.hostname.startsWith("[") ? parsed.hostname.slice(1, -1) : parsed.hostname;
  if (host.endsWith(".")) refuse("its host name ends in a dot");

  // An address typed as the host is never looked up, so it is checked as it stands.
  if (isIP(host) !== 0) {
    if (isPrivateAddress(host)) refuse(`${host} is a private address`);
    return;
  }

  const name = host.toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) {
    refuse(`${name} is a private name`);
  }
  // One label with no dot is a name only a private network's resolver answers for.
  if (!name.includes(".")) refuse(`${name} is not a public host name`);

  let answers: Array<{ address: string }>;
  try {
    answers = await resolve(name);
  } catch {
    return refuse(`${name} does not resolve`);
  }
  if (answers.length === 0) refuse(`${name} does not resolve`);
  if (answers.some((a) => isPrivateAddress(a.address))) refuse(`${name} resolves to a private address`);
}

/** The raw ad for text a person pasted. Throws a sentence for each way it can be unusable. */
async function adFromPaste(input: IngestInput, text: string, deps: FetchDeps | undefined): Promise<BuiltAd> {
  const title = (input.title ?? "").trim();
  const company = (input.company ?? "").trim();
  if (title === "") throw new Error("a pasted ad needs a job title");
  if (company === "") throw new Error("a pasted ad needs a company");
  if (title.length > MAX_NAME || company.length > MAX_NAME) {
    throw new Error(`the title and company may each be at most ${String(MAX_NAME)} characters`);
  }

  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_TEXT_BYTES) {
    throw new Error(`the pasted text is too long (${String(bytes)} bytes; at most ${String(MAX_TEXT_BYTES)} are taken)`);
  }
  const body = tidyPaste(text);
  if (body.length < MIN_BODY) {
    throw new Error(
      `the pasted text is ${String(body.length)} characters, which is too short to be an ad ` +
        `(at least ${String(MIN_BODY)} are needed). Nothing was written.`,
    );
  }

  const link = (input.url ?? "").trim();
  if (link !== "") {
    const parsed = webAddress(link);
    if (parsed === null) throw new Error(`${shown(link)} is not a web address (http or https)`);
    await refuseUnsafeLink(link, parsed, deps?.lookup ?? DEFAULT_LOOKUP);
  }
  const url = link === "" ? `pasted:${hash8(body)}` : canonicaliseLinkUrl(link);

  const ad: RawAd = {
    id: buildAdId(company, title, url, canonicaliseLinkUrl),
    source: "pasted",
    job_title: title,
    company,
    url,
    body,
    body_hash: hash8(body),
    scraped_at: new Date().toISOString(),
  };
  return { ad, tier: "pasted" };
}

/** The raw ad for a link, read through the guard. Throws a sentence for each way it can be unusable. */
async function adFromLink(input: IngestInput, deps: FetchDeps | undefined): Promise<BuiltAd> {
  const link = (input.url ?? "").trim();
  const parsed = webAddress(link);
  if (parsed === null) throw new Error(`${shown(link)} is not a web address (http or https)`);

  // Refused before anything is requested, robots.txt included, and without
  // quoting the address: the guard would refuse it too, one request later.
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`a link with a user name or password in it is not fetched. ${PASTE_INSTEAD}`);
  }

  if (isSeekHost(parsed.hostname)) {
    throw new Error(
      "a SEEK link is not fetched: SEEK's robots.txt disallows its job pages and its terms prohibit " +
        `automated reading. Nothing was requested. ${PASTE_INSTEAD}`,
    );
  }

  const allowed = await robotsAllow(link, deps);
  if (!allowed.ok) throw new Error(`${shown(link)} was not read: ${allowed.why}. ${PASTE_INSTEAD}`);
  const page = await guardedFetch(link, deps);
  if (!page.ok) throw new Error(`could not fetch ${shown(link)}: ${page.why}. ${PASTE_INSTEAD}`);

  // A redirect lands on a host whose robots.txt the check above never read, so
  // it is read for where the page actually came from, as research/verify.ts does
  // for a quoted page. The page is already fetched at this point (the guard
  // follows redirects itself), so what a refusal does is discard it: nothing
  // from it is read or written. SEEK is refused here too, before its robots.txt
  // is asked, for the reason it is refused above.
  if (page.finalUrl !== link) {
    const landedOn = webAddress(page.finalUrl);
    if (landedOn !== null && isSeekHost(landedOn.hostname)) {
      throw new Error(
        `${shown(link)} redirected to SEEK (${shown(page.finalUrl)}), whose job pages are not read from here. ` +
          `The page was discarded. ${PASTE_INSTEAD}`,
      );
    }
    const landed = await robotsAllow(page.finalUrl, deps);
    if (!landed.ok) {
      throw new Error(
        `${shown(link)} redirected to ${shown(page.finalUrl)}, which was not read: ${landed.why}. The page was discarded. ${PASTE_INSTEAD}`,
      );
    }
  }
  const html = page.text;

  let tier = "";
  let title = "";
  let company = "";
  let location = "";
  let salary = "";
  let body = "";

  const postings = postingsFromHtml(html, link);
  if (postings.length > 0) {
    const posting = postings[0];
    tier = "json-ld";
    title = posting.title ?? "";
    company = posting.company ?? "";
    location = posting.location ?? "";
    salary = posting.salary_range ?? "";
    body = posting.body ?? "";
  }

  if (body.trim() === "") {
    tier = tier === "" ? "dom" : `${tier} (empty, fell back to dom)`;
    body = htmlToText(html);
  }

  // Overridable, because a page that names neither cannot be guessed at and the
  // operator is standing right here. Never inferred from the URL.
  const companyOverride = (input.company ?? "").trim();
  const titleOverride = (input.title ?? "").trim();
  if (companyOverride !== "") company = companyOverride;
  if (titleOverride !== "") title = titleOverride;
  if (title === "") title = titleTag(html);

  if (title.trim() === "" || company.trim() === "") {
    throw new Error(
      `read the page (${tier}) but could not determine ${title.trim() === "" ? "a job title" : "a company"}. ` +
        "Pass the title and/or company explicitly.",
    );
  }

  if (body.trim().length < MIN_BODY) {
    // A short body is how "the page loaded but the ad did not" presents, and it
    // would otherwise be scored as a role with almost no requirements.
    throw new Error(
      `the body came back as ${String(body.trim().length)} characters, which is too short to be an ad. ` +
        `Nothing was written. ${PASTE_INSTEAD}`,
    );
  }

  const ad: RawAd = {
    id: buildAdId(company, title, link, canonicaliseLinkUrl),
    // His own link is his role, as pasted text is: nothing sends it, opens it
    // or checks it unattended. A special request's link is an employer's page.
    source: input.pasted === true ? "pasted" : "employer",
    job_title: title.trim(),
    company: company.trim(),
    location: location.trim() === "" ? undefined : location.trim(),
    salary_range: salary.trim() === "" ? undefined : salary.trim(),
    url: canonicaliseLinkUrl(link),
    body: body.trim(),
    body_hash: hash8(body.trim()),
    scraped_at: new Date().toISOString(),
  };
  return { ad, tier };
}

/** Build the ad, write it, and hand back what was written. The CLI prints from the ad. */
async function ingestAd(profile: Profile, input: IngestInput, deps: FetchDeps | undefined): Promise<BuiltAd & { existed: boolean }> {
  const hasText = (input.text ?? "").trim() !== "";
  const hasLink = (input.url ?? "").trim() !== "";
  if (!hasText && !hasLink) throw new Error("give a link or the ad text");

  const built = hasText ? await adFromPaste(input, input.text ?? "", deps) : await adFromLink(input, deps);

  // An id the server cannot open would be an ad on disk and a broken role page.
  // It happens when a company or title has no letter or digit a slug can keep.
  if (!ID_PATTERN.test(built.ad.id)) {
    throw new Error("the company and title each need some letters or digits (a-z, 0-9) to make an id from");
  }

  const path = join(profile.rawDir, `${built.ad.id}.json`);
  const existed = existsSync(path);
  await mkdir(profile.rawDir, { recursive: true });
  // Atomically (final review D, M6): the server ends this process after 90
  // seconds, and an ad cut short in the middle of a write would be queued by
  // the pre-filter as "raw ad unreadable" while the page reported the paste
  // as not taken.
  await writeFileAtomic(path, `${JSON.stringify(built.ad, null, 2)}\n`);
  return { ...built, existed };
}

/**
 * Ingest one ad into `profile`'s raw ads, from pasted text or from a link.
 *
 * Text wins when both are given and nothing is fetched then; the link is only
 * recorded. A link goes through robots.txt and the guarded fetch. Throws, with a
 * sentence meant to be shown to the person, when the ad cannot be taken; nothing
 * is written in that case. `deps` is the network, replaceable for a test.
 */
export async function ingest(profile: Profile, input: IngestInput, deps?: FetchDeps): Promise<IngestResult> {
  const { ad, tier, existed } = await ingestAd(profile, input, deps);
  return { id: ad.id, tier, existed };
}

// --- the command line -----------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text fields a paste file may hold. */
type PasteField = "title" | "company" | "text" | "url";

const FILE_FIELDS: readonly PasteField[] = ["title", "company", "text", "url"];

/**
 * `{ title, company, text, url? }` from a file, with nothing else accepted.
 *
 * An unknown field is refused rather than ignored: a `source` in this file would
 * otherwise read as an instruction to a step that never looks at it.
 */
async function readPasteFile(path: string): Promise<IngestInput> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    throw new Error(`could not read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Not the parser's message: it quotes a stretch of the text, and the text may hold a link.
    throw new Error(`${path} is not valid JSON`);
  }
  if (!isRecord(parsed)) throw new Error(`${path} must hold one JSON object with title, company, text and optionally url`);
  for (const key of Object.keys(parsed)) {
    if (!(FILE_FIELDS as readonly string[]).includes(key)) throw new Error(`${path} has a field this does not take: "${key}"`);
  }
  const input: IngestInput = {};
  for (const key of FILE_FIELDS) {
    const value = parsed[key];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new Error(`"${key}" in ${path} must be a string`);
    input[key] = value;
  }
  if (input.text === undefined) throw new Error(`${path} needs a "text" field; to read a link, use --url`);
  return input;
}

/**
 * The input a `--url` command line names. `--pasted` marks the link as one a
 * person pasted (the paste form, via server/src/pipeline-run.ts), so the ad is
 * written as `pasted`; without it the link is a special request's and is
 * written as `employer`. Exported so a test runs it rather than reading this
 * file's source.
 */
export function inputFromArgs(argv: string[]): IngestInput {
  return { url: arg("url", argv), title: arg("title", argv), company: arg("company", argv), pasted: argv.includes("--pasted") };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const url = arg("url", argv);
  const fromFile = arg("from-file", argv);
  if (url === "" && fromFile === "") {
    console.error(
      "usage: npm run ingest-url -- --profile <slug> --url <url> [--company X] [--title Y] [--pasted]\n" +
        "       npm run ingest-url -- --profile <slug> --from-file <file with { title, company, text, url? }>",
    );
    process.exit(2);
    return;
  }
  if (url !== "" && fromFile !== "") {
    console.error("[ingest-url] give --url or --from-file, not both");
    process.exit(2);
    return;
  }

  const profile = await loadProfile(resolveSlug());

  let result: BuiltAd & { existed: boolean };
  try {
    const input: IngestInput = fromFile !== "" ? await readPasteFile(fromFile) : inputFromArgs(argv);
    result = await ingestAd(profile, input, undefined);
  } catch (err) {
    console.error(`[ingest-url] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
    return;
  }

  const { ad, tier, existed } = result;
  console.log(`[ingest-url] read via ${tier}`);
  console.log(`[ingest-url] ${ad.company} — ${ad.job_title}${ad.location ? ` (${ad.location})` : ""}`);
  console.log(`[ingest-url] body ${String(ad.body.length)} characters`);
  console.log(`[ingest-url] ${existed ? "updated" : "wrote"} ${join(profile.rawDir, `${ad.id}.json`)}`);
  // The last line, for a caller that wants the id and nothing else.
  console.log(JSON.stringify({ id: ad.id }));
}

if (/[\\/]ingest-url\.(ts|js|cjs)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("ingest-url failed:", err);
    process.exit(1);
  });
}

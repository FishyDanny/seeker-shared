// The readable text of one email, and the SEEK templates that need no model.
//
// ## Why this exists: step 9 never read a message body
//
// Until 1 October 2026 `email-scan.ts` handed the classifier `decode(raw)` --
// the whole raw message with quoted-printable undone and tags stripped. A raw
// message starts with its headers, and a Gmail message's headers are several
// kilobytes of Received, ARC-Seal and DKIM signatures. The classifier saw the
// first 1,800 characters of that, which is headers and nothing else, and a body
// sent as base64 was never decoded at all.
//
// So every label step 9 ever produced was a guess from the subject line, and the
// "verbatim" quote beside it was invented. Measured on the live mailbox: SEEK's
// notice that an application "is unlikely to progress further" was labelled an
// acknowledgement four times out of four, each with a sentence that appears
// nowhere in the message, and the pipeline had never recorded a single
// rejection. That is the shape `docs/checks.md` names -- a check satisfied by
// nothing, because a broken upstream step produced nothing.
//
// This module holds the three things that were missing, each small enough to
// test against the live templates:
//
//   - `messageText`: the decoded text/plain part, or the HTML part with markup
//     removed, never the headers;
//   - `quoteIsVerbatim`: whether a quote a model returned is in that text;
//   - `seekTemplate`: SEEK's own fixed notices, read without a model.

/** Undo quoted-printable, then read the bytes as UTF-8. */
function decodeQuotedPrintable(text: string): string {
  const bytes = text
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_whole, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, "latin1").toString("utf8");
}

function decodeBase64(text: string): string {
  return Buffer.from(text.replace(/\s+/g, ""), "base64").toString("utf8");
}

function decodeBody(headers: string, body: string): string {
  if (/content-transfer-encoding:\s*base64/i.test(headers)) return decodeBase64(body);
  if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) return decodeQuotedPrintable(body);
  return body;
}

/**
 * The HTML entities mail actually carries, as the characters they stand for.
 *
 * Not only in HTML parts: SmartRecruiters' plain-text part reads "We&rsquo;re
 * pleased", so a model quoting the sentence as a person reads it ("We're
 * pleased") failed the verbatim check against the text as stored.
 */
function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;?/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&(?:#39|#x27|rsquo|lsquo|apos);/gi, "'")
    .replace(/&(?:quot|ldquo|rdquo);/gi, '"')
    .replace(/&(?:ndash|mdash);/gi, "-")
    // Brightside Sales Company's plain part reads "Whats next?&gt; One of our ...".
    .replace(/&gt;/gi, ">")
    .replace(/&lt;/gi, "<")
    .replace(/&#(\d{1,7});/g, (whole, digits: string) => codePoint(whole, Number(digits)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (whole, hex: string) => codePoint(whole, parseInt(hex, 16)));
}

/**
 * One numeric entity as its character, or left as written when it names no
 * character. String.fromCodePoint throws above U+10FFFF, and anybody can mail
 * "&#99999999;": unchecked, that one message stopped every scan and every
 * labelling run that read it.
 */
function codePoint(whole: string, n: number): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
}

function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  );
}

/** Collapse runs of spaces, keep paragraph breaks. */
function tidy(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Every leaf part of a MIME message, with its headers and decoded body.
 *
 * All boundaries are collected first, because the messages that matter here are
 * nested -- a multipart/mixed holding a multipart/alternative -- and splitting
 * on the outer boundary alone leaves the plain and HTML parts in one chunk.
 */
function leafParts(raw: string): Array<{ headers: string; body: string }> {
  const gap = raw.search(/\r?\n\r?\n/);
  const topHeaders = gap === -1 ? raw : raw.slice(0, gap);
  const boundaries = [...raw.matchAll(/boundary="?([^";\r\n]+)"?/gi)].map((m) => m[1]);
  if (boundaries.length === 0) {
    // A single-part message: its headers are the message's own.
    return gap === -1 ? [] : [{ headers: topHeaders, body: decodeBody(topHeaders, raw.slice(gap)) }];
  }
  const escaped = boundaries.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const out: Array<{ headers: string; body: string }> = [];
  for (const chunk of raw.split(new RegExp(`\\r?\\n--(?:${escaped})(?:--)?`))) {
    const split = chunk.search(/\r?\n\r?\n/);
    if (split === -1) continue;
    const headers = chunk.slice(0, split);
    if (!/content-type:\s*text\//i.test(headers)) continue;
    out.push({ headers, body: decodeBody(headers, chunk.slice(split)) });
  }
  return out;
}

/**
 * What a person reading the message would read, never its headers.
 *
 * The plain part when there is a usable one, because it is what the sender wrote
 * as text and has no markup to misread; the HTML part with tags removed when
 * there is not. Bracketed and bare URLs are removed: a tracking link is several
 * hundred characters of nothing, and SEEK's plain parts are mostly links.
 */
export function messageText(raw: string): string {
  const parts = leafParts(raw);
  const plain = parts.find((p) => /content-type:\s*text\/plain/i.test(p.headers));
  const html = parts.find((p) => /content-type:\s*text\/html/i.test(p.headers));
  let text = plain === undefined ? "" : plain.body;
  if (text.replace(/\s+/g, "").length < 40 && html !== undefined) text = stripHtml(html.body);
  return tidy(text.replace(/\[?https?:\/\/[^\s\]]+\]?/g, " ").replace(/%%[a-z_]+%%/gi, " "));
}

/** Lower case, straight quotes, single spaces, entities decoded: what two copies of one sentence share. */
function comparable(text: string): string {
  return decodeEntities(text)
    // Brackets go: removing a link from "Labor Day (https://…) sale" leaves
    // "Labor Day ( sale", and a model quotes the sentence without the stray.
    .replace(/[()[\]<>]/g, " ")
    .toLowerCase()
    .replace(/[‘’‛`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a quote a model returned actually appears in the message.
 *
 * Compared after folding case, curly quotes, dashes and whitespace, because a
 * line break inside a sentence is not a different sentence. Nothing looser than
 * that: a paraphrase that passes this is a paraphrase presented as a quote, which
 * is worse than no quote because it reads as confirmation. An empty quote is
 * never verbatim.
 */
export function quoteIsVerbatim(quote: string, text: string): boolean {
  const q = comparable(quote).replace(/^["']|["']$/g, "").trim();
  if (q.length < 8) return false;
  return comparable(text).includes(q);
}

/** The screening questions SEEK says an application failed, as SEEK words them. */
export interface ScreeningFeedback {
  /** "did not match the employer's preferences". */
  no_match: string[];
  /** "partially matched the employer's preferences". */
  partial_match: string[];
}

export type SeekTemplate =
  | {
      kind: "not-progressing";
      role: string;
      company: string;
      /** SEEK's numeric ad id, from the link tagged `-jobapplied`. */
      seek_id: string | null;
      /** The deciding sentence, verbatim from the message. */
      quote: string;
      feedback: ScreeningFeedback;
    }
  | {
      kind: "submitted";
      role: string;
      company: string;
      seek_id: string | null;
    };

/**
 * The SEEK numeric ad id of the role a notice is about.
 *
 * Only the link tagged `-jobapplied`: the "jobs that match your experience"
 * block below it links other ads, and matching the host alone files the notice
 * against a role nobody applied to.
 */
export function appliedSeekId(raw: string): string | null {
  // Quoted-printable may break the URL across a soft line break, so the raw is
  // unfolded before searching.
  const unfolded = raw.replace(/=\r?\n/g, "").replace(/=3D/gi, "=");
  // `expiredjob` once the ad has closed, which is most of the time a rejection
  // arrives.
  const match = unfolded.match(/seek\.com(?:\.au)?\/(?:expired)?job\/(\d+)\?tracking=TMC-[A-Za-z]+-anz-1-jobapplied/i);
  return match === null ? null : match[1];
}

/** Questions listed under one heading of SEEK's "Application feedback" block. */
function questionsAfter(block: string, heading: RegExp): string[] {
  const at = block.search(heading);
  if (at === -1) return [];
  const rest = block.slice(at).split("\n").slice(1);
  const out: string[] = [];
  for (const line of rest) {
    const t = line.trim();
    if (t === "" || /^(no|partial) match icon$/i.test(t)) continue;
    // The next heading, or the boilerplate that closes the block.
    if (/^your answers? to the following/i.test(t) || /^preference questions are only part/i.test(t)) break;
    if (/^a partially matched result/i.test(t)) break;
    if (t.endsWith("?")) out.push(t);
  }
  return out;
}

function feedbackOf(text: string): ScreeningFeedback {
  const start = text.indexOf("Application feedback");
  if (start === -1) return { no_match: [], partial_match: [] };
  const end = text.search(/What skills are employers looking for\?|Jobs that match your experience/);
  const block = text.slice(start, end > start ? end : undefined);
  return {
    no_match: questionsAfter(block, /did not match the employer's\s+preferences/i),
    partial_match: questionsAfter(block, /partially matched the employer's\s+preferences/i),
  };
}

/**
 * The subjects SEEK sends an application confirmation under.
 *
 * Two, with the same preheader: the plain one, and "Application submitted -
 * verify key information" when the form asked about a credential SEEK can
 * verify. Missing the second miscounted ten applications in a month.
 */
export const SEEK_SUBMITTED_SUBJECT = /^(?:your application was successfully submitted|application submitted\b)/i;

/**
 * SEEK's own fixed notices, read without a model.
 *
 * These are templates SEEK generates, with a fixed subject, so reading them is
 * reading a form rather than interpreting prose -- the distinction `extract/`
 * draws between an ATS JSON feed and a scrape. Only two are recognised:
 *
 *   - "Application update for <role> at <company>" whose body says the
 *     application "is unlikely to progress further": a rejection the employer
 *     recorded on SEEK, often with the screening questions that decided it;
 *   - "Your application was successfully submitted": proof an application was
 *     sent, whichever host or person sent it.
 *
 * Anything else, including an employer's own message relayed through SEEK, is
 * left to the classifier, because it is prose.
 */
export function seekTemplate(from: string, subject: string, raw: string): SeekTemplate | null {
  if (!/seek/i.test(from)) return null;
  const text = messageText(raw);
  const flat = text.replace(/\s+/g, " ");

  const update = subject.match(/^Application update for (.+) at (.+?)\s*$/i);
  if (update !== null && /unlikely to progress further/i.test(flat)) {
    const sentence =
      flat.match(/Unfortunately,[^.]*?unlikely to progress further\./i)?.[0] ??
      flat.match(/[^.]*unlikely (?:that )?your application will progress further\./i)?.[0] ??
      flat.match(/[^.]*unlikely to progress further\.?/i)?.[0] ??
      "";
    return {
      kind: "not-progressing",
      role: update[1].trim(),
      company: update[2].trim(),
      seek_id: appliedSeekId(raw),
      quote: sentence.trim(),
      feedback: feedbackOf(text),
    };
  }

  if (SEEK_SUBMITTED_SUBJECT.test(subject)) {
    // The first paragraph is SEEK's preheader and holds exactly this sentence
    // with nothing after it; the body repeats it, ending in a full stop that a
    // company name ("Pty. Ltd.") can also contain, so the preheader is read.
    const preheader = text.split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim();
    const sent = preheader.match(/your application for (.+) was successfully submitted to (.+?)\.?$/i);
    if (sent === null) return null;
    return { kind: "submitted", role: sent[1].trim(), company: sent[2].trim(), seek_id: appliedSeekId(raw) };
  }
  return null;
}

/**
 * The employer and role a message relayed through SEEK names in its envelope.
 *
 * SEEK relays an employer's own message as "<person> at <Company> via SEEK",
 * with the subject "<Company> has responded to your application for <Role>",
 * and carries no ad link at all. Matching it on company tokens failed for any
 * employer whose name is generic words -- "QBT Group" has none, so the
 * invitation to interview it sent was dropped before anything read it.
 */
export function seekRelay(from: string, subject: string): { company: string; role: string | null } | null {
  const sender = from.match(/^.+? at (.+?) via SEEK$/i);
  const responded = subject.match(/^(.+?) has responded to your application for (.+)$/i);
  const company = responded?.[1] ?? sender?.[1] ?? null;
  if (company === null) return null;
  return { company: company.trim(), role: responded?.[2]?.trim() ?? null };
}

/**
 * LinkedIn's own notification mail -- display name "LinkedIn", "LinkedIn Job
 * Alerts" -- as opposed to a person writing through it, "Jane Smith via
 * LinkedIn". The first is written by LinkedIn about anything at all; only the
 * second is somebody saying something.
 */
export function linkedInNotice(from: string): boolean {
  const name = from.trim();
  return /^linkedin\b/i.test(name) && !/\bvia\s+linkedin\b/i.test(name);
}

/**
 * The employer in LinkedIn's Easy Apply confirmation, from its subject:
 * "Danny, your application was sent to Fastlane" -> "Fastlane". Null for any
 * other subject.
 */
export function linkedInSentTo(subject: string): string | null {
  const match = /\byour application was sent to\s+(.+?)\s*$/i.exec(subject.trim());
  const company = match?.[1]?.trim() ?? "";
  return company === "" ? null : company;
}

/**
 * The role and employer in LinkedIn's "Your application to <Role> at <Company>",
 * or null for any other subject. The last " at " divides them: a role names
 * "at" more often than an employer does ("Frontend Software Engineer, TikTok
 * LIVE - Australia at TikTok").
 */
export function linkedInApplicationTo(subject: string): { role: string; company: string } | null {
  const match = /^your application to (.+) at (.+?)\s*$/i.exec(subject.trim());
  const role = match?.[1]?.trim() ?? "";
  const company = match?.[2]?.trim() ?? "";
  return role === "" || company === "" ? null : { role, company };
}

/** LinkedIn's template name for the notice that an employer declined an application. */
const LINKEDIN_REJECTED_TEMPLATE = /email_jobs_application_rejected/;

/**
 * LinkedIn's notice that an employer declined an application, read as a
 * template, or null for any other message.
 *
 * "Your application to Full Stack Engineer at Ridgeway Talent" has a plain part
 * reading only "Your update from Ridgeway Talent" -- the sentence that decides it,
 * "Unfortunately, we will not be moving forward with your application", is in
 * the HTML part alone. With nothing to read, the model called eight of them
 * unrelated, and a rule then filed them as Updates (18 to 20 October 2026). The
 * template name is in every link of both parts, so it is what is read: a fact
 * LinkedIn states about its own message, the way SEEK's rejection notice is read
 * by its wording. The quote is the HTML part's sentence, verbatim, or "" when
 * LinkedIn changes its wording -- the template name still decides.
 */
export function linkedInRejection(address: string, raw: string): { quote: string } | null {
  if (address.trim().toLowerCase() !== "jobs-noreply@linkedin.com") return null;
  const parts = leafParts(raw);
  if (!parts.some((p) => LINKEDIN_REJECTED_TEMPLATE.test(p.body))) return null;
  const html = parts.find((p) => /content-type:\s*text\/html/i.test(p.headers));
  const text = html === undefined ? "" : tidy(stripHtml(html.body)).replace(/\s+/g, " ");
  const sentence = text.match(/Unfortunately,[^.]*?not (?:be )?(?:moving|move) forward[^.]*\./i)?.[0] ?? "";
  return { quote: sentence.trim() };
}

/**
 * The text without LinkedIn's footer lines: its company name and postal
 * address ("1000 West Maude Avenue"), which a person writing through LinkedIn
 * did not write and whose "West" is a whole word.
 */
export function withoutLinkedInFooter(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/linkedin corporation|west maude avenue|linkedin ireland unlimited/i.test(line))
    .join("\n");
}

/** Whether `word` appears in `text` with no letter or digit either side of it. */
export function containsWord(text: string, word: string): boolean {
  let from = 0;
  for (;;) {
    const at = text.indexOf(word, from);
    if (at === -1) return false;
    const before = at === 0 ? "" : (text[at - 1] ?? "");
    const after = text[at + word.length] ?? "";
    if (!/[a-z0-9]/i.test(before) && !/[a-z0-9]/i.test(after)) return true;
    from = at + 1;
  }
}

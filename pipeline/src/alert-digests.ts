// Reading job mentions out of the alert digests an aggregator mails.
//
// Glassdoor blocks scripted access outright (403 on the very `/partner/` path
// its own alerts link, and `Disallow: /partner/` in robots.txt), and LinkedIn's
// terms prohibit it whatever robots says. docs/vision-free-scraping.md already
// recorded both as considered and left out. None of that applies to mail they
// addressed to the operator: reading an email sent to you is not scraping
// anybody's site, and nothing here fetches an aggregator page.
//
// What a digest carries is a MENTION — a company, a title, a location, and no
// ad body. That is the whole design constraint. A mention is not scorable and
// must never be treated as an ad: the snippet is around 150 characters of
// marketing, and an evaluation written from one would be a judgement about a
// paragraph rather than about the role. The mention's job is to name an employer
// worth reaching directly, which employers.ts then does through their own board.
//
// Every parser below was written against a real message in the operator's
// mailbox, and the field positions are the ones those messages actually used —
// the same rule extract/ats.ts holds itself to, for the same reason. A parser
// written against an imagined layout returns nothing, and nothing is
// indistinguishable from a quiet week of job alerts.
//
// Verified against, on 18 August 2026:
//   indeed     "Software Engineer at VISITUS RECEPTION PTY. LTD. and 29 more"  30 roles
//   glassdoor  "Data & AI Engineer at The Sarah Group and 6 more jobs"         13 roles
//   linkedin   "New jobs similar to Junior Software Developer ..."              6 roles
//   getro      "New jobs for you in Blackbird's job board"           1 role, 2 samples
//   jobs2web   "New jobs posted from careers.cityofsydney.nsw.gov.au"           5 roles
//
// An entry a parser sees but cannot split is COUNTED, never guessed at. That
// number is reported on every run beside the number parsed, for the reason
// placement.ts prints its attribution rate: a parser that silently stopped
// matching looks exactly like an employer who stopped advertising.

/**
 * Where a mention was stated.
 *
 * `adzuna` is not a digest and is not parsed here — it comes from adzuna.ts,
 * through a documented API the operator holds a key for. It shares this type
 * because it produces exactly the same thing a digest does: a company, a title,
 * a location and no body. Adzuna's `description` is capped at 500 characters and
 * ellipsised, measured across every result of an 880-role query, so it is a
 * search snippet in the same way a digest's blurb is.
 */
export type AlertSource =
  | "indeed"
  | "linkedin"
  | "glassdoor"
  | "getro"
  | "jobs2web"
  | "adzuna";

export const ALERT_SOURCES: AlertSource[] = [
  "indeed",
  "linkedin",
  "glassdoor",
  "getro",
  "jobs2web",
  "adzuna",
];

/**
 * One role named in a digest.
 *
 * Deliberately not a `RawAd`, and for a stronger reason than `ExtractedPosting`
 * is not one: this has no body at all. Giving it the shape of an ad would invite
 * exactly the mistake this module exists to prevent.
 */
export interface AlertMention {
  source: AlertSource;
  company: string;
  title: string;
  location?: string;
  /**
   * A link on the EMPLOYER'S OWN host, where the digest gave one.
   *
   * Only the jobs2web alerts do — they are sent by an employer's own careers
   * site rather than by an aggregator. It matters out of proportion to how
   * common it is: a host the employer published is evidence, so discovery run
   * against it is a verified chain. Every other digest links only to itself,
   * which is why those mentions have to start from a constructed domain and stay
   * marked as guesses however convincingly a board answers.
   */
  employerUrl?: string;
  /** Himalaya message id, so a wrong reading is traceable to the mail. */
  message: string;
}

export interface DigestParse {
  mentions: AlertMention[];
  /**
   * Entries the parser recognised as roles but could not split into a company
   * and a title. Counted rather than guessed at, and reported.
   */
  unparsed: number;
}

// ------------------------------------------------------------------ MIME

/**
 * Undo quoted-printable soft line breaks and `=XX` escapes, then read the bytes
 * as UTF-8, as mail-text.ts does.
 *
 * Each `=XX` is one byte, not one character. Read as characters, Glassdoor's
 * star (`=E2=98=85`) came out as three Latin-1 letters and an en dash in a job
 * title as "â€“": found on 20 October 2026, when the star was first looked for.
 */
function decodeQuotedPrintable(text: string): string {
  const bytes = text
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_whole, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
  return Buffer.from(bytes, "latin1").toString("utf8");
}

function decodeBase64(text: string): string {
  return Buffer.from(text.replace(/\s+/g, ""), "base64").toString("utf8");
}

/**
 * Pull one text part out of a MIME message and decode it.
 *
 * Every boundary in the message is collected rather than only the first, because
 * these are nested: a `multipart/mixed` carrying a `multipart/alternative`
 * declares two, and splitting on the outer one leaves the plain and HTML parts
 * glued together in a single chunk. That failure is quiet — the plain-text
 * parser would then be handed a blob with all the markup still in it and would
 * simply find nothing.
 */
export function mimePart(raw: string, subtype: "plain" | "html"): string {
  const boundaries = [...raw.matchAll(/boundary="?([^";\r\n]+)"?/gi)].map((m) => m[1]);
  const chunks =
    boundaries.length === 0
      ? [raw]
      : raw.split(
          new RegExp(
            `--(?:${boundaries.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
          ),
        );

  for (const chunk of chunks) {
    const gap = chunk.search(/\r?\n\r?\n/);
    if (gap === -1) continue;
    const headers = chunk.slice(0, gap);
    if (!new RegExp(`content-type:\\s*text/${subtype}`, "i").test(headers)) continue;

    const body = chunk.slice(gap);
    if (/content-transfer-encoding:\s*base64/i.test(headers)) return decodeBase64(body);
    if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
      return decodeQuotedPrintable(body);
    }
    return body;
  }
  return "";
}

/** Collapse HTML entities and whitespace in a fragment of link text. */
function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;?/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&(?:#39|rsquo|apos|lsquo);/gi, "'")
    .replace(/&(?:quot|ldquo|rdquo);/gi, '"')
    .replace(/&(?:ndash|mdash);/gi, "-")
    .replace(/&#(\d+);/g, (_whole, digits: string) => String.fromCharCode(Number(digits)))
    .replace(/\s+/g, " ")
    .trim();
}

/** Non-empty trimmed lines, with rule-off separators dropped. */
function contentLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^[-=_*─-╿]{3,}$/.test(line));
}

// ------------------------------------------------------------------ Indeed

/**
 * The state and territory tokens an Australian location line ends with.
 *
 * This is what separates "Emirates - Australia" from "Direct Entry Captain -
 * Pilot", and without it that role is read as a company called "Direct Entry
 * Captain". Anchoring on the location rather than on the first hyphen is the
 * whole trick: plenty of job titles contain a spaced hyphen and no company name
 * ends in a state code.
 *
 * Scoped to Australia deliberately, because every configured board searches
 * there. A digest for another country parses nothing and reports it as unparsed
 * rather than splitting on the wrong hyphen.
 */
const AU_PLACE = /\b(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT|Australia|Remote|Anywhere)\b/;

const INDEED_LINK = /^https?:\/\/(?:au\.)?indeed\.com\/(?:rc|pagead)\/clk/i;

/** `Company - Suburb STATE`, only where the right-hand side names a place. */
const COMPANY_AT_PLACE = /^(.+?)\s+-\s+(.+)$/;

export function parseIndeed(raw: string, message: string): DigestParse {
  const plain = mimePart(raw, "plain");
  if (plain === "") return { mentions: [], unparsed: 0 };

  const mentions: AlertMention[] = [];
  let unparsed = 0;
  let block: string[] = [];

  for (const line of contentLines(plain)) {
    if (!INDEED_LINK.test(line)) {
      block.push(line);
      continue;
    }

    // The block ends at its link. Find the "Company - Place" line inside it; the
    // title is the line above. Everything before that is either the digest's own
    // header (in the first block only) or the previous role's trailing prose.
    let found = false;
    for (let i = 1; i < block.length; i += 1) {
      const match = COMPANY_AT_PLACE.exec(block[i]);
      if (match === null || !AU_PLACE.test(match[2])) continue;
      mentions.push({
        source: "indeed",
        company: match[1].trim(),
        title: block[i - 1].trim(),
        location: match[2].trim(),
        message,
      });
      found = true;
      break;
    }
    if (!found && block.length > 0) unparsed += 1;
    block = [];
  }

  return { mentions, unparsed };
}

// ---------------------------------------------------------------- LinkedIn

const LINKEDIN_VIEW = /^View job:\s*https?:\/\/www\.linkedin\.com\/comm\/jobs\/view\/\d+/i;

/** A rule of dashes. LinkedIn puts one between cards, and it starts a new card. */
const LINKEDIN_RULE = /^[-=_]{3,}$/;

/** The one-line header above the first card. Only ever card one. */
const LINKEDIN_PREAMBLE = /^(?:Your job alert|Jobs similar to|New jobs|Top job picks)/i;

/**
 * A line that is plainly a place rather than an employer.
 *
 * Used as an assertion on the *company* field, not to find the location. It
 * encodes the bug it was written for: LinkedIn cards carry optional badge lines
 * — "Top applicant", "6 school alumni", "Apply with resume & profile" — between
 * the location and the link, and reading the three lines *above the link* rather
 * than the three below the card's start therefore shifts every field by one. It
 * did, silently: real employers (ASX, IMC Trading, Aware Super, JPMorganChase)
 * were recorded as job titles and "Sydney, NSW" as the company, across most of a
 * fortnight's alerts, and every count on the report looked healthy throughout.
 *
 * The badges are open-ended, so they are not matched on. This is the cheap check
 * that the fields came out in the right order at all.
 */
const LOOKS_LIKE_PLACE = /^[A-Za-z .'-]+,\s*(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/i;

export function parseLinkedIn(raw: string, message: string): DigestParse {
  const plain = mimePart(raw, "plain");
  if (plain === "") return { mentions: [], unparsed: 0 };

  const mentions: AlertMention[] = [];
  let unparsed = 0;
  let card: string[] = [];

  for (const raw_line of plain.split(/\r?\n/)) {
    const line = raw_line.trim();
    if (line === "") continue;

    // A rule ends whatever came before and starts a fresh card.
    if (LINKEDIN_RULE.test(line)) {
      card = [];
      continue;
    }

    if (!LINKEDIN_VIEW.test(line)) {
      card.push(line);
      continue;
    }

    // Read DOWN from the card's start, not up from its link. The first three
    // real lines are the title, the company and the location; anything after
    // them is a badge and is ignored without needing to be enumerated.
    const fields = card.filter(
      (entry) => !LINKEDIN_PREAMBLE.test(entry) && !/https?:\/\//i.test(entry),
    );

    if (fields.length >= 3 && !LOOKS_LIKE_PLACE.test(fields[1])) {
      mentions.push({
        source: "linkedin",
        title: fields[0],
        company: fields[1],
        location: fields[2],
        message,
      });
    } else {
      unparsed += 1;
    }
    card = [];
  }

  return { mentions, unparsed };
}

// --------------------------------------------------------------- Glassdoor

/** Furniture that sits among a Glassdoor card's paragraphs. */
const GLASSDOOR_CHROME = /^(?:Easy Apply|\d+[dhm]|New|Hot|Just posted)$/i;

/**
 * The inside of each listing anchor, one per role.
 *
 * The company sits in a <span> and the title and location in the first two <p>
 * elements — a structure that survives the hashed class names Glassdoor
 * regenerates on every send, which is why none of them are matched on.
 */
function glassdoorCards(html: string): string[] {
  return html
    .split(/<a\b[^>]*href="[^"]*jobListing\.htm[^"]*"/i)
    .slice(1)
    .map((card) => {
      const close = card.search(/<\/a>/i);
      return close === -1 ? card : card.slice(0, close);
    });
}

export function parseGlassdoor(raw: string, message: string): DigestParse {
  const html = mimePart(raw, "html");
  if (html === "") return { mentions: [], unparsed: 0 };

  const mentions: AlertMention[] = [];
  let unparsed = 0;

  for (const inner of glassdoorCards(html)) {
    const spans = [...inner.matchAll(/<span\b[^>]*>([^<]*)<\/span>/gi)]
      .map((m) => decodeEntities(m[1]))
      .filter((t) => t !== "");
    const paragraphs = [...inner.matchAll(/<p\b[^>]*>([^<]*)<\/p>/gi)]
      .map((m) => decodeEntities(m[1]))
      .filter((t) => t !== "" && !GLASSDOOR_CHROME.test(t));

    if (spans.length === 0 || paragraphs.length === 0) {
      unparsed += 1;
      continue;
    }

    mentions.push({
      source: "glassdoor",
      company: spans[0],
      title: paragraphs[0],
      location: paragraphs[1],
      message,
    });
  }

  return { mentions, unparsed };
}

/**
 * What one Glassdoor card prints beyond the mention: the employer's star rating
 * and the listing's pay, each exactly as printed.
 *
 * Read for employer-ratings.ts, which shows them on a role's page and nowhere
 * else. Neither is a fact about the person and neither may reach a scorer, a
 * writer or a form: the rating is Glassdoor's figure about a third party, and
 * pay marked "(Glassdoor est.)" is Glassdoor's guess about a listing, not what
 * the advertiser offers.
 */
export interface GlassdoorCardFacts {
  company: string;
  title: string;
  location?: string;
  /** "4.1 ★", as printed. Absent where Glassdoor shows none, which is most small employers. */
  ratingText?: string;
  /** 1.0 to 5.0, read from `ratingText`. */
  rating?: number;
  /** "A$78K - A$100K (Glassdoor est.)", as printed, label included. */
  salaryText?: string;
  salaryBasis?: "glassdoor-estimate" | "employer-estimate";
}

export interface GlassdoorFactsParse {
  cards: GlassdoorCardFacts[];
  /** Cards with no company or no title. Counted, never guessed at. */
  unparsed: number;
}

const GLASSDOOR_RATING = /^(\d(?:\.\d)?) ★$/;
const GLASSDOOR_PAY = /\((Glassdoor|Employer) est\.\)$/;

/** Innermost elements of one tag name, decoded, empties dropped. */
function innermostTexts(html: string, tag: "span" | "p"): string[] {
  return [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`, "gi"))]
    .map((m) => decodeEntities(m[1]))
    .filter((t) => t !== "");
}

/**
 * Every card in one Glassdoor alert, with its rating and pay where printed.
 *
 * Glassdoor's email puts empty comments inside both (`&nbsp;<!-- -->4.1 ★`, and
 * `A$78K - A$100K<!-- --> <!-- -->(<!-- -->Glassdoor est.<!-- -->)`), and an
 * element holding a comment is not innermost text, which is why parseGlassdoor
 * never saw either. They are removed before reading. Outlook's conditional
 * block around the logo is a comment too, and goes with them.
 *
 * A rating outside 1 to 5 is dropped rather than shown: it would be a misread,
 * and a misread number on a role's page reads as Glassdoor's.
 */
export function parseGlassdoorFacts(raw: string): GlassdoorFactsParse {
  const html = mimePart(raw, "html");
  if (html === "") return { cards: [], unparsed: 0 };

  const cards: GlassdoorCardFacts[] = [];
  let unparsed = 0;

  for (const card of glassdoorCards(html)) {
    const inner = card.replace(/<!--[\s\S]*?-->/g, "");
    const spans = innermostTexts(inner, "span");
    const paragraphs = innermostTexts(inner, "p").filter((t) => !GLASSDOOR_CHROME.test(t));

    const ratingText = spans.find((t) => GLASSDOOR_RATING.test(t));
    const company = spans.find((t) => !GLASSDOOR_RATING.test(t));
    const salaryText = paragraphs.find((t) => GLASSDOOR_PAY.test(t));
    const lines = paragraphs.filter((t) => t !== salaryText);

    if (company === undefined || lines.length === 0) {
      unparsed += 1;
      continue;
    }

    const facts: GlassdoorCardFacts = { company, title: lines[0] };
    if (lines[1] !== undefined) facts.location = lines[1];

    const rating = ratingText === undefined ? NaN : Number(GLASSDOOR_RATING.exec(ratingText)?.[1]);
    if (ratingText !== undefined && rating >= 1 && rating <= 5) {
      facts.ratingText = ratingText;
      facts.rating = rating;
    }

    const basis = salaryText === undefined ? undefined : GLASSDOOR_PAY.exec(salaryText)?.[1];
    if (salaryText !== undefined && basis !== undefined) {
      facts.salaryText = salaryText;
      facts.salaryBasis = basis === "Glassdoor" ? "glassdoor-estimate" : "employer-estimate";
    }

    cards.push(facts);
  }

  return { cards, unparsed };
}

// ------------------------------------------------------------------- Getro

/**
 * Getro's plain part is a run of labels, each followed by its link on the next
 * line as `( url )`. A card is four consecutive labels: the logo's alt text,
 * then the title, the company and the location. The logo label is the marker
 * that a card has started, and it is the only reliable one — the labels carry no
 * other structure.
 */
export function parseGetro(raw: string, message: string): DigestParse {
  const plain = mimePart(raw, "plain");
  if (plain === "") return { mentions: [], unparsed: 0 };

  const lines = contentLines(plain);
  const labels: string[] = [];
  for (let i = 0; i < lines.length - 1; i += 1) {
    // A label is a line whose next line is only a parenthesised url.
    if (/^\(\s*https?:\/\/\S+\s*\)$/.test(lines[i + 1])) labels.push(lines[i]);
  }

  const mentions: AlertMention[] = [];
  let unparsed = 0;

  for (let i = 0; i < labels.length; i += 1) {
    if (!/\sLogo$/.test(labels[i])) continue;
    if (i + 3 >= labels.length) {
      unparsed += 1;
      continue;
    }
    mentions.push({
      source: "getro",
      company: labels[i + 2],
      title: labels[i + 1],
      location: labels[i + 3],
      message,
    });
  }

  return { mentions, unparsed };
}

// ---------------------------------------------------------------- jobs2web

/**
 * Aggregator hosts, so a link to one is never mistaken for an employer's.
 *
 * jobs2web mail is sent on behalf of an employer and links their own careers
 * host, which is the one digest in the mailbox that needs no domain guess at
 * all. The check has to be a denylist rather than an allowlist because the whole
 * point is that the host is one this code has never seen before.
 */
const AGGREGATOR_HOSTS =
  /(?:indeed|linkedin|glassdoor|seek|jora|getro|successfactors|jobs2web|adzuna)\./i;

/** `Title - Suburb, STATE, AU, 2000` as the link text renders it. */
const JOBS2WEB_LABEL = /^(.+?)\s+-\s+[^,]+,\s*[A-Z]{2,3},\s*[A-Z]{2},?\s*\d{0,4}$/;

export function parseJobs2Web(raw: string, message: string): DigestParse {
  const html = mimePart(raw, "html");
  if (html === "") return { mentions: [], unparsed: 0 };

  const mentions: AlertMention[] = [];
  let unparsed = 0;
  const seen = new Set<string>();

  const anchors = [...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  for (const [, href, innerHtml] of anchors) {
    if (!/\/job\//i.test(href)) continue;

    let host: string;
    try {
      host = new URL(href.replace(/&amp;/g, "&")).host;
    } catch {
      continue;
    }
    if (AGGREGATOR_HOSTS.test(host)) continue;

    const label = decodeEntities(innerHtml.replace(/<[^>]+>/g, " "));
    const match = JOBS2WEB_LABEL.exec(label);
    if (match === null) {
      if (label !== "") unparsed += 1;
      continue;
    }
    if (seen.has(label)) continue;
    seen.add(label);

    mentions.push({
      source: "jobs2web",
      // The host is the employer, and it is stated rather than constructed. The
      // board itself names them properly; this is a label until it does.
      company: host.replace(/^(?:careers|jobs|www)\./i, "").split(".")[0],
      title: match[1].trim(),
      employerUrl: href.replace(/&amp;/g, "&"),
      message,
    });
  }

  return { mentions, unparsed };
}

// ------------------------------------------------------------------ Wiring

/**
 * One digest sender.
 *
 * `from` is matched by Himalaya's search DSL, which does case-insensitive
 * substring matching on the sender, so a single token is both enough and more
 * robust than a full display name.
 */
export interface DigestReader {
  source: AlertSource;
  from: string;
  parse: (raw: string, message: string) => DigestParse;
}

export const DIGEST_READERS: DigestReader[] = [
  { source: "indeed", from: "indeed", parse: parseIndeed },
  { source: "linkedin", from: "linkedin", parse: parseLinkedIn },
  { source: "glassdoor", from: "glassdoor", parse: parseGlassdoor },
  { source: "getro", from: "getro", parse: parseGetro },
  { source: "jobs2web", from: "jobs2web", parse: parseJobs2Web },
];

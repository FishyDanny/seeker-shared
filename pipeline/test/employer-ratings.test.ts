// What Glassdoor's alerts print about employers, and the rule that it is only
// ever shown.
//
// The fixture is two cards cut down from a real alert of 19 October 2026: the
// markup is Glassdoor's, including the empty comments inside the rating and the
// pay that hid both from parseGlassdoor, and the HTML part is quoted-printable
// UTF-8, as Glassdoor sends it, so the star has to survive the decoding.
//
// The last group is the one that matters most. The README promises a rating is
// never fed to the scorer, the writer or a form; that is only true while no
// other module reads the file, so this test reads the source tree and fails if
// one does.

import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseGlassdoor, parseGlassdoorFacts } from "../src/alert-digests.js";
import {
  collectRatings,
  emptyRatings,
  isGlassdoorSender,
  KEEP_DAYS,
  pruneRatings,
  readRatings,
  sydneyDate,
  type EmployerRatingsFile,
} from "../src/employer-ratings.js";
import type { MailClient } from "../src/mail-label.js";
import type { ListedEnvelope } from "../src/mail-labels.js";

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

// ------------------------------------------------------------------ fixture

/** One card in Glassdoor's markup. `rating` and `pay` are left out to make an unrated card. */
function card(company: string, title: string, location: string, rating?: string, pay?: [string, string]): string {
  const ratingSpan = rating === undefined ? "" : `<span class="gd-562cbc7b4e">&nbsp;<!-- -->${rating}</span>`;
  const payRow =
    pay === undefined
      ? ""
      : `<table><tbody><tr><td class="gd-e8b30124a1"><p class="gd-df98e110e2">${pay[0]}<!-- --> <!-- -->(<!-- -->${pay[1]}<!-- -->)</p></td></tr></tbody></table>`;
  return (
    `<a href="https://www.glassdoor.com/partner/jobListing.htm?pos=101&amp;jobListingId=1" class="gd-4c34fb9b9d">` +
    `<table><tbody><tr><td class="gd-186dec1ba4"><span> <!--[if mso]> <table><tr><td width="24"><v:fill src="logo.png" type="frame"/></td></tr></table> <![endif]--> </span>` +
    `<div><img src="logo.png" width="24" height="24" alt="avatar"></div></td>` +
    `<td class="gd-a4c855f5cb"><span class="gd-e6089fa56a"><span class="gd-8c81e4c746">${company}</span>${ratingSpan}</span></td></tr></tbody></table>` +
    `<table><tbody><tr><td class="gd-e8b30124a1"><p class="gd-2de68bc97a">${title}</p></td></tr></tbody></table>` +
    `<table><tbody><tr><td class="gd-e8b30124a1"><p class="gd-df98e110e2">${location}</p></td></tr></tbody></table>` +
    payRow +
    `<table><tbody><tr><td><p class="gd-fac8f66102">Easy Apply</p></td><td><p class="gd-7e453aeb39">5d</p></td></tr></tbody></table>` +
    `</a>`
  );
}

/** Quoted-printable, as Glassdoor sends its HTML: every byte above 126 and every "=" escaped, lines soft-broken at 76. */
function quotedPrintable(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  let line = "";
  const lines: string[] = [];
  for (const byte of bytes) {
    const piece = byte > 126 || byte === 61 ? `=${byte.toString(16).toUpperCase().padStart(2, "0")}` : String.fromCharCode(byte);
    if (line.length + piece.length > 75) {
      lines.push(`${line}=`);
      line = "";
    }
    line += piece;
  }
  lines.push(line);
  return lines.join("\r\n");
}

function alertMessage(html: string): string {
  return [
    "From: Glassdoor Jobs <noreply@glassdoor.com>",
    "Subject: Associate Software Engineer at RecordPoint and 12 more jobs in Sydney for you. Apply Now.",
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Job alert: Software Engineer",
    "--b1",
    "Content-Transfer-Encoding: quoted-printable",
    "Content-Type: text/html; charset=utf-8",
    "",
    quotedPrintable(html),
    "--b1--",
    "",
  ].join("\r\n");
}

const HTML =
  "<html><body><table><tr><td>Job alert: Software Engineer</td></tr></table>" +
  card("RecordPoint", "Graduate Software Engineer", "Sydney", "4.1 ★", ["A$78K - A$100K", "Glassdoor est."]) +
  card("AA NETWORK TECHNOLOGIES PTY LTD", "Junior Full Stack Developer – AI &amp; SEO", "Castle Hill", undefined, ["A$28 - A$35", "Employer est."]) +
  card("Plain Co", "Analyst", "Parramatta") +
  card("Misread Pty Ltd", "Engineer", "Sydney", "7.5 ★") +
  "</body></html>";
const RAW = alertMessage(HTML);

// ------------------------------------------------------------------ parsing

const facts = parseGlassdoorFacts(RAW);
check("every card is read", facts.cards.length === 4 && facts.unparsed === 0, JSON.stringify(facts));
const [rated, paid, plain, misread] = facts.cards;
check("the rating is read past the comment inside it", rated?.ratingText === "4.1 ★" && rated.rating === 4.1, JSON.stringify(rated));
check("the company does not carry the rating", rated?.company === "RecordPoint", rated?.company);
check(
  "pay is kept as printed, label included",
  rated?.salaryText === "A$78K - A$100K (Glassdoor est.)" && rated.salaryBasis === "glassdoor-estimate",
  JSON.stringify(rated),
);
check("an employer's own figure is labelled as one", paid?.salaryBasis === "employer-estimate", JSON.stringify(paid));
check("a card Glassdoor did not rate has no rating", paid?.rating === undefined && paid?.ratingText === undefined);
check("an en dash survives quoted-printable decoding", paid?.title === "Junior Full Stack Developer – AI & SEO", paid?.title);
check("a card with neither is still read, with neither", plain?.rating === undefined && plain?.salaryText === undefined && plain?.title === "Analyst");
check("a rating outside one to five is dropped, not shown", misread?.rating === undefined && misread?.company === "Misread Pty Ltd");
check("the location is the second line, not the pay", rated?.location === "Sydney" && paid?.location === "Castle Hill");

// Step 1e reads the same cards; its output must not move.
const mentions = parseGlassdoor(RAW, "m1").mentions;
check(
  "step 1e still reads company, title and location",
  mentions.length === 4 &&
    mentions[0].company === "RecordPoint" &&
    mentions[0].title === "Graduate Software Engineer" &&
    mentions[0].location === "Sydney",
  JSON.stringify(mentions[0]),
);

// ------------------------------------------------------------------ the sender

function envelope(id: string, address: string, date = "2026-10-19 16:27+00:00", name = "Glassdoor Jobs"): ListedEnvelope {
  return { id, subject: "Graduate Developer at NextGen.Net and 10 more jobs", from: name, address, date, messageId: `<${id}@glassdoor.com>` };
}

check("Glassdoor's own address is Glassdoor", isGlassdoorSender(envelope("1", "noreply@glassdoor.com")));
check("a display name is not an address", !isGlassdoorSender(envelope("2", "jobs@not-glassdoor.example", undefined, "Glassdoor")));
check("a lookalike domain is not Glassdoor", !isGlassdoorSender(envelope("3", "noreply@glassdoor.com.evil.example")));
check("no address is not Glassdoor", !isGlassdoorSender({ ...envelope("4", ""), address: undefined }));

// ------------------------------------------------------------------ collecting

class FakeMailbox implements MailClient {
  reads: string[] = [];
  constructor(
    private readonly envelopes: ListedEnvelope[],
    private readonly bodies: Map<string, string>,
  ) {}
  async list(): Promise<ListedEnvelope[]> {
    return this.envelopes;
  }
  async read(uid: string): Promise<string> {
    this.reads.push(uid);
    return this.bodies.get(uid) ?? "";
  }
  async mailboxes(): Promise<string[]> {
    return ["Inbox"];
  }
  async addLabel(): Promise<void> {
    throw new Error("this step must never write to the mailbox");
  }
  async star(): Promise<void> {
    throw new Error("this step must never write to the mailbox");
  }
}

const now = new Date("2026-10-20T08:00:00+11:00");
const mailbox = new FakeMailbox(
  [envelope("10", "noreply@glassdoor.com"), envelope("11", "noreply@glassdoor.com"), envelope("12", "someone@seek.com.au")],
  new Map([
    ["10", RAW],
    ["12", RAW],
  ]),
);
const first = await collectRatings(mailbox, emptyRatings("danny"), "2026-10-16", now);
check("only Glassdoor's mail is read", !mailbox.reads.includes("12") && mailbox.reads.length === 2, mailbox.reads.join(","));
check("a read that failed is counted", first.counts.failed === 1 && first.counts.readNow === 1, JSON.stringify(first.counts));
check(
  "a read that failed is not marked read",
  first.record.read["mid:<11@glassdoor.com>"] === undefined && first.record.read["mid:<10@glassdoor.com>"] === "2026-10-20",
  JSON.stringify(first.record.read),
);
check(
  "only cards with a rating or pay are kept",
  first.record.observations.length === 2 && first.record.observations.every((o) => o.rating !== undefined || o.salary_text !== undefined),
  String(first.record.observations.length),
);
const recordPoint = first.record.observations.find((o) => o.company === "RecordPoint");
check(
  "an observation carries the alert's own date and subject",
  recordPoint?.message_date === "2026-10-20" && recordPoint.subject.startsWith("Graduate Developer"),
  JSON.stringify(recordPoint),
);

const again = new FakeMailbox(
  [envelope("10", "noreply@glassdoor.com"), envelope("11", "noreply@glassdoor.com")],
  new Map([
    ["10", RAW],
    ["11", RAW],
  ]),
);
const second = await collectRatings(again, first.record, "2026-10-16", now);
check("a message already read is not read again", again.reads.join(",") === "11", again.reads.join(","));
check("the one that failed is tried again", second.counts.readNow === 1 && second.record.read["mid:<11@glassdoor.com>"] !== undefined);
check("nothing is kept twice", second.record.observations.length === 4, String(second.record.observations.length));

const stale: EmployerRatingsFile = {
  ...emptyRatings("danny"),
  read: { old: "2026-01-01", recent: "2026-10-01" },
  observations: [
    { ...first.record.observations[0], message: "old", message_date: "2026-01-01" },
    { ...first.record.observations[0], message: "recent", message_date: "2026-10-01" },
  ],
};
const pruned = pruneRatings(stale, now);
check(
  `anything older than ${KEEP_DAYS} days is dropped`,
  Object.keys(pruned.read).join() === "recent" && pruned.observations.map((o) => o.message).join() === "recent",
  JSON.stringify(pruned),
);
check("a Sydney morning is that day in Sydney", sydneyDate(new Date("2026-10-19T22:00:00Z")) === "2026-10-20");

// ------------------------------------------------------------------ the record

const dir = await mkdtemp(join(tmpdir(), "employer-ratings-"));
const missing = await readRatings(join(dir, "none.json"), "danny");
check("no record reads as empty", missing.observations.length === 0 && missing.slug === "danny");
await writeFile(join(dir, "broken.json"), "{ not json");
let brokenRefused = false;
try {
  await readRatings(join(dir, "broken.json"), "danny");
} catch {
  brokenRefused = true;
}
check("a record that will not parse stops the run rather than reading as empty", brokenRefused);
await writeFile(join(dir, "wrong.json"), JSON.stringify({ version: 2, read: {}, observations: [] }));
let wrongRefused = false;
try {
  await readRatings(join(dir, "wrong.json"), "danny");
} catch {
  wrongRefused = true;
}
check("a record of another shape is refused", wrongRefused);

// ------------------------------------------------------------------ shown, never used

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** The only places allowed to name the file or import the module that reads it. */
const ALLOWED = new Set([
  "pipeline/src/employer-ratings.ts",
  // The role page's reader, and the route that calls it.
  "server/src/employer-ratings.ts",
  "server/src/index.ts",
  // The person's own data export lists it, so they get a copy of what is kept.
  "server/src/export.ts",
]);

const offenders: string[] = [];
for (const root of ["pipeline/src", "server/src", "mcp", "desktop/src"]) {
  let files: string[];
  try {
    files = sourceFiles(join(REPO, root));
  } catch {
    continue;
  }
  for (const file of files) {
    const rel = relative(REPO, file).replace(/\\/g, "/");
    if (ALLOWED.has(rel)) continue;
    const text = readFileSync(file, "utf8");
    if (text.includes("employer-ratings.json") || /from\s+["'][./]*employer-ratings(?:\.js)?["']/.test(text)) offenders.push(rel);
  }
}
check("nothing but the role page reads what Glassdoor said", offenders.length === 0, offenders.join(", "));

const serverIndex = readFileSync(join(REPO, "server", "src", "index.ts"), "utf8");
check(
  "the server reads it for the role page route and nothing else",
  (serverIndex.match(/employerRatingFor\(|readEmployerRatings\(/g) ?? []).length <= 2,
  "index.ts should call the reader from the employer-rating route only",
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

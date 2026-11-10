// Pipeline step 2d — record whether each SEEK ad can be applied to on SEEK itself.
//
// A SEEK ad is one of two things. Either its application form lives on SEEK
// ("Quick Apply": choose documents, answer questions, submit), or the Apply
// button hands off to the employer's own system — Oracle HCM, JobAdder, ELMO,
// Workday, GradConnection. The second kind almost always needs an account only
// the operator can create, so an evaluation for one cannot become a submitted
// application without them.
//
// SEEK states which it is in the job page's embedded JSON as `isLinkOut`. Reading
// that costs one plain HTTP request per ad, where opening the apply flow in a
// browser costs a page load and only works while signed in.
//
// Writes sync/<slug>/applyability.json and nothing else. It does not filter the
// queue: an ad that links out is still worth scoring if the operator is willing
// to finish it by hand. It only records which is which so the order of work can
// put submittable roles first.
//
// ## A link-out is remembered; nothing else is
//
// The file used to be rebuilt from tonight's queue alone, so a SEEK ad found to
// hand off to the employer was a link-out for one day and then had no verdict
// at all. The hand-over list leaves a SEEK role with no verdict to the
// autopilot, and the autopilot drops a hand-off -- so the role was on neither,
// and on 16 October 2026 4,406 roles above the tailoring threshold sat there as
// "on SEEK, not yet checked". Since then last run's `quick_apply: false`
// verdicts are carried for LINK_OUT_CARRY_DAYS while their ad is still on disk.
// Only those: a link-out can only stop an autopilot send and add a role to a
// list a person reads, while carrying a Quick Apply verdict would widen what
// the autopilot and the scoring workers treat as sendable to ads nobody has
// looked at since.
//
// Run:  npm run applyability -- --profile danny

import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadProfile, resolveSlug } from "./profile.js";
import type { ApplyabilityReport, ApplyabilityVerdict, Queue, RawAd } from "./types.js";

const execFileAsync = promisify(execFile);

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** Requests in flight at once. Small on purpose; this is someone's job board. */
const CONCURRENCY = Number(process.env.APPLYABILITY_CONCURRENCY ?? "4");
const DELAY_MS = Number(process.env.APPLYABILITY_DELAY_MS ?? "250");

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

/** How long a link-out verdict is kept after its ad leaves the queue. */
export const LINK_OUT_CARRY_DAYS = 60;

/**
 * Last run's link-out verdicts to keep: not re-checked tonight, ad still on
 * disk, checked within LINK_OUT_CARRY_DAYS. One per id, the first listed.
 */
export function carriedLinkOuts(
  previous: readonly ApplyabilityVerdict[],
  checkedTonight: ReadonlySet<string>,
  onDisk: ReadonlySet<string>,
  now: Date,
): ApplyabilityVerdict[] {
  const cutoff = now.getTime() - LINK_OUT_CARRY_DAYS * 86_400_000;
  const kept = new Map<string, ApplyabilityVerdict>();
  for (const v of previous) {
    if (v.quick_apply !== false || kept.has(v.id) || checkedTonight.has(v.id) || !onDisk.has(v.id)) continue;
    const at = Date.parse(v.checked_at);
    if (Number.isFinite(at) && at >= cutoff) kept.set(v.id, v);
  }
  return [...kept.values()];
}

/** The previous file's verdicts. Absent or unreadable is none, said for the second. */
async function previousVerdicts(file: string): Promise<ApplyabilityVerdict[]> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { verdicts?: unknown };
    return Array.isArray(parsed.verdicts)
      ? parsed.verdicts.filter(
          (v): v is ApplyabilityVerdict =>
            typeof v === "object" && v !== null && typeof (v as ApplyabilityVerdict).id === "string",
        )
      : [];
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`applyability: the previous ${file} could not be read, so no link-out is carried: ${String(err)}`);
    }
    return [];
  }
}

/** One SEEK job page as curl received it: the last HTTP status after redirects, or null, and the body. */
export interface SeekJobPage {
  status: number | null;
  html: string;
}

/** Reads one SEEK job page by its number: `readSeekJobPage`, or a test's stand-in. */
export type SeekPageReader = (boardJobId: string) => Promise<SeekJobPage>;

/**
 * GET one SEEK job page, unauthenticated, as SEEK will answer it. Throws when
 * curl fails (a timeout, no connection), as `execFile` does.
 *
 * Shared by this step and the prepare step's check of a chosen role
 * (`chooseOpenForDocuments`), so there is one way of reading the page.
 */
export async function readSeekJobPage(boardJobId: string): Promise<SeekJobPage> {
  // curl rather than fetch: SEEK answers Node's fetch with 403 regardless of
  // the User-Agent header, because the block keys off the TLS handshake rather
  // than the headers. This is the same single, unauthenticated GET a browser
  // makes, just issued by a client the server will answer.
  // `--tlsv1.3` is load-bearing, not tidiness. SEEK's edge serves a 49 KB
  // JavaScript shell — no `isLinkOut`, no ad content, HTTP 200 — to a client
  // that negotiates TLS 1.2, and the full 181 KB page to one that insists on
  // 1.3. The pipeline image ships curl 8.5 against OpenSSL 3.0, which offers
  // 1.2 first and got the shell; the Pi's own curl 8.14 against OpenSSL 3.5
  // gets the real page from the same host, on the same connection, seconds
  // apart. That is the whole difference.
  //
  // It failed the way this repository keeps warning about. Every ad came back
  // `quick_apply: null` with "isLinkOut absent from job page" — an honest
  // report of an unreadable page — and `null` is neither quick-apply nor
  // link-out, so the autopilot's candidate list was empty and the run said
  // there was nothing to apply to. 315 ads checked, 0 usable, exit 0.
  //
  // `-w` writes the status after the body. It comes after the URL so the start
  // of a failed command line, which `checkOne` quotes, reads as it always did.
  const { stdout } = await execFileAsync(
    "curl",
    [
      "-sL",
      "--tlsv1.3",
      "-m",
      "25",
      "-H",
      `User-Agent: ${UA}`,
      `https://www.seek.com.au/job/${boardJobId}`,
      "-w",
      "\n%{http_code}",
    ],
    { maxBuffer: 12_000_000, windowsHide: true },
  );
  const cut = stdout.lastIndexOf("\n");
  if (cut < 0) return { status: null, html: stdout };
  const status = Number(stdout.slice(cut + 1));
  return { status: Number.isInteger(status) && status > 0 ? status : null, html: stdout.slice(0, cut) };
}

/** What one SEEK job page says about applying to the ad, for the prepare step. */
export interface SeekPageVerdict {
  kind: "closed" | "link-out" | "quick-apply" | "unknown";
  why: string;
}

/**
 * Read a SEEK job page for whether the ad is still open and where it is applied
 * to. Added 29 October 2026 for the prepare step: three of the eight roles it
 * researched and wrote for that afternoon were closed or handed off, which only
 * the autopilot's browser sweep found, afterwards.
 *
 * Measured with the Pi's curl that day: a closed ad answers 404, an open one
 * 200 with `"isExpired":false` and `"isLinkOut"`. Anything else -- no status,
 * a 403, a shell page, a missing field -- is unknown: this machine failing to
 * look, never a closure. The fields are read only from a 200.
 */
export function classifySeekPage(page: SeekJobPage): SeekPageVerdict {
  if (page.status === 404) return { kind: "closed", why: "SEEK answers 404 for the ad" };
  if (page.status !== 200) {
    return { kind: "unknown", why: page.status === null ? "no HTTP status" : `SEEK answered HTTP ${String(page.status)}` };
  }
  const expired = /"isExpired"\s*:\s*(true|false)/.exec(page.html)?.[1];
  const linkOut = /"isLinkOut"\s*:\s*(true|false)/.exec(page.html)?.[1];
  if (expired === "true") return { kind: "closed", why: "SEEK marks the ad expired" };
  if (linkOut === "true") return { kind: "link-out", why: "Apply hands off to the employer's own system" };
  if (linkOut === "false" && expired === "false") return { kind: "quick-apply", why: "application form is hosted on SEEK" };
  return { kind: "unknown", why: page.html === "" ? "job page returned nothing" : "isLinkOut or isExpired absent from job page" };
}

/**
 * Ask SEEK whether one ad links out.
 *
 * A missing `isLinkOut` is reported as unknown rather than guessed either way:
 * treating an unread page as Quick Apply would send the operator into a flow
 * that is not there, and treating it as a link-out would hide a role they could
 * have applied to in a minute.
 */
async function checkOne(ad: RawAd): Promise<ApplyabilityVerdict> {
  const base = { id: ad.id, url: ad.url, checked_at: new Date().toISOString() };
  const jobId = /\/job\/(\d+)/.exec(ad.url);
  if (jobId === null) {
    return { ...base, quick_apply: null, reason: "not a SEEK job url" };
  }

  try {
    // The status is not read here: this step has always judged the body alone.
    const { html } = await readSeekJobPage(jobId[1]);
    if (html === "") {
      return { ...base, quick_apply: null, reason: "job page returned nothing" };
    }
    const match = /"isLinkOut"\s*:\s*(true|false)/.exec(html);
    if (match === null) {
      return { ...base, quick_apply: null, reason: "isLinkOut absent from job page" };
    }
    const linksOut = match[1] === "true";
    return {
      ...base,
      quick_apply: !linksOut,
      reason: linksOut
        ? "Apply hands off to the employer's own system"
        : "application form is hosted on SEEK",
    };
  } catch (err: unknown) {
    return { ...base, quick_apply: null, reason: `check failed: ${String(err).slice(0, 70)}` };
  }
}

async function main(): Promise<void> {
  const profile = await loadProfile(resolveSlug());

  const queue: Queue = JSON.parse(await readFile(profile.queueFile, "utf8")) as Queue;
  const copies = new Set<string>();
  for (const group of queue.duplicates ?? []) {
    for (const copy of group.copies) copies.add(copy);
  }

  const known = new Set(
    (await readdir(profile.rawDir)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)),
  );

  // Ids beyond the queue, one per line or whitespace-separated, from
  // --ids-file. The queue holds only tonight's new ads, but the autopilot's
  // candidates reach back three weeks; without a verdict each of those is
  // re-checked by loading its page in a browser at 5-8 seconds, which on 29
  // September 2026 was 1,269 pages before the first send. This check is one HTTP
  // request per ad.
  const idsFile = (() => {
    const i = process.argv.indexOf("--ids-file");
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : "";
  })();
  const extra = idsFile === "" ? [] : (await readFile(idsFile, "utf8")).split(/\s+/).filter((t) => t !== "");

  const ads: RawAd[] = [];
  for (const id of [...new Set([...queue.pass, ...extra])]) {
    if (copies.has(id) || !known.has(id)) continue;
    const ad: RawAd = JSON.parse(
      await readFile(join(profile.rawDir, `${id}.json`), "utf8"),
    ) as RawAd;
    if (ad.source === "seek") ads.push(ad);
  }

  const verdicts: ApplyabilityVerdict[] = [];
  for (let i = 0; i < ads.length; i += CONCURRENCY) {
    const slice = ads.slice(i, i + CONCURRENCY);
    verdicts.push(...(await Promise.all(slice.map(checkOne))));
    await sleep(DELAY_MS);
  }

  const quick = verdicts.filter((v) => v.quick_apply === true).length;
  const linkOut = verdicts.filter((v) => v.quick_apply === false).length;
  const outFile = join(profile.queueFile, "..", "applyability.json");
  // The counts above stay tonight's, so the unreadable-check below still reads
  // only what was checked; the carried verdicts follow them in the list.
  const carried = carriedLinkOuts(
    await previousVerdicts(outFile),
    new Set(verdicts.map((v) => v.id)),
    known,
    new Date(),
  );
  const report: ApplyabilityReport = {
    generated_at: new Date().toISOString(),
    checked: verdicts.length,
    quick_apply: quick,
    link_out: linkOut,
    unknown: verdicts.length - quick - linkOut,
    carried_link_out: carried.length,
    verdicts: [...verdicts, ...carried],
  };

  await mkdir(join(outFile, ".."), { recursive: true });
  await writeFile(outFile, JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log(
    `applyability [${profile.slug}]: ${report.checked} SEEK ad(s) checked, ` +
      `${report.quick_apply} quick apply, ${report.link_out} link out, ${report.unknown} unknown; ` +
      `${carried.length} earlier link-out(s) kept`,
  );

  // Every ad unreadable is a broken check, not an answer about the ads.
  //
  // `null` is neither quick-apply nor link-out, so a file full of them empties
  // the autopilot's candidate list — and the line above still reads like a
  // successful run that happened to find nothing. That is exactly what
  // happened: SEEK began serving a JavaScript shell to the image's older TLS
  // stack, 315 ads came back unknown, and the only visible symptom was an
  // autopilot with nothing to apply to.
  //
  // Said loudly and reported as a failure. A step that cannot read any page
  // must not look like a step that read every page.
  if (report.checked > 0 && report.quick_apply === 0 && report.link_out === 0) {
    console.error(
      `applyability [${profile.slug}]: every one of the ${report.checked} ad(s) came back ` +
        `unreadable, so this file cannot say whether anything can be applied to. That is a ` +
        `broken check rather than a board with no Quick Apply roles on it — the first reason ` +
        `given was "${verdicts[0]?.reason ?? "unknown"}". The previous file has been replaced; ` +
        `fix the check and run it again before trusting an apply run.`,
    );
    process.exitCode = 1;
  }
}

// Run only as a script, so the test can import carriedLinkOuts.
if (/[\\/]applyability\.(ts|js|cjs)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("applyability failed:", err);
    process.exit(1);
  });
}

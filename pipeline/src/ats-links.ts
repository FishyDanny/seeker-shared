// Published board links already in the raw ads, by employer, for a person to choose from.
//
//   npm run ats-links -- --profile danny
//
// Added 2 November 2026 (recommendation 3 of sync/danny/reports/2026-11-02-career-ops-gap.md).
// An ad on SEEK, Jora or UNSW Connect often prints its employer's own board
// ("Apply at https://rea.wd3.myworkdayjobs.com/en-AU/REACareers/job/..."). Those
// links are a finding rather than a construction, and they include the Workday
// hints `employers --discover` cannot build from a domain. This lists them, beside
// `--discover`, so Danny can pick the employers worth adding.
//
// **It reads files and fetches nothing, and writes no file.** `employers.json` is
// authored input: an entry is a person's finding, and adding one stays his act.
// What this prints is evidence to check, in the shape `employers.json` wants, and
// it never calls a board "linked" in `--discover`'s sense: a link in an ad shows
// the role is advertised there, not that the board is the employer's whole board.
// An agency's ad can print its client's board, so an agency's boards are printed
// apart under their own heading.
//
// SmartRecruiters is named and never offered: its API's robots.txt closes it
// (CLAUDE.md, 21 October 2026), so an entry for it would be read by nothing.
//
// "In-field" is software, data, finance or insurance by `classifyRole`;
// "early-career" is its `earlyCareer`. Both count the employer's own ads on file,
// whichever board found them, not only the ads that carry the link.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { companyKey } from "./apply/ledger.js";
import { findCandidates } from "./extract/ats-detect.js";
import type { AtsProvider } from "./extract/types.js";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { classifyRole, recruiterPosted } from "./role-families.js";

/** The parts of a raw ad this reads. A `RawAd` satisfies it. */
export interface AdLike {
  id: string;
  job_title: string;
  company: string;
  url: string;
  body: string;
  apply_url?: string;
}

/** One entry of `employers.json` `sources`, as far as this compares. */
export interface ConfiguredBoard {
  company: string;
  ats: AtsProvider;
  slug: string;
}

/**
 * `new`: not in employers.json. `configured`: the same vendor and slug is. `other-board`:
 * the employer has an entry on a different board. `closed`: the vendor's API is closed
 * by robots.txt, so no entry is offered.
 */
export type BoardState = "new" | "configured" | "other-board" | "closed";

export interface BoardRow {
  provider: AtsProvider;
  slug: string;
  /** The link as the first ad printed it. */
  quote: string;
  adsLinking: number;
  example: { id: string; title: string; url: string };
  state: BoardState;
}

export interface EmployerRow {
  company: string;
  /** A recruiter's name: the board it prints may be a client's. */
  agency: boolean;
  ads: number;
  inField: number;
  earlyCareer: number;
  inFieldEarlyCareer: number;
  boards: BoardRow[];
}

const IN_FIELD: ReadonlySet<string> = new Set(["software", "data", "finance", "insurance"]);

/** Vendors whose API is closed to this system by robots.txt. */
const CLOSED_PROVIDERS: ReadonlySet<AtsProvider> = new Set<AtsProvider>(["smartrecruiters"]);

function boardId(provider: AtsProvider, slug: string): string {
  return `${provider}:${slug.toLowerCase()}`;
}

interface Group {
  names: Map<string, number>;
  ads: number;
  inField: number;
  earlyCareer: number;
  inFieldEarlyCareer: number;
  boards: Map<string, BoardRow>;
}

/**
 * Group the links in `ads` by employer.
 *
 * Counts are of the employer's ads, found by `companyKey`, and only employers
 * with at least one link get a row. An ad's own `url` is read as well as its
 * body: an ad ingested from an ATS (a fund's board) is itself a link to that board.
 */
export async function collectLinks(
  ads: AsyncIterable<AdLike> | Iterable<AdLike>,
  configured: readonly ConfiguredBoard[],
): Promise<EmployerRow[]> {
  const groups = new Map<string, Group>();
  for await (const ad of ads) {
    const key = companyKey(ad.company);
    if (key === "") continue;
    let group = groups.get(key);
    if (group === undefined) {
      group = { names: new Map(), ads: 0, inField: 0, earlyCareer: 0, inFieldEarlyCareer: 0, boards: new Map() };
      groups.set(key, group);
    }
    group.names.set(ad.company.trim(), (group.names.get(ad.company.trim()) ?? 0) + 1);
    const role = classifyRole(ad.job_title, ad.company, ad.body);
    const inField = IN_FIELD.has(role.family?.id ?? "");
    group.ads += 1;
    if (inField) group.inField += 1;
    if (role.earlyCareer) group.earlyCareer += 1;
    if (inField && role.earlyCareer) group.inFieldEarlyCareer += 1;

    const text = `${ad.url}\n${ad.apply_url ?? ""}\n${ad.body}`;
    for (const found of findCandidates(text, ad.url)) {
      const id = boardId(found.provider, found.slug);
      const seen = group.boards.get(id);
      if (seen !== undefined) {
        seen.adsLinking += 1;
        continue;
      }
      group.boards.set(id, {
        provider: found.provider,
        slug: found.slug,
        quote: found.quote,
        adsLinking: 1,
        example: { id: ad.id, title: ad.job_title, url: ad.url },
        state: "new",
      });
    }
  }

  const configuredIds = new Set(configured.map((c) => boardId(c.ats, c.slug)));
  const configuredEmployers = new Set(configured.map((c) => companyKey(c.company)));
  const rows: EmployerRow[] = [];
  for (const [key, group] of groups) {
    if (group.boards.size === 0) continue;
    const company = [...group.names].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? key;
    const boards = [...group.boards.entries()].map(([id, board]): BoardRow => {
      let state: BoardState = "new";
      if (CLOSED_PROVIDERS.has(board.provider)) state = "closed";
      else if (configuredIds.has(id)) state = "configured";
      else if (configuredEmployers.has(key)) state = "other-board";
      return { ...board, state };
    });
    boards.sort((a, b) => b.adsLinking - a.adsLinking || a.slug.localeCompare(b.slug));
    rows.push({
      company,
      agency: recruiterPosted(company),
      ads: group.ads,
      inField: group.inField,
      earlyCareer: group.earlyCareer,
      inFieldEarlyCareer: group.inFieldEarlyCareer,
      boards,
    });
  }

  // Employers with a board to choose first, then by the roles the search is for.
  const open = (r: EmployerRow): number => (r.boards.some((b) => b.state === "new" || b.state === "other-board") ? 0 : 1);
  return rows.sort(
    (a, b) =>
      open(a) - open(b) ||
      b.inFieldEarlyCareer - a.inFieldEarlyCareer ||
      b.inField - a.inField ||
      b.ads - a.ads ||
      a.company.localeCompare(b.company),
  );
}

const STATE_LABEL: Record<BoardState, string> = {
  new: "not in employers.json",
  configured: "already in employers.json",
  "other-board": "employer has an entry on another board",
  closed: "closed by robots.txt, not offered",
};

function entryOf(company: string, board: BoardRow): { company: string; ats: AtsProvider; slug: string } {
  return { company, ats: board.provider, slug: board.slug };
}

/** The report as text. */
export function renderLinks(slug: string, rows: readonly EmployerRow[], meta: { adsRead: number; unreadable: number }): string {
  const out: string[] = [
    `ats-links [${slug}]: read ${meta.adsRead} raw ads${meta.unreadable > 0 ? ` (${meta.unreadable} would not parse and were not read)` : ""}. ` +
      "It fetches nothing and writes no file.",
    "A link in an ad shows a role is advertised on that board, not that the board is the employer's whole one: " +
      "open it and check the name before adding. profiles/<slug>/employers.json is yours to edit.",
    "",
  ];
  const choose: Array<{ company: string; ats: AtsProvider; slug: string }> = [];
  const agencies: Array<{ company: string; ats: AtsProvider; slug: string }> = [];
  let configuredCount = 0;
  for (const row of rows) {
    out.push(`${row.company}${row.agency ? "  [agency: these may be its clients' boards]" : ""}`);
    out.push(
      `  ${row.ads} ads on file: ${row.inField} in-field, ${row.earlyCareer} early-career, ` +
        `${row.inFieldEarlyCareer} both`,
    );
    for (const board of row.boards) {
      const plural = board.adsLinking === 1 ? "ad" : "ads";
      out.push(`  ${board.provider.padEnd(15)} ${board.quote}`);
      out.push(
        `    ${STATE_LABEL[board.state]}; printed in ${board.adsLinking} ${plural}, e.g. "${board.example.title}" ${board.example.url}`,
      );
      if (board.state === "configured") configuredCount += 1;
      if (board.state === "new" || board.state === "other-board") {
        (row.agency ? agencies : choose).push(entryOf(row.company, board));
      }
    }
    out.push("");
  }
  out.push(`${rows.length} employers print a board link; ${configuredCount} of those boards are already in employers.json.`);
  if (choose.length > 0) {
    out.push(
      "",
      "Entries to choose from, in the shape employers.json wants under \"sources\". Open each board first; " +
        "the company name is the ad's, so set it to how the board names itself:",
      "",
      JSON.stringify(choose, null, 2),
    );
  }
  if (agencies.length > 0) {
    out.push(
      "",
      "Linked from an agency's ads. Probably a client's board, not the agency's, so find out whose it is " +
        "before adding any of these:",
      "",
      JSON.stringify(agencies, null, 2),
    );
  }
  if (choose.length === 0 && agencies.length === 0) out.push("", "Nothing to add. That is a real answer.");
  return `${out.join("\n")}\n`;
}

interface ReadStats {
  read: number;
  unreadable: number;
}

/** The raw ads on disk. A file that will not parse is counted and named at the end, never skipped quietly. */
async function* readRawAds(rawDir: string, stats: ReadStats): AsyncGenerator<AdLike> {
  const files = (await readdir(rawDir)).filter((f) => f.endsWith(".json")).sort();
  for (const file of files) {
    let parsed: Partial<AdLike> | null;
    try {
      parsed = JSON.parse(await readFile(join(rawDir, file), "utf8")) as Partial<AdLike> | null;
    } catch {
      stats.unreadable += 1;
      continue;
    }
    if (
      parsed === null ||
      typeof parsed.id !== "string" ||
      typeof parsed.company !== "string" ||
      typeof parsed.job_title !== "string" ||
      typeof parsed.url !== "string" ||
      typeof parsed.body !== "string"
    ) {
      stats.unreadable += 1;
      continue;
    }
    stats.read += 1;
    yield {
      id: parsed.id,
      company: parsed.company,
      job_title: parsed.job_title,
      url: parsed.url,
      body: parsed.body,
      apply_url: typeof parsed.apply_url === "string" ? parsed.apply_url : undefined,
    };
  }
}

/** employers.json's sources. Absent is none; a file that will not parse stops the run. */
async function readConfigured(path: string): Promise<ConfiguredBoard[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`${path} exists and could not be read: ${String(err)}`);
  }
  const parsed = JSON.parse(text) as { sources?: unknown } | null;
  const sources = Array.isArray(parsed?.sources) ? (parsed.sources as unknown[]) : [];
  const out: ConfiguredBoard[] = [];
  for (const raw of sources) {
    const s = raw as { company?: unknown; ats?: unknown; slug?: unknown } | null;
    if (typeof s?.company !== "string" || typeof s.ats !== "string" || typeof s.slug !== "string") continue;
    out.push({ company: s.company, ats: s.ats as AtsProvider, slug: s.slug });
  }
  return out;
}

async function main(): Promise<void> {
  stripProfileArgs();
  const profile = await loadProfile();
  const configured = await readConfigured(profile.employersFile);
  const stats: ReadStats = { read: 0, unreadable: 0 };
  const rows = await collectLinks(readRawAds(profile.rawDir, stats), configured);
  process.stdout.write(renderLinks(profile.slug, rows, { adsRead: stats.read, unreadable: stats.unreadable }));
}

// Run only as a script, so the test can import the functions.
if (/[\\/]ats-links\.(ts|js)$/.test(process.argv[1] ?? "")) {
  main().catch((err: unknown) => {
    console.error("ats-links failed:", err);
    process.exit(1);
  });
}

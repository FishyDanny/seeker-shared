// Do the two hosts agree? A read-only report, never a sync.
//
//   npm run drift-report -- --manifest                       this host, as JSON on stdout
//   npm run drift-report -- --manifest --out <file>          the same, written to a file
//   npm run drift-report -- --compare <theirs.json>          this host against another's manifest
//   npm run drift-report -- --compare <theirs.json> --mine <mine.json>
//
// scripts/drift-pi.mjs runs the first on the Pi over ssh and the third here.
//
// ## The failure this exists for
//
// On 25 September 2026 profiles/danny on the Pi was five weeks behind the
// workstation's: the 18 August Harbourline Tax additions, the 20 August resume
// variants, the CommBank employer. Nothing noticed, because nothing looks.
// `deploy-pi.mjs` excludes profiles/ and config/ by design, profiles/ is
// gitignored, and `sync-pi.mjs` reconciles sync/ and nothing else. So the Pi
// scored five weeks of ads against an older record of the person, wrote
// documents from it, and applied with them -- every one of them true, every one
// thinner than the person (docs/checks.md, "the check that cannot exist").
//
// The same shape holds for the two things beside the profile that decide what
// is sent: the per-profile limits in config/auto-apply-policy.json, and the
// submission ledger, where an entry one host holds and the other lacks is a
// duplicate application waiting to happen.
//
// ## What it does and, more importantly, what it does not
//
// It hashes, it lists, it compares, it prints. It writes nothing but the
// manifest file it is asked for. There is no --apply, no push, no pull, and
// none may be added: which side is right is a question about what happened on
// each host, and a tool that picked one would be `--push-profiles` with the
// safety taken off. `deploy-pi.mjs --push-profiles` and the ledger merge are
// the deliberate acts; this is the thing that says they are due.
//
// ## Hashes are computed here, on both sides
//
// SHA-256 over the file bytes, in Node, so the two manifests compare on equal
// terms whatever the host's md5sum prints: Git Bash's md5sum writes
// "<hash> *-" for stdin where the Pi's writes "<hash>  -", and a comparison
// built on those lines would have to know that. This one does not.
//
// Line endings ARE part of the hash, deliberately. A USER.md checked out with
// CRLF on Windows and LF on the Pi is two different files as far as every
// parser and every digest in `sot-digest.ts` is concerned, and reporting them
// equal would hide a drift that already shows up as stale artefacts.
//
// ## Read the denominators
//
// Every profile line says how many files were examined on each side. Zero on
// one side is its own line, never "no drift": an empty profile directory is
// what a broken bind mount looks like too.

import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join, relative, sep } from "node:path";
import { PROFILES_DIR, ROOT, SYNC_DIR } from "./paths.js";

/** The per-profile policy fields that decide what is sent. `_note` and the like are not compared. */
const POLICY_KEYS = [
  "enabled",
  "boards",
  "dailyCap",
  "perBoardDailyCap",
  "maxFormReadsPerRun",
  "minScore",
  "minScoreOtherLevels",
  "preferEarlyCareer",
  "holdAdsWithInstructions",
  // Skips a role whose form asks role-years answered under one year (16 October 2026).
  "skipRoleYearsUnderOne",
  "requireReview",
  // Drops a role in another discipline before anything is sent; a host with it
  // on and one with it off send different roles (4 October 2026).
  "skipOtherDisciplines",
  // Drops a role whose title names sales work (3 November 2026); a host with it
  // off sends sales roles a host with it on never prepares for.
  "skipSalesTitles",
  "onlyFamilies",
  "onlyTracks",
  "duplicateCooldownDays",
  // One application per employer per this many days (18 October 2026);
  // a host with it off applies to an agency ten times in a row.
  "employerCooldownDays",
  "maxAdAgeDays",
  // Days since an ad was first seen (2 November 2026); a host with it off spends
  // slots on ads a host with it on leaves alone.
  "maxDaysSinceFirstSeen",
  "maxYearsGateBeyondRecord",
  "requireScoredBy",
  "employerBlocklist",
  "forcedChoice",
] as const;

export interface ProfileManifest {
  /** Relative path under profiles/<slug>/ to the SHA-256 of its bytes. */
  files: Record<string, string>;
  /** The policy entry's deciding fields, as written. Null when the profile has no entry. */
  policy: Record<string, unknown> | null;
  /**
   * The submission ledger's entry ids. Null when there is no ledger file, which
   * is the state of a profile that has never sent anything. "unreadable" when
   * the file is there and cannot be read as a ledger -- the state
   * `readLedger` refuses to treat as empty, and this must not either.
   */
  ledger: { count: number; ids: string[] } | null | "unreadable";
}

export interface Manifest {
  version: 1;
  host: string;
  generated_at: string;
  /** Where profiles/ was read from, so a manifest of the wrong directory says so. */
  profiles_dir: string;
  profiles: Record<string, ProfileManifest>;
}

async function walk(dir: string, base = dir): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path, base)));
    else if (entry.isFile()) out.push(relative(base, path).split(sep).join("/"));
  }
  return out.sort();
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function policyEntry(slug: string): Promise<Record<string, unknown> | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(ROOT, "config", "auto-apply-policy.json"), "utf8"));
  } catch {
    return null;
  }
  const profiles = (raw as { profiles?: unknown })?.profiles;
  if (typeof profiles !== "object" || profiles === null) return null;
  const entry = (profiles as Record<string, unknown>)[slug];
  if (typeof entry !== "object" || entry === null) return null;
  const picked: Record<string, unknown> = {};
  for (const key of POLICY_KEYS) {
    if (key in (entry as Record<string, unknown>)) picked[key] = (entry as Record<string, unknown>)[key];
  }
  return picked;
}

async function ledgerIds(slug: string): Promise<ProfileManifest["ledger"]> {
  const path = join(SYNC_DIR, slug, "submission-ledger.json");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return null;
    return "unreadable";
  }
  try {
    const parsed = JSON.parse(text) as { entries?: unknown };
    if (!Array.isArray(parsed.entries)) return "unreadable";
    const ids = parsed.entries
      .map((e) => (typeof e === "object" && e !== null ? (e as { id?: unknown }).id : undefined))
      .filter((id): id is string => typeof id === "string")
      .sort();
    return { count: parsed.entries.length, ids };
  } catch {
    return "unreadable";
  }
}

export async function buildManifest(host = process.env.SEEKER_HOST ?? hostname()): Promise<Manifest> {
  const manifest: Manifest = {
    version: 1,
    host,
    generated_at: new Date().toISOString(),
    profiles_dir: PROFILES_DIR,
    profiles: {},
  };
  let slugs: string[] = [];
  try {
    slugs = (await readdir(PROFILES_DIR, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    slugs = [];
  }
  for (const slug of slugs) {
    const dir = join(PROFILES_DIR, slug);
    const files: Record<string, string> = {};
    for (const rel of await walk(dir)) files[rel] = await sha256(join(dir, rel));
    manifest.profiles[slug] = { files, policy: await policyEntry(slug), ledger: await ledgerIds(slug) };
  }
  return manifest;
}

export interface Drift {
  /** One line per difference, in the order found. */
  lines: string[];
  /** One line per profile saying how much was examined on each side. */
  denominators: string[];
  differences: number;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Compare two manifests. Pure, so the test can drive it without a filesystem. */
export function compareManifests(mine: Manifest, theirs: Manifest): Drift {
  const lines: string[] = [];
  const denominators: string[] = [];
  const slugs = [...new Set([...Object.keys(mine.profiles), ...Object.keys(theirs.profiles)])].sort();
  if (slugs.length === 0) {
    denominators.push(`no profiles on either side (${mine.host}: ${mine.profiles_dir}; ${theirs.host}: ${theirs.profiles_dir}). Nothing was compared.`);
  }
  for (const slug of slugs) {
    const a = mine.profiles[slug];
    const b = theirs.profiles[slug];
    if (a === undefined || b === undefined) {
      lines.push(`${slug}: profile exists only on ${a === undefined ? theirs.host : mine.host}`);
      denominators.push(`${slug}: ${a === undefined ? 0 : Object.keys(a.files).length} file(s) on ${mine.host}, ${b === undefined ? 0 : Object.keys(b.files).length} on ${theirs.host}`);
      continue;
    }
    const aFiles = Object.keys(a.files).length;
    const bFiles = Object.keys(b.files).length;
    denominators.push(
      `${slug}: ${aFiles} file(s) on ${mine.host}, ${bFiles} on ${theirs.host}` +
        (aFiles === 0 || bFiles === 0 ? " -- ZERO on one side is a missing mount or an empty profile, not agreement" : ""),
    );
    for (const rel of [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].sort()) {
      const ha = a.files[rel];
      const hb = b.files[rel];
      if (ha === undefined) lines.push(`${slug}: ${rel} only on ${theirs.host}`);
      else if (hb === undefined) lines.push(`${slug}: ${rel} only on ${mine.host}`);
      else if (ha !== hb) lines.push(`${slug}: ${rel} differs (${ha.slice(0, 12)} on ${mine.host}, ${hb.slice(0, 12)} on ${theirs.host})`);
    }
    if (a.policy === null || b.policy === null) {
      if (!(a.policy === null && b.policy === null)) {
        lines.push(`${slug}: policy entry only on ${a.policy === null ? theirs.host : mine.host}`);
      }
    } else {
      for (const key of [...new Set([...Object.keys(a.policy), ...Object.keys(b.policy)])].sort()) {
        if (!same(a.policy[key], b.policy[key])) {
          lines.push(`${slug}: policy ${key} is ${JSON.stringify(a.policy[key])} on ${mine.host} and ${JSON.stringify(b.policy[key])} on ${theirs.host}`);
        }
      }
    }
    if (a.ledger === "unreadable" || b.ledger === "unreadable") {
      if (a.ledger === "unreadable") lines.push(`${slug}: the submission ledger on ${mine.host} is UNREADABLE. Not compared, and not empty.`);
      if (b.ledger === "unreadable") lines.push(`${slug}: the submission ledger on ${theirs.host} is UNREADABLE. Not compared, and not empty.`);
    } else {
      const aIds = new Set(a.ledger?.ids ?? []);
      const bIds = new Set(b.ledger?.ids ?? []);
      const onlyA = [...aIds].filter((id) => !bIds.has(id));
      const onlyB = [...bIds].filter((id) => !aIds.has(id));
      denominators.push(`${slug}: ledger ${a.ledger === null ? "absent" : `${a.ledger.count} entr${a.ledger.count === 1 ? "y" : "ies"}`} on ${mine.host}, ${b.ledger === null ? "absent" : `${b.ledger.count} entr${b.ledger.count === 1 ? "y" : "ies"}`} on ${theirs.host}`);
      for (const id of onlyA) lines.push(`${slug}: ledger entry only on ${mine.host}: ${id}`);
      for (const id of onlyB) lines.push(`${slug}: ledger entry only on ${theirs.host}: ${id}`);
      if (onlyA.length > 0 || onlyB.length > 0) {
        lines.push(
          `${slug}: the ledgers disagree (${onlyA.length} only on ${mine.host}, ${onlyB.length} only on ${theirs.host}). ` +
            "Each host's duplicate check is blind to the other's entries until they are merged -- by union, never by copy.",
        );
      }
    }
  }
  return { lines, denominators, differences: lines.length };
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

async function readManifest(path: string): Promise<Manifest> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<Manifest>;
  if (parsed.version !== 1 || typeof parsed.profiles !== "object" || parsed.profiles === null || typeof parsed.host !== "string") {
    throw new Error(`${path} is not a drift manifest`);
  }
  return parsed as Manifest;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--manifest")) {
    const manifest = await buildManifest();
    const text = JSON.stringify(manifest, null, 2) + "\n";
    const out = flag(argv, "out");
    if (out !== undefined) {
      await writeFile(out, text, "utf8");
      const n = Object.keys(manifest.profiles).length;
      console.error(`drift-report: manifest for ${manifest.host} written to ${out} (${n} profile(s))`);
      if (n === 0) console.error(`drift-report: ZERO profiles under ${manifest.profiles_dir}. That is a missing mount or a wrong root, not a clean host.`);
    } else {
      process.stdout.write(text);
    }
    return;
  }

  const theirsPath = flag(argv, "compare");
  if (theirsPath === undefined) {
    console.error("drift-report: pass --manifest, or --compare <theirs.json> [--mine <mine.json>]");
    process.exit(2);
  }
  let theirs: Manifest;
  let mine: Manifest;
  try {
    theirs = await readManifest(theirsPath);
    const minePath = flag(argv, "mine");
    mine = minePath === undefined ? await buildManifest() : await readManifest(minePath);
  } catch (err: unknown) {
    // Could not compare is its own exit code, never 0: "no drift" over a
    // manifest that did not arrive is the shape docs/checks.md is about.
    console.error(`drift-report: could not compare: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(3);
  }
  if (theirsPath !== undefined) {
    const at = await stat(theirsPath);
    const age = (Date.now() - at.mtimeMs) / 3_600_000;
    if (age > 36) console.error(`drift-report: ${theirsPath} is ${Math.round(age)} hours old; the other host may have changed since.`);
  }

  const drift = compareManifests(mine, theirs);
  console.log(`drift-report: ${mine.host} (generated ${mine.generated_at.slice(0, 16)}) against ${theirs.host} (generated ${theirs.generated_at.slice(0, 16)})`);
  for (const line of drift.denominators) console.log(`  examined ${line}`);
  if (drift.differences === 0) {
    console.log("  no drift across the profiles above. Reported, not enforced: nothing was changed on either host.");
    return;
  }
  console.log(`  ${drift.differences} difference(s):`);
  for (const line of drift.lines) console.log(`    ${line}`);
  console.log("");
  console.log("  This tool changes nothing. To move profiles/ and config/: node scripts/deploy-pi.mjs --push-profiles");
  console.log("  or --pull-profiles, deliberately, after deciding which side is right. Ledgers are merged, never copied.");
  process.exit(1);
}

if (process.argv[1] && /drift-report\.(ts|js)$/.test(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error("drift-report failed:", err);
    process.exit(3);
  });
}

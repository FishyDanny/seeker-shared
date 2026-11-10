// Render generated cover letters to PDF through pdflatex.
//
//   npm run render-cover-letters -- --profile <slug> [<id>]
//
// Mechanical, like the resume renderer: the model writes the prose, this only
// lays it out. The operator's edits from cover-letter-edits.json are merged in
// here rather than written back to the generated file, so regenerating a letter
// never destroys what they typed.
//
// Compilation happens in a system temp directory. pdflatex drops .aux, .log and
// .out beside its output, and none of that belongs in the operator's sync tree or
// in git — only the finished PDF is copied back.
//
// `PDFLATEX` names the executable when it is not `pdflatex` on the PATH. The
// Pi's images carry no TeX, so a letter PDF there is optional
// (make-application.ts) and is rendered on the workstation instead: the pull
// (scripts/pull-applications.mjs) hands this script the pack's letter file with
//
//   --letter-file <letter.json> --out <letter.pdf>
//
// so there is one renderer, whichever side of the pack the letter is on.

import { readdir, readFile, writeFile, mkdir, mkdtemp, rm, copyFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { loadProfile, stripProfileArgs, type Profile } from "./profile.js";
import {
  buildLetterTex,
  DEFAULT_LETTER_TEMPLATE,
  LETTER_TEMPLATES,
  type LetterContent,
  type LetterTemplate,
} from "./latex.js";
import { coerceRecord, mergeLetter, readEdits, readRecord } from "./cover-letter.js";

export interface CompileResult {
  ok: boolean;
  /** pdflatex's own log, for reporting a failure rather than swallowing it. */
  log: string;
}

/**
 * Turns `<dir>/<texFile>` into `<dir>/<texFile minus .tex>.pdf`. pdflatex,
 * unless a caller hands in another (a test, which must not depend on a TeX
 * install fetching packages on its first run).
 */
export type LetterCompiler = (dir: string, texFile: string) => Promise<CompileResult>;

/**
 * Run pdflatex once over a .tex file already sitting in `dir`.
 *
 * -interaction=nonstopmode is not optional here. MiKTeX installs missing packages
 * on demand and prompts to do it; in a non-interactive run that prompt is an
 * indefinite hang, which reads as a frozen pipeline rather than a failure.
 */
const pdflatex: LetterCompiler = (dir, texFile) => {
  const command = (process.env.PDFLATEX ?? "").trim() || "pdflatex";
  return new Promise((resolve) => {
    const child = spawn(
      command,
      ["-interaction=nonstopmode", "-halt-on-error", "-file-line-error", texFile],
      { cwd: dir, windowsHide: true },
    );

    let log = "";
    child.stdout.on("data", (chunk: Buffer) => {
      log += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      log += chunk.toString();
    });
    child.on("error", (err: Error) => {
      resolve({ ok: false, log: `could not start ${command}: ${err.message}` });
    });
    child.on("close", (code: number | null) => {
      resolve({ ok: code === 0, log });
    });
  });
};

/** The lines of a pdflatex log that say what actually went wrong. */
function errorLines(log: string): string {
  const lines = log
    .split(/\r?\n/)
    .filter((l) => /^!|^.*:\d+:|^l\.\d+/.test(l))
    .slice(0, 8);
  return lines.length > 0 ? lines.join("\n  ") : log.split(/\r?\n/).slice(-8).join("\n  ");
}

/** How one letter's render ended, and in words when it did not. */
export interface LetterRender {
  ok: boolean;
  detail: string;
}

/**
 * Compile one letter in a temporary directory and hand the finished PDF to
 * `use` while it still exists. The one place a letter's TeX is written and
 * compiled, for the letters on a profile's disk and for a pack's letter file.
 *
 * On failure nothing has been handed to `use`, and `lines` is what pdflatex said
 * went wrong: a zero-byte or stale PDF passed off as success is the worst
 * outcome here, so a failure is reported with the log rather than swallowed.
 */
async function withCompiledLetter<T>(
  content: LetterContent,
  template: LetterTemplate,
  stem: string,
  compile: LetterCompiler,
  use: (pdfPath: string) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; lines: string }> {
  const work = await mkdtemp(join(tmpdir(), "seeker-cl-"));
  try {
    await writeFile(join(work, `${stem}.tex`), buildLetterTex(content, template), "utf8");
    const result = await compile(work, `${stem}.tex`);
    if (!result.ok) return { ok: false, lines: errorLines(result.log) };
    return { ok: true, value: await use(join(work, `${stem}.pdf`)) };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * Render one role's letter, with the operator's edits merged in, to
 * `cover-letters/<id>.pdf`. The one implementation, for this script and for
 * make-application.ts, which renders a single role's letter in-process.
 */
export async function renderLetterPdf(
  profile: Profile,
  id: string,
  options: { fallback?: LetterTemplate; compile?: LetterCompiler } = {},
): Promise<LetterRender> {
  const fallback = options.fallback ?? LETTER_TEMPLATES[DEFAULT_LETTER_TEMPLATE];
  const compile = options.compile ?? pdflatex;
  const record = await readRecord(profile.coverLettersDir, id);
  if (record === null) {
    console.warn(`render-cover-letters: ${id} has no readable generated letter, skipping`);
    return { ok: false, detail: "there is no readable generated letter" };
  }

  const edits = await readEdits(profile.coverLetterEditsFile);
  const merged = mergeLetter(record, edits[id]);
  const template = LETTER_TEMPLATES[merged.template] ?? fallback;

  const done = await withCompiledLetter(merged.content, template, id, compile, async (pdfPath) => {
    await mkdir(profile.coverLettersDir, { recursive: true });
    await copyFile(pdfPath, join(profile.coverLettersDir, `${id}.pdf`));
  });
  if (!done.ok) {
    console.error(`render-cover-letters: pdflatex failed for ${id}`);
    console.error(`  ${done.lines}`);
    return { ok: false, detail: done.lines.split("\n")[0]?.trim() || "pdflatex failed" };
  }
  console.log(
    `rendered ${id}.pdf using "${template.name}"${merged.edited ? " (operator-edited)" : ""}`,
  );
  return { ok: true, detail: `rendered ${id}.pdf` };
}

/**
 * Render a pack's letter file (the shape `application-pack.ts` writes: the
 * letter's fields and the template it was set in) to `outPath`. Nothing of a
 * profile is read or written; the workstation's pull has only the pack.
 */
export async function renderLetterFile(
  letterPath: string,
  outPath: string,
  options: { fallback?: LetterTemplate; compile?: LetterCompiler } = {},
): Promise<LetterRender> {
  const fallback = options.fallback ?? LETTER_TEMPLATES[DEFAULT_LETTER_TEMPLATE];
  const compile = options.compile ?? pdflatex;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(letterPath, "utf8")) as unknown;
  } catch (err: unknown) {
    return { ok: false, detail: `the letter file could not be read (${err instanceof Error ? err.message : String(err)})` };
  }
  // The pack's letter has no id of its own, and `coerceRecord` wants one.
  const record = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? coerceRecord({ id: "pack-letter", ...raw }) : null;
  if (record === null) return { ok: false, detail: "the file is not a cover letter" };

  const template = LETTER_TEMPLATES[record.template] ?? fallback;
  const done = await withCompiledLetter(record, template, "letter", compile, async (pdfPath) => {
    await mkdir(dirname(outPath), { recursive: true });
    await copyFile(pdfPath, outPath);
  });
  if (!done.ok) return { ok: false, detail: done.lines };
  return { ok: true, detail: `rendered using "${template.name}"` };
}

async function renderOne(profile: Profile, id: string, fallback: LetterTemplate): Promise<boolean> {
  return (await renderLetterPdf(profile, id, { fallback })).ok;
}

/** The value after `--flag` in argv, or undefined. */
function flagValue(flag: string): string | undefined {
  const at = process.argv.indexOf(flag);
  return at === -1 ? undefined : process.argv[at + 1];
}

/** `--letter-file <letter.json> --out <letter.pdf>`: one pack letter, no profile. */
async function renderFileMode(letterPath: string): Promise<void> {
  const outPath = flagValue("--out");
  if (outPath === undefined || outPath.startsWith("--")) {
    console.error("render-cover-letters: --letter-file needs --out <file.pdf>");
    process.exit(2);
  }
  const done = await renderLetterFile(letterPath, outPath);
  if (!done.ok) {
    console.error(`render-cover-letters: ${done.detail}`);
    process.exit(1);
  }
  console.log(`render-cover-letters: ${done.detail}`);
}

async function main(): Promise<void> {
  // A flag that is there without a value is a mistake, not a request to render everything.
  if (process.argv.includes("--letter-file")) {
    const letterFile = flagValue("--letter-file");
    if (letterFile === undefined || letterFile.startsWith("--")) {
      console.error("render-cover-letters: --letter-file needs a file. usage: render-cover-letter.ts --letter-file <letter.json> --out <letter.pdf>");
      process.exit(2);
    }
    await renderFileMode(letterFile);
    return;
  }
  const profile = await loadProfile();

  const name = process.env.LETTER_TEMPLATE ?? DEFAULT_LETTER_TEMPLATE;
  const fallback = LETTER_TEMPLATES[name];
  if (fallback === undefined) {
    console.error(
      `render-cover-letters: unknown template "${name}". ` +
        `Available: ${Object.keys(LETTER_TEMPLATES).join(", ")}`,
    );
    process.exit(1);
  }

  const only = stripProfileArgs().find((a) => !a.startsWith("--"));
  let ids: string[];
  if (only !== undefined) {
    ids = [only.replace(/\.(json|pdf|tex)$/, "")];
  } else {
    try {
      ids = (await readdir(profile.coverLettersDir))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5));
    } catch {
      ids = [];
    }
  }

  if (ids.length === 0) {
    console.log(`render-cover-letters [${profile.slug}]: no generated letters found`);
    return;
  }

  let rendered = 0;
  let failed = 0;
  for (const id of ids.sort()) {
    if (await renderOne(profile, id, fallback)) rendered += 1;
    else failed += 1;
  }

  console.log(
    `render-cover-letters [${profile.slug}]: ${rendered} letter(s) written, ${failed} failed`,
  );
  if (failed > 0) process.exit(1);
}

// Only when run as a CLI. make-application.ts imports `renderLetterPdf`, and an
// unguarded main() would render every letter on disk and could exit the
// importing process from under its model-run lock.
if (
  process.argv[1]?.endsWith("render-cover-letter.ts") === true ||
  process.argv[1]?.endsWith("render-cover-letter.js") === true
) {
  main().catch((err: unknown) => {
    console.error("render-cover-letters failed:", err);
    process.exit(1);
  });
}

// Render a resume body and a cover letter for a role that is NOT on a board
// Seeker scrapes, into any folder.
//
//   npm run render-external -- --out <folder> [--resume <body.txt>] [--letter <letter.json>]
//
// The documents are written by hand (by a person's Claude) from the Source of
// Truth, so this only lays them out: the resume through the same PDF builder the
// pipeline uses, the letter through the same LaTeX template. Nothing is written
// to sync/ and nothing is scored, so nothing here can reach the autopilot.
//
// The letter file has the shape of sync/<slug>/cover-letters/<id>.json
// (LetterContent); extra fields such as source_of_truth_blocks are ignored.

import { readFile, writeFile, mkdir, mkdtemp, rm, copyFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { buildResumePdf, DEFAULT_TEMPLATE } from "./pdf.js";
import {
  buildLetterTex,
  DEFAULT_LETTER_TEMPLATE,
  LETTER_TEMPLATES,
  type LetterContent,
} from "./latex.js";

function argOf(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function pdflatex(dir: string, texFile: string): Promise<{ ok: boolean; log: string }> {
  return new Promise((done) => {
    const child = spawn(
      "pdflatex",
      ["-interaction=nonstopmode", "-halt-on-error", "-file-line-error", texFile],
      { cwd: dir, windowsHide: true },
    );
    let log = "";
    child.stdout.on("data", (c: Buffer) => (log += c.toString()));
    child.stderr.on("data", (c: Buffer) => (log += c.toString()));
    child.on("error", (err: Error) => done({ ok: false, log: err.message }));
    child.on("close", (code: number | null) => done({ ok: code === 0, log }));
  });
}

async function main(): Promise<void> {
  const base = process.env.INIT_CWD ?? process.cwd();
  const out = argOf("--out");
  const resumeArg = argOf("--resume");
  const letterArg = argOf("--letter");
  if (out === undefined || (resumeArg === undefined && letterArg === undefined)) {
    console.error(
      "usage: npm run render-external -- --out <folder> [--resume <body.txt>] [--letter <letter.json>]",
    );
    process.exit(2);
  }
  const outDir = resolve(base, out);
  await mkdir(outDir, { recursive: true });

  if (resumeArg !== undefined) {
    const src = resolve(base, resumeArg);
    const lines = (await readFile(src, "utf8")).split(/\r?\n/);
    const pdf = buildResumePdf(lines, { template: process.env.RESUME_TEMPLATE ?? DEFAULT_TEMPLATE });
    const dest = join(outDir, `${basename(src, extname(src))}.pdf`);
    await writeFile(dest, pdf);
    console.log(`resume -> ${dest}`);
  }

  if (letterArg !== undefined) {
    const src = resolve(base, letterArg);
    const content = JSON.parse(await readFile(src, "utf8")) as LetterContent;
    const template = LETTER_TEMPLATES[process.env.LETTER_TEMPLATE ?? DEFAULT_LETTER_TEMPLATE];
    const name = basename(src, extname(src));
    const work = await mkdtemp(join(tmpdir(), "seeker-ext-"));
    try {
      await writeFile(join(work, `${name}.tex`), buildLetterTex(content, template), "utf8");
      const result = await pdflatex(work, `${name}.tex`);
      if (!result.ok) {
        console.error(`pdflatex failed:\n${result.log.split(/\r?\n/).slice(-12).join("\n")}`);
        process.exit(1);
      }
      const dest = join(outDir, `${name}.pdf`);
      await copyFile(join(work, `${name}.pdf`), dest);
      console.log(`letter -> ${dest}`);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
}

main().catch((err: unknown) => {
  console.error("render-external failed:", err);
  process.exit(1);
});

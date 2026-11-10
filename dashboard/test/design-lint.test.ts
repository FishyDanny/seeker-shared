// The design system is enforced by grep, not by memory.
//
// Each rule here is a shape that shipped: 51 uses of text-[11px] (unreadable
// at slate-400), hex colours inside className strings, brand shades that did
// not exist in the config and emitted nothing, and native window.confirm /
// window.prompt dialogs (one of which took a new password in a plain text
// box). The counts are asserted at zero. The test also asserts it found the
// component files at all, because a glob that matches nothing passes every
// zero-count rule vacuously.
//
//   npx vitest run

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) out.push(...walk(path));
    else if (/\.tsx?$/.test(name.name)) out.push(path);
  }
  return out;
}

const files = walk(SRC);
const sources = files.map((f) => ({ file: f, text: readFileSync(f, "utf8") }));
const brandShades = readFileSync(join(__dirname, "..", "tailwind.config.js"), "utf8");
const defined = new Set([...brandShades.matchAll(/^\s*(\d{2,3}): "#/gm)].map((m) => m[1]));

function offenders(pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const { file, text } of sources) {
    for (const m of text.matchAll(pattern)) hits.push(`${file.replace(SRC, "src")}: ${m[0]}`);
  }
  return hits;
}

describe("design lint", () => {
  it("found the source files", () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it("uses no arbitrary text sizes", () => {
    expect(offenders(/\btext-\[[^\]]+\]/g)).toEqual([]);
  });

  it("uses no hex colours inside a className", () => {
    const hits: string[] = [];
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/className=\{?[`"'][^`"']*#[0-9a-fA-F]{3,6}/g)) hits.push(`${file.replace(SRC, "src")}: ${m[0].slice(0, 60)}`);
    }
    expect(hits).toEqual([]);
  });

  it("uses only brand shades the config defines", () => {
    const hits: string[] = [];
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/\bbrand-(\d{2,3})\b/g)) {
        if (!defined.has(m[1])) hits.push(`${file.replace(SRC, "src")}: brand-${m[1]}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("uses no native confirm or prompt dialogs outside the dialog fallback", () => {
    const hits = offenders(/window\.(confirm|prompt)\(/g).filter((h) => !h.startsWith("src\\ui\\dialog.tsx") && !h.startsWith("src/ui/dialog.tsx"));
    expect(hits).toEqual([]);
  });

  it("does not remove the focus outline", () => {
    expect(offenders(/focus:outline-none/g)).toEqual([]);
  });
});

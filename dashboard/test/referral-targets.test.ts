// The referral list composes nothing and links to nobody.
//
// CLAUDE.md: nothing composes or sends a message to a connection, and nothing
// may be added that does. The component is read as text, so a mailto, a
// LinkedIn link, a copy button or a drafted message added later fails here
// rather than reaching the page.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(HERE, "..", "src", "components", "ReferralTargets.tsx"), "utf8");
// The header comment names what is forbidden; only the code is checked.
const code = source.replace(/^\/\/.*$/gm, "");
const todo = readFileSync(join(HERE, "..", "src", "components", "TodoView.tsx"), "utf8");

describe("the referral list", () => {
  it("has no mailto, no LinkedIn link and no link built from a person", () => {
    expect(code).not.toMatch(/mailto:/i);
    expect(code).not.toMatch(/linkedin\.com/i);
    expect(code).not.toMatch(/p\.url|\.url\b/);
  });

  it("has no copy button and no clipboard", () => {
    expect(code).not.toMatch(/clipboard/i);
    expect(code).not.toMatch(/>\s*Copy\b/);
  });

  it("links only to a role page and the launchpad", () => {
    const targets = [...code.matchAll(/linkTo\(\{\s*name:\s*"(\w+)"/g)].map((m) => m[1]);
    expect(targets.sort()).toEqual(["job", "launchpad"]);
    expect(code).not.toMatch(/href=\{?["'`]http/);
  });

  it("is wired into To do with one import and one line", () => {
    expect(todo.match(/import ReferralTargets from "\.\/ReferralTargets";/g)?.length).toBe(1);
    expect(todo.match(/<ReferralTargets profile=\{profile\} \/>/g)?.length).toBe(1);
  });
});

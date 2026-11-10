// Check a resume body that has not been installed yet, against a profile's
// Source of Truth, with every check a variant or a landed resume would face.
//
//   npm run check-resume -- --profile danny path/to/draft.txt [more.txt ...]
//
// ## Why this exists
//
// A resume variant is written by hand (or by a person's own model) and then
// copied into `profiles/<slug>/resume-variants/`. Until now the only way to
// learn it broke a guardrail was to install it and run `validate` over the whole
// profile -- after which it is already attached-able to every role. A variant
// ships to every role it is attached to, so it is the document most worth
// checking before it can be used rather than after.
//
// It reads and never writes. Findings are graded exactly as their source grades
// them: a number that is not in USER.md, an unresolved placeholder, study or
// society work under an employment heading, a headline claiming a level the
// record never held, and the landing door's quality refusals are errors;
// incomplete labels are warnings; `quality-advice.ts` is advice. The exit code
// is 1 when any error was found.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadProfile, stripProfileArgs } from "./profile.js";
import { extractNumbers } from "./sot.js";
import { loadProfileIndex } from "./scoring/profile-index.js";
import { buildSignatures, checkEntryLabels, checkPlacement } from "./guardrail8.js";
import { headlineProblem } from "./scoring/resume.js";
import { resumeQualityProblems } from "./land/resume-quality.js";
import { documentContext, resumeDocumentProblems } from "./land/document-quality.js";
import { describeAdvice, resumeAdvice } from "./quality-advice.js";

/** Same token `validate.ts` treats as an unresolved placeholder. */
const PLACEHOLDER_TOKEN = /\[[A-Z][A-Z0-9_]*\]/;

interface Finding {
  level: "error" | "warning" | "advice";
  message: string;
}

async function main(): Promise<void> {
  const profile = await loadProfile();
  const files = stripProfileArgs().filter((a) => !a.startsWith("--"));
  if (files.length === 0) {
    console.error("usage: npm run check-resume -- --profile <slug> <file.txt> [more.txt ...]");
    process.exit(2);
  }

  const sotText = await readFile(profile.sotPath, "utf8");
  const sotNumbers = extractNumbers(sotText);
  const index = await loadProfileIndex(profile.sotPath);
  const signatures = buildSignatures(index.blocks);

  let errors = 0;
  for (const file of files) {
    const path = resolve(process.env.INIT_CWD ?? process.cwd(), file);
    const text = await readFile(path, "utf8");
    const findings: Finding[] = [];

    text.split(/\r?\n/).forEach((rawLine, i) => {
      const line = rawLine.replace(/^\s*\d+[.)]\s+/, "");
      for (const value of extractNumbers(line)) {
        if (!sotNumbers.has(value)) {
          findings.push({ level: "error", message: `guardrail 5 — line ${String(i + 1)}: "${value}" is not in USER.md: ${line.trim()}` });
        }
      }
      const token = PLACEHOLDER_TOKEN.exec(rawLine);
      if (token !== null) {
        findings.push({ level: "error", message: `line ${String(i + 1)}: unresolved placeholder "${token[0]}"` });
      }
    });

    const placement = checkPlacement(text, index.blocks, signatures);
    for (const f of placement.findings) {
      findings.push({ level: f.severity, message: `guardrail 8 — line ${String(f.line)}: ${f.message}` });
    }
    for (const f of checkEntryLabels(text, index.blocks, signatures)) {
      findings.push({ level: f.severity, message: `guardrail 8 — line ${String(f.line)}: ${f.message}` });
    }

    const headline = headlineProblem(text, sotText);
    if (headline !== null) findings.push({ level: "error", message: `guardrail 6 — ${headline}` });

    for (const q of resumeQualityProblems(text, index.blocks)) {
      findings.push({ level: "error", message: `resume quality — ${q}` });
    }
    // The landing door's prose checks too (land/document-quality.ts). Missing
    // until 16 October 2026, so a draft could pass here and be refused at the
    // door: the most recent paid role, unrecorded skills, the leave-off list.
    // The draft's own line 2 stands in for the ad's title the door is given.
    const quoted = text.split(/\r?\n/)[1] ?? "";
    for (const q of resumeDocumentProblems(text, documentContext(sotText, index.blocks), quoted)) {
      findings.push({ level: "error", message: `resume quality — ${q}` });
    }
    for (const a of resumeAdvice(text)) findings.push({ level: "advice", message: describeAdvice(a) });

    const fileErrors = findings.filter((f) => f.level === "error").length;
    errors += fileErrors;
    console.log(
      `${file}: ${String(fileErrors)} error(s), ` +
        `${String(findings.filter((f) => f.level === "warning").length)} warning(s), ` +
        `${String(findings.filter((f) => f.level === "advice").length)} advice; ` +
        // Printed every time. A line the placement check could not attribute is
        // unchecked, not passing, and a low rate means it saw less than it seems.
        `placement attributed ${String(placement.attributed)} entry line(s), could not place ${String(placement.unattributed)}`,
    );
    for (const f of findings) console.log(`  ${f.level.padEnd(7)} ${f.message}`);
  }

  if (errors > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error("check-resume failed:", err);
  process.exit(1);
});

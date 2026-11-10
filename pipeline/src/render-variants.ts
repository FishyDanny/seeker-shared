// Render each pre-written resume variant to a PDF beside its source.
//
// A variant is the resume the operator attaches to a role that did not earn
// bespoke prose. It has always existed as text, which was enough when a human
// was pasting it into an application by hand. Submitting one to a job board
// needs a file, and it has to be laid out by the same engine as a tailored
// resume so an ATS cannot tell the two apart.
//
// Renders profiles/<slug>/resume-variants/<name>.txt into <name>.pdf. Purely
// mechanical, exactly like step 4: the prose is authored input bound by every
// guardrail in CLAUDE.md, and this only lays it out.
//
//   npm run render-variants -- --profile danny

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProfile, resolveSlug } from "./profile.js";
import { buildResumePdf, DEFAULT_TEMPLATE, TEMPLATES } from "./pdf.js";

async function main(): Promise<void> {
  const profile = await loadProfile(resolveSlug());

  const template = process.env.RESUME_TEMPLATE ?? DEFAULT_TEMPLATE;
  if (!(template in TEMPLATES)) {
    console.error(
      `render-variants: unknown template "${template}". Available: ${Object.keys(TEMPLATES).join(", ")}`,
    );
    process.exit(1);
  }

  let sources: string[];
  try {
    sources = (await readdir(profile.variantsDir)).filter((f) => f.endsWith(".txt"));
  } catch {
    console.log(`render-variants [${profile.slug}]: no resume-variants directory`);
    return;
  }

  if (sources.length === 0) {
    console.log(`render-variants [${profile.slug}]: no variants to render`);
    return;
  }

  let rendered = 0;
  for (const source of sources) {
    const name = source.slice(0, -4);
    const text = await readFile(join(profile.variantsDir, source), "utf8");
    const pdf = buildResumePdf(text.split(/\r?\n/), { template });
    await writeFile(join(profile.variantsDir, `${name}.pdf`), pdf);
    rendered += 1;
    console.log(`rendered ${name}.pdf`);
  }

  console.log(
    `render-variants [${profile.slug}]: ${rendered} variant(s) written using "${template}"`,
  );
}

main().catch((err: unknown) => {
  console.error("render-variants failed:", err);
  process.exit(1);
});

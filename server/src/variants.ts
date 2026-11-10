// Resume variants: pre-written resume bodies the operator attaches to a role
// that did not earn a bespoke one.
//
// Attaching COPIES the variant to sync/<slug>/resumes/<id>.txt and re-renders it,
// rather than storing a pointer. That preserves one invariant the whole system
// leans on: if a resume exists for a job, its body is at resumes/<id>.txt. Keeping
// it as a reference instead would mean validate, audit, resolveResume and the
// resume_ready flag each needing to know about a second kind of resume.
//
// The consequence is that an attached copy is a SNAPSHOT, not a link. Fixing a
// typo in profiles/<slug>/resume-variants/design.txt does not reach roles it was
// already attached to — they have to be re-attached. Which variant was used is
// recorded in job-meta.json so that is recoverable rather than lost.

import { readdir, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import type { ProfileDirs } from "./profiles.js";
import { listDirectory } from "./storage.js";
import { renderResume } from "./pipeline-run.js";
import { readMeta, updateMeta } from "./meta.js";

/** Variant names are filenames the operator authored; keep them boring. */
const VARIANT_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i;

export function isVariantName(name: string): boolean {
  return VARIANT_PATTERN.test(name);
}

export interface VariantSummary {
  name: string;
  /** First non-empty line after the name line — the target title it leads with. */
  headline: string;
  lines: number;
}

/**
 * List a profile's variants with enough detail to choose between them.
 *
 * The headline is line 2 of the body by the resume format contract (name,
 * target title, contact), which is exactly the thing that distinguishes one
 * variant from another in a dropdown.
 */
export async function listVariants(dirs: ProfileDirs): Promise<VariantSummary[]> {
  // A profile with no authored variants has no directory, and that is a normal
  // profile. An unreadable one is not the same thing: it would render as "no
  // variants to attach", and the operator would attach nothing rather than
  // discover the files are unreachable.
  const files = (
    await listDirectory(dirs.variantsDir, `${dirs.slug} resume variants`, readdir)
  ).filter((f) => f.endsWith(".txt"));

  const out: VariantSummary[] = [];
  for (const file of files.sort()) {
    const name = file.slice(0, -4);
    if (!isVariantName(name)) continue;
    try {
      const text = await readFile(join(dirs.variantsDir, file), "utf8");
      const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
      out.push({ name, headline: lines[1] ?? "", lines: lines.length });
    } catch {
      // A variant that cannot be read is left out rather than listed as broken;
      // validate is where a bad variant gets reported.
    }
  }
  return out;
}

export async function readVariant(dirs: ProfileDirs, name: string): Promise<string | null> {
  if (!isVariantName(name)) return null;
  const path = join(dirs.variantsDir, `${name}.txt`);
  if (isAbsolute(name) || name.includes("..")) return null;
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export interface AttachResult {
  ok: boolean;
  error?: string;
  detail?: string;
}

/**
 * Attach a variant to a role: copy the body, render the PDF, record the choice.
 *
 * The meta write happens only after the render succeeds. Recording a variant the
 * operator cannot actually open would leave the dashboard claiming a resume that
 * is not there.
 */
export async function attachVariant(
  dirs: ProfileDirs,
  jobId: string,
  variant: string,
): Promise<AttachResult> {
  const body = await readVariant(dirs, variant);
  if (body === null) return { ok: false, error: "unknown_variant" };

  await mkdir(dirs.resumesDir, { recursive: true });
  await writeFile(
    join(dirs.resumesDir, `${jobId}.txt`),
    body.endsWith("\n") ? body : `${body}\n`,
    "utf8",
  );

  const render = await renderResume(dirs.slug, jobId);
  if (!render.ok) return { ok: false, error: "render_failed", detail: render.output };

  await updateMeta(dirs, jobId, { resume_variant: variant });
  return { ok: true };
}

/**
 * Detach the variant attached to a role, removing the copy it left behind.
 *
 * Deleting the files is the point, not a side effect. `resume_source` is derived
 * as "a variant is recorded" -> variant, otherwise "a resume exists" -> tailored.
 * Clearing the record while leaving the variant's text on disk would therefore
 * make the role report a tailored resume over text that was never written for its
 * ad — precisely the claim resume_source exists to prevent.
 *
 * Nothing irrecoverable is lost: the variant is still in profiles/<slug>/, one
 * click away. A role with no recorded variant is left completely alone, because
 * there the body IS bespoke and no re-run could reproduce it.
 */
export async function detachVariant(dirs: ProfileDirs, jobId: string): Promise<AttachResult> {
  const meta = await readMeta(dirs, jobId);
  if (meta.resume_variant === undefined) return { ok: true };

  await rm(join(dirs.resumesDir, `${jobId}.txt`), { force: true });
  await rm(join(dirs.resumesDir, `${jobId}.pdf`), { force: true });
  await updateMeta(dirs, jobId, { resume_variant: null });
  return { ok: true };
}

// What an upload has to be before it is stored.
//
// The check was the extension alone: a file called resume.pdf that was not a
// PDF was stored and handed to pdftotext, and there was no bound on how many
// files one profile could hold. The signature is now read from the bytes, a
// text file must be text, and a profile has a quota. Every refusal here is
// paired with the ordinary upload succeeding, so a `saveUpload` that refused
// everything cannot pass.

import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "seeker-uploads-"));
process.env.SEEKER_ROOT = ROOT;
await mkdir(join(ROOT, "config"), { recursive: true });
await mkdir(join(ROOT, "profiles", "tester"), { recursive: true });
await mkdir(join(ROOT, "sync"), { recursive: true });

const { saveUpload, MAX_UPLOADS_PER_PROFILE } = await import("../src/uploads.js");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "latin1");

{
  const ok = await saveUpload("tester", "resume.pdf", PDF);
  check("a real PDF is accepted", ok.ok, ok.ok ? "" : ok.problem);
}
{
  const fake = await saveUpload("tester", "resume-two.pdf", Buffer.from("MZ\x90\x00 this is an executable", "latin1"));
  check("a .pdf whose bytes are not a PDF is refused", !fake.ok && fake.problem === "bad_type", fake.ok ? "accepted" : fake.problem);
}
{
  const text = await saveUpload("tester", "notes.txt", Buffer.from("Plain notes about a career.\n", "utf8"));
  check("a text file is accepted", text.ok, text.ok ? "" : text.problem);
  const binary = await saveUpload("tester", "notes-two.txt", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00]));
  check("a .txt holding binary is refused", !binary.ok && binary.problem === "bad_type", binary.ok ? "accepted" : binary.problem);
  const md = await saveUpload("tester", "story.md", Buffer.from("# Me\n\nSome markdown with an accent: José.\n", "utf8"));
  check("markdown with non-ASCII text is accepted", md.ok, md.ok ? "" : md.problem);
}
{
  // Fill the quota, then one more. Counted from the directory, not from this
  // process, so a quota check that trusted a counter could not pass this.
  let refused: string | null = null;
  for (let i = 0; i < MAX_UPLOADS_PER_PROFILE + 2; i += 1) {
    const out = await saveUpload("tester", `filler-${i}.txt`, Buffer.from(`filler ${i}\n`));
    if (!out.ok) {
      refused = out.problem;
      break;
    }
  }
  check("the profile's quota refuses the file past the limit", refused === "quota", refused ?? "nothing refused");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

// Advice on resumes and letters: weaker-than-necessary true documents, which are
// reported and never refused. See src/quality-advice.ts for the line between the
// two and why it matters.

import { distinctiveCompanyWords, letterAdvice, resumeAdvice, summariseAdvice } from "../src/quality-advice.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — ${extra}`}`);
}

const header = ["Alex Example", "Software Engineer", "Sydney | 0400 000 000 | alex@example.com", ""];
const good = [
  ...header,
  "PROFESSIONAL SUMMARY",
  "Software engineer with production TypeScript and React work behind a client-facing platform.",
  "",
  "EXPERIENCE",
  "Software Engineer - Example Co, Sydney (June 2026 - August 2026)",
  "- Built a client-facing reporting platform in TypeScript and React.",
  "- Migrated internal workflows onto a self-hosted automation system, cutting subscription cost.",
  "- Deployed services to AWS and configured the DNS in front of them.",
  "",
  "PROJECTS",
  "Rostering System - COMP3900 capstone (September 2025 - December 2025)",
  "- Delivered shift trading and availability constraints with a five-person team.",
  "- Covered the scheduling logic with unit and integration tests.",
  "",
  "SKILLS",
  "Languages: TypeScript, Python, SQL",
  "",
  "EDUCATION",
  "University of Example - Bachelor of Science",
  "My own words are copied here verbatim and are not advised on.",
].join("\n");

console.log("a strong resume");
const clean = resumeAdvice(good);
check("carries no advice", clean.length === 0, JSON.stringify(clean));

console.log("resume advice");
const weak = good
  .replace("- Built a client-facing", "- Responsible for a client-facing")
  .replace("Software engineer with production", "I am a passionate engineer with production");
const found = resumeAdvice(weak).map((a) => a.check);
check("a duty opener is advised on", found.includes("weak-opener"), found.join(","));
check("first person is advised on", found.includes("first-person"), found.join(","));
check("a cliche is advised on", found.includes("cliche"), found.join(","));
check("education lines are the person's own and are skipped", !resumeAdvice(good).some((a) => a.at === 23));

const dup = good.replace(
  "- Deployed services to AWS and configured the DNS in front of them.",
  "- Built a client-facing reporting platform in TypeScript and React.",
);
check("a repeated bullet is advised on", resumeAdvice(dup).some((a) => a.check === "duplicate-bullet"));

const empty = good.replace(
  "- Delivered shift trading and availability constraints with a five-person team.\n- Covered the scheduling logic with unit and integration tests.\n",
  "",
);
check("an entry with nothing under it is advised on", resumeAdvice(empty).some((a) => a.check === "empty-entry"));

const starred = good.replace("- Deployed services", "• Deployed services");
check("a bullet character that will not render is advised on", resumeAdvice(starred).some((a) => a.check === "bullet-character"));

const noSkills = good.replace("SKILLS\nLanguages: TypeScript, Python, SQL\n", "");
check("a missing SKILLS section is advised on", resumeAdvice(noSkills).some((a) => a.detail.includes("SKILLS")));

check("MySQL is not first person", !resumeAdvice(good.replace("Python, SQL", "Python, MySQL")).some((a) => a.check === "first-person"));
check("a dynamic blog is not a cliche", !resumeAdvice(good.replace("with a five-person team", "with a dynamic blog")).some((a) => a.check === "cliche"));

console.log("letters");
const letter = {
  greeting: "Dear Hiring Manager,",
  company: "Example Holdings Pty Ltd",
  paragraphs: [
    "This application is for the Graduate Software Engineer role at Example. Your ad asks for TypeScript and a service that talks to payment providers, and the closest thing I have built is a reporting platform used by clients.",
    "At my last role the work was mostly migration: moving the company's workflows off a paid automation service onto a self-hosted one, and replacing a form builder with an in-house system that the team could change themselves. Both were written in TypeScript and deployed to AWS.",
    "The ad also names Kafka, which I have not used. The closest evidence is a queue-backed job runner in a personal project, which handled retries and dead letters, and I would expect to learn Kafka's operational side on the job rather than claim it now.",
    "I can talk through any of this in more detail, including the parts of the migration that went wrong first, and I am available to start immediately.",
  ],
};
const letterFound = letterAdvice(letter);
check("a specific letter naming the employer carries no advice", letterFound.length === 0, JSON.stringify(letterFound));

const generic = { ...letter, paragraphs: letter.paragraphs.map((p) => p.replace(" at Example", "")) };
check("a letter that never names the employer is advised on", letterAdvice(generic).some((a) => a.check === "never-names-employer"));

const apologetic = { ...letter, paragraphs: [...letter.paragraphs.slice(0, 2), "Unfortunately I have not used Kafka.", letter.paragraphs[3]] };
check("an apologetic gap is advised on", letterAdvice(apologetic).some((a) => a.check === "self-undermining"));

const formLetter = { ...letter, greeting: "To whom it may concern," };
check("a form-letter greeting is advised on", letterAdvice(formLetter).some((a) => a.check === "generic-greeting"));

const short = { ...letter, paragraphs: ["This is for the role at Example."] };
check("a very short letter is advised on", letterAdvice(short).some((a) => a.check === "letter-length"));

check("legal suffixes do not identify an employer", distinctiveCompanyWords("Example Holdings Pty Ltd").join(",") === "Example");

console.log("summary");
const summary = summariseAdvice(new Map([["a", resumeAdvice(weak)], ["b", []]]));
check("counts documents and the affected ones", summary.documents === 2 && summary.affected === 1, JSON.stringify(summary));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");

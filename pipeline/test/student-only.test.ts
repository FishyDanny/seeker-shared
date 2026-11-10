// Roles for current students only, flagged for somebody whose degree is done.
//
// Every sentence below is quoted from a UNSW Connect listing served on
// 12 October 2026. The true cases are the ones the rule exists for; the false
// ones are the two it first got wrong and the recent-graduate allowances that
// 43 listings carried beside a graduation window that seemed to exclude them.

import { detectRestriction, graduationStatus, isStudentOnly } from "../src/restricted.js";
import type { GraduationStatus } from "../src/restricted.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` - ${extra}` : ""}`);
  }
}

const NOW = new Date("2026-10-13T00:00:00+11:00");
const SOT = "## Operator Profile\n\n- Work rights: Australian citizen.\n- Graduation: **December 2025.** UNSW, Bachelor of Science.\n";
const graduate = graduationStatus(SOT, NOW);
const student: GraduationStatus = graduationStatus("- Graduation: **November 2027.**", NOW);

check("a graduation month that has passed reads as graduated", graduate.graduated === true);
check("and keeps the line it was read from", graduate.line === "- Graduation: **December 2025.** UNSW, Bachelor of Science.");
check("a graduation still to come reads as not graduated", student.graduated === false);
check("no Graduation line is unknown, not graduated", graduationStatus("# USER.md\n", NOW).graduated === null);
check("a placeholder is unknown", graduationStatus("- Graduation: [GRADUATION_DATE]", NOW).graduated === null);
check(
  "the month itself has not passed until it ends",
  graduationStatus("- Graduation: October 2026", NOW).graduated === false,
);

const STUDENT_ONLY: Array<[string, string]> = [
  [
    "EY vacationer",
    "Eligibility This role requires you to: Be currently in the penultimate year of your degree (graduating in 2027). Hold Australian or New Zealand citizenship.",
  ],
  [
    "MetLife co-op",
    "Applicants must be Australian citizens or Permanent Residents, currently enrolled in a single or dual-degree majoring in Software Engineering, Computer Science.",
  ],
  [
    "Milliman intern",
    "Your Qualifications Requirement for Ideal Candidates: Currently enrolled and in the final year of a Bachelor's or Master's program in actuarial science.",
  ],
  [
    "Jemena intern programme",
    "What we look for in our interns Currently completing a Bachelor's degree or higher. Strong academic results.",
  ],
  ["tutoring", "Who You Are A current university student with strong subject knowledge in at least one area."],
  // A list with no full stops is one long sentence, and a "not" elsewhere in it
  // vetoed the whole of it (21 October 2026).
  [
    "Bloomberg internship, listed without full stops",
    "To apply for this entry level role where you’ll need: To be currently enrolled at university with a graduation date between November 2026 and December 2027 To be available for a 10 weeks summer internship from February 15, 2027 to April 23, 2027, and will be available to start full-time employment with us in 2027 or H1 of 2028 Legal authorization to work full-time in Australia and will not require visa sponsorship now or in the future Doing an undergraduate (or above) course in combined studies in Information Systems, Computer Science, Engineering, Finance, Economics or related business and STEM field, or related experience Proficiency in a programming language (but not limited to Python or SQL), as demonstrated through school projects or work experience (for Data Analytics work)",
  ],
  // Confirmed by the 14 October 2026 dry run, after the rule was narrowed.
  [
    "Adara legal intern",
    "About You You are currently studying towards a Bachelor of Laws or Juris Doctor and have a strong academic record.",
  ],
  ["City of Ryde internship", "About You You are currently studying a Bachelor of Engineering (or equivalent) and are keen to apply your learning."],
  ["Aussie Hybrid placement", "Current University Students Only Important Note This opportunity is an unpaid placement."],
  [
    "Cushman & Wakefield trainee",
    "Your CV demonstrates your passion for the property industry Currently undertaking tertiary studies in property, real estate or facilities management.",
  ],
  // Final-year only, added 16 October 2026. StoneX's was sent on 7 October.
  [
    "StoneX summer internship",
    "StoneX Financial Pty Ltd, the Australian subsidiary of StoneX Group, is offering three paid summer internships for high-performing final-year university students who are ready to gain practical experience in global financial and commodity markets.",
  ],
  ["SG Fleet internship", "Be in your final year of undergraduate study in 2027."],
  ["Anduril intern", "Approaching final year at the time of the internship."],
  // Two student years joined by "or", whose "or final" read as a way in and
  // which no year rule matched. Scored 80 for a graduate (21 October 2026).
  [
    "CSIRO Generation STEM Links (DesignStreet)",
    "Requirements\n\n· Must be an Australian citizen or permanent resident.\n\n· Must be in your penultimate or final year of an undergraduate qualification.",
  ],
  // Found beside it on the Pi, each vetoed by a "not" that negates nothing:
  // an idiom in the same sentence, and a bullet in the next section.
  [
    "Citigroup summer analyst: including but not limited to",
    "Are a penultimate or final year student pursuing an Undergraduate/Master's degree in Australia or New Zealand Are a student with strong academic record from all disciplines, including but not limited to Commerce, Finance, STEM, Actuarial & Law.",
  ],
  [
    "Freelancer internship: a negation two bullets down",
    "- Only considering students in their penultimate and final year + Tertiary Degree in Computer Science / Engineering (or related)\n\nBenefits:\n\n- This won't be a cog-in-the-machine role; you will be joining a global technology company with a meritocratic culture",
  ],
];
for (const [name, body] of STUDENT_ONLY) {
  const finding = detectRestriction(body, graduate);
  check(`${name}: flagged for a graduate`, finding !== null && isStudentOnly(finding), JSON.stringify(finding));
  check(`${name}: the evidence quotes the ad`, finding !== null && body.includes(finding.evidence.replace(/^\.\.\.|\.\.\.$/g, "")));
  check(`${name}: not flagged for a current student`, detectRestriction(body, student) === null);
  check(`${name}: not flagged when the record says nothing`, detectRestriction(body) === null);
}

const OPEN_TO_GRADUATES: Array<[string, string]> = [
  [
    "KPMG",
    "About the Graduate Program For students in their final year of study in 2026 or recently graduated and not yet in professional work.",
  ],
  [
    "TikTok",
    "Minimum Qualifications: Individuals who are completing or have recently completed a Bachelor's degree. Currently studying full time is not required.",
  ],
  [
    "Susquehanna",
    "Susquehanna is looking for students in their final year and recent graduates who are interested in using decision science.",
  ],
  [
    "a requirement and an allowance in different sentences",
    "Applicants must be currently enrolled at university. Recent graduates are also welcome to apply.",
  ],
  // The two false positives the first measurement found.
  [
    "DOUBLESTAR, which excludes students",
    "This role is for recent graduates only. Unfortunately, we're unable to accommodate current students at this time.",
  ],
  [
    "ERA Legal, which lets a degree-holder in",
    "To be considered for this role, the candidate will need: To hold, or be currently enrolled in an accredited degree in Business/Commerce.",
  ],
  // The false positives the first dry run over danny's evaluations found, on
  // 14 October 2026. Each was quoted from a scored ad.
  ["Adecco: studying as an alternative", "CA/CPA part qualified or currently studying is desirable."],
  [
    "Axiom: the customer's project",
    "About the Role Our customer is currently undertaking a major infrastructure transformation program involving the implementation of a new VMware Cloud Foundation (VCF) environment.",
  ],
  [
    "Calandra: the employer's automation",
    "Property Inspectors Pty Ltd is a building consultancy company currently undertaking significant automation of its operations.",
  ],
  [
    "ARMAGROUP: one of several kinds of applicant",
    "Whether you're returning to the workforce, currently studying law or a related discipline, or seeking a permanent part-time opportunity that fits around your commitments, this could be the perfect role for you.",
  ],
  ["AXR: a professional qualification", "Currently studying, or planning to start, CPA or CA. An accounting degree or similar qualification is desirable."],
  ["Brighten: the RTO's own students", "Provide high-quality support to prospective and current students."],
  [
    "Charterhouse: a degree, or studying for one",
    "Degree qualifications in HR, business, or a similar field (or currently studying). At least 3 years' experience in a similar role.",
  ],
  [
    "DPHI: a membership grade",
    "Essential requirements Current Student Membership or Provisional Membership of the Australian Property Institute.",
  ],
  ["Dynamic Deconstruction: could suit", "It could also suit someone currently studying, or planning to study, business management."],
  [
    "IAG: a recent degree, or the penultimate year",
    "A university degree or higher (graduated in 2024-2025) or be in your penultimate year of university with graduation expected by the end of 2026.",
  ],
  [
    "J.P. Morgan: open to penultimate-year candidates as well",
    "A degree in Engineering, Economics or Computer Science, although this role is open to penultimate year candidates.",
  ],
  [
    "Resmed: or equivalent practical experience",
    "Required Qualifications Currently undertaking a Bachelor's degree in Software Engineering, Computer Engineering, Computer Science, or a related discipline, or equivalent practical experience.",
  ],
  // Final year beside a graduate allowance, from live ads on 16 October 2026.
  ["Macquarie Technology: final year or recent graduate", "Are you a final year university student or recent graduate looking to enter the world of cloud networking and cyber?"],
  ["Green Light: recent graduate or final-year student", "Recent graduate or final-year student in Business, Marketing, Human Resources, Communications, Management, Commerce or a related discipline."],
  [
    "Colas: final year, or a recent graduate",
    "This is a fantastic opportunity for a university student in their final year of study, or a recent graduate, looking to gain practical experience in a fast-paced business environment.",
  ],
  [
    "CSIRO's requirement beside a recent-graduate allowance",
    "Must be in your penultimate or final year of an undergraduate qualification. Recent graduates are also welcome to apply.",
  ],
  [
    "Education Directorate: a condition on the evidence",
    "Evidence of your teacher registration or, if currently studying, evidence of your enrolment in an accredited initial teacher education course.",
  ],
];
for (const [name, body] of OPEN_TO_GRADUATES) {
  check(`${name}: not flagged`, detectRestriction(body, graduate) === null, JSON.stringify(detectRestriction(body, graduate)));
}

check(
  "an identity restriction still wins and is not student-only",
  ((): boolean => {
    const f = detectRestriction(
      "This is an identified position under Section 14(d) of the Anti-Discrimination Act 1977 (NSW). Be currently enrolled in a university law degree.",
      graduate,
    );
    return f !== null && !isStudentOnly(f);
  })(),
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

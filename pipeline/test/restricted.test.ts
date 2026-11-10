// The restricted-role detector, against text taken from real ads.
//
//   cd pipeline && npx tsx test/restricted.test.ts
//
// Half of these assert that something is NOT flagged, and that half is the more
// important one. Across 2188 scraped ads, 195 mention "Aboriginal and Torres
// Strait Islander" and 6 actually restrict who may apply. A detector that fired
// on the mention would hide 190-odd applicable jobs — and an over-flagged role
// is invisible, where an under-flagged one merely sits at the top of a list
// where a person can see it.

import { detectRestriction } from "../src/restricted.js";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

function flagged(body: string): boolean {
  return detectRestriction(body) !== null;
}

console.log("\nrestricted-role detector\n");

// --- genuine restrictions, verbatim from the corpus -----------------------

check(
  "ABC: open only to Aboriginal and Torres Strait Islander applicants",
  flagged(
    "This vacancy is open only to Aboriginal and Torres Strait Islander applicants, " +
      "reflecting our commitment to the ABC's Reconciliation Action Plan.",
  ),
);

check(
  "Deadly Coders: open to Aboriginal and Torres Strait Islander people only",
  flagged("WHAT WE ARE LOOKING FOR This role is open to Aboriginal and Torres Strait Islander people only."),
);

check(
  "Deadly Coders: identified position under Section 14(d)",
  flagged("This is an identified position under Section 14(d) of the Anti-Discrimination Act 1977 (NSW)."),
);

check("IPART: this is an identified role", flagged("This is an identified role."));

check(
  "a women-in-STEM programme reserved rather than encouraged",
  flagged("This programme is open only to women and non-binary applicants."),
);

// --- mentions that restrict nothing ---------------------------------------

check(
  "an ordinary encouragement is not a restriction",
  !flagged(
    "We encourage applications from Aboriginal and Torres Strait Islander people, " +
      "people with disability, and people from diverse backgrounds.",
  ),
);

check(
  "an equal-opportunity statement is not a restriction",
  !flagged("We are an equal opportunity employer and welcome applications from Indigenous Australians."),
);

check(
  "a commitment to diversity is not a restriction",
  !flagged("We are committed to diversity and inclusion, and to increasing First Nations representation."),
);

// --- restrictions that are not THIS kind ----------------------------------
//
// Both of these were flagged by the first version of the detector, against real
// ads, and both would have hidden a job the candidate can apply for.

check(
  "a work-rights restriction is not a reserved role",
  !flagged(
    "The role is open to residents or citizens of Australia only, as the client cannot " +
      "sponsor for this particular role.",
  ),
  "Expertech — Senior Product Designer",
);

check(
  "an experience requirement is not a reserved role",
  !flagged("This role is open only to candidates with experience working on Ezy-Serve."),
  "SAARTHA PTY LTD — Software Architect",
);

check(
  "a security clearance requirement is not a reserved role",
  !flagged("This position is open only to candidates who hold a current NV1 clearance."),
);

// --- the evidence is usable ------------------------------------------------

const found = detectRestriction(
  "Lots of preamble about the team and the stack and what you will learn. " +
    "This role is open to Aboriginal and Torres Strait Islander people only. " +
    "Applications close on Friday.",
);
check("a finding carries the rule that matched", found?.rule === "open-to-x-only", JSON.stringify(found));
check(
  "and quotes the sentence that restricts, not the preamble",
  typeof found?.evidence === "string" && found.evidence.includes("open to Aboriginal"),
  JSON.stringify(found?.evidence),
);

// A body with no sentence punctuation at all — common in scraped ads, and the
// case that made the first version quote the wrong text entirely.
const runOn = detectRestriction(
  "WHAT YOU WILL LEARN Full-stack web development using TypeScript React and Next js " +
    "Backend engineering with Node js REST APIs PostgreSQL WHAT WE ARE LOOKING FOR " +
    "This role is open to Aboriginal and Torres Strait Islander people only",
);
check(
  "an unpunctuated body still quotes the restricting phrase",
  typeof runOn?.evidence === "string" && runOn.evidence.includes("open to Aboriginal"),
  JSON.stringify(runOn?.evidence),
);
check(
  "and does not quote from the start of the blob",
  typeof runOn?.evidence === "string" && !runOn.evidence.startsWith("WHAT YOU WILL LEARN"),
  JSON.stringify(runOn?.evidence),
);

// --- programmes described as being for a group -----------------------------
//
// FDM Group, "Project Grace: Software Development Graduate Program", raw id
// fdm-group-australia-pty-ltd-project-grace-software-development-gradu-ebf88359.
// The detector did not mark it, the autopilot considered it three times, and
// only the pronoun question stopped it. The first sentence below is the ad's
// own words; the ones marked (constructed) are shapes the same rules are meant
// to cover and were not taken from an ad.

const grace = detectRestriction(
  "Project Grace encourages more women to explore and succeed in technology careers.",
);
check("FDM Project Grace: a programme that brings women into technology careers", grace !== null, JSON.stringify(grace));
check(
  "and the finding names the programme rule",
  grace?.rule === "programme-brings-group-into-careers",
  JSON.stringify(grace),
);

const graceRunOn = detectRestriction(
  "ABOUT THE PROGRAM Project Grace: Software Development Graduate Program Project Grace " +
    "encourages more women to explore and succeed in technology careers WHAT YOU WILL DO Build software",
);
check(
  "the same sentence inside an unpunctuated body is still found and quoted",
  typeof graceRunOn?.evidence === "string" && graceRunOn.evidence.includes("encourages more women"),
  JSON.stringify(graceRunOn?.evidence),
);

// The opening of the same ad, verbatim from the Pi's raw copy. Its other
// sentences about women -- "gives women hands on training", "a program that
// supports women" -- are the shape of the employee-network sentence below that
// must stay unflagged, so the detector is not widened to them: the ad is found
// by the sentence it does carry, and this checks the whole passage is. None of
// the (constructed) shapes further down appear in this ad, which is why they
// stay constructed.
const fdmOpening = detectRestriction(
  "Build real software. Build a career in tech one step at a time. Curious about AI and technology? " +
    "The FDM Graduate Program gives women hands on training, mentorship and real world experience. " +
    "No IT degree? No problem! We look for graduates that are passionate about technology. " +
    "Why Join FDM’s Graduate Program? Girl power: Join a program that supports women, with coaching, " +
    "mentorship, and a community that supports and empowers you every step of the way. " +
    "What is Project Grace? Named after computing pioneer Grace Hopper, Project Grace encourages more " +
    "women to explore and succeed in technology careers.",
);
check(
  "FDM: the ad's opening passage is flagged on the sentence it carries",
  fdmOpening?.rule === "programme-brings-group-into-careers" && fdmOpening.evidence.includes("encourages more women"),
  JSON.stringify(fdmOpening),
);

// The same ad, verbatim: the candidate told they will be a member of the group.
// Caught on its own so a repost without the "encourages" sentence is still found.
const graceCommunity = detectRestriction(
  "Through Project Grace, you'll be part of a supportive community of women in tech, with " +
    "opportunities to learn, connect and grow throughout your career.",
);
check(
  "FDM: you'll be part of a supportive community of women in tech",
  graceCommunity?.rule === "community-of-group",
  JSON.stringify(graceCommunity),
);

// The 28 September and 1 October 2026 reposts on Jora (raw ids
// fdm-group-project-grace-software-development-gradu-95570702 and -8e13d13a,
// and the Data Analyst programme -55b85ad7) dropped both sentences above and
// were not flagged at all. What they keep is the programme written to its
// reader as a woman: a "Why women choose FDM" section, and in the Data Analyst
// ad "Learn alongside women building technical careers together". Excerpts,
// verbatim, with the run-on headings the scrape produces.
const graceWhy = detectRestriction(
  "Where it leads: Your path can open into software development, AI engineering, automation testing, " +
    "or DevOps roles. Why women choose FDM Up to 12 weeks of practical training in FDM's Skills Lab " +
    "before your first client assignment",
);
check("FDM repost: a 'Why women choose FDM' section is the programme written to women", graceWhy?.rule === "why-group-choose", JSON.stringify(graceWhy));
const graceAlongside = detectRestriction(
  "Strong start: Begin your first day assured, capable, and ready to add value Why Women Choose FDM " +
    "Supportive community: Learn alongside women building technical careers together Career support team: " +
    "Coaching, guidance and wellbeing support throughout",
);
check("FDM Data Analyst programme: flagged", graceAlongside !== null, JSON.stringify(graceAlongside));
check(
  "and 'learn alongside women' is caught on its own, for a repost without the heading",
  detectRestriction("Supportive community: Learn alongside women building technical careers together.")?.rule === "learn-alongside-group",
);
// Their presence halves: the same words about anybody else, or a workplace.
check("'Why graduates choose FDM' names nobody's group", !flagged("Why Graduates Choose FDM Hands-on training: Up to 12 weeks in our Skills Lab."));
check("'why customers choose us' is not about the applicant", !flagged("Why customers choose us: we answer the phone."));
check(
  "working alongside women and men is a workplace, not a cohort",
  !flagged("You will work alongside women and men from more than forty countries."),
);

// The ad closes "Men are also always welcome to apply". Flagged regardless, by
// the operator's decision on 26 September 2026: the programme is built around
// a cohort of women, and that clause does not change who the cohort is.
check(
  "FDM: 'men are also always welcome to apply' does not cancel the finding",
  flagged(
    "Named after computing pioneer Grace Hopper, Project Grace encourages more women to explore and " +
      "succeed in technology careers. Men are also always welcome to apply",
  ),
);

// Maxima Group Training, First Nations Information Technology Traineeship, raw
// id maxima-group-training-first-nations-information-technology-tra-123c4725,
// verbatim. The restriction is an eligibility criterion in an unpunctuated
// list; the same ad's benefits sentence is among the negatives below.
const maxima = detectRestriction(
  "About You: To be successful in this traineeship, you’ll need: A willingness to learn, ask questions " +
    "and accept guidance and feedback Strong problem-solving skills Eligibility Criteria: Identify as " +
    "Aboriginal and/or Torres Strait Islander Strong computer knowledge including Microsoft Office Suite " +
    "IT qualification, certificate, traineeship or related study (desirable but not essential)",
);
check(
  "Maxima: an eligibility criterion to identify as Aboriginal is a restriction",
  maxima?.rule === "must-identify-as" && maxima.evidence.includes("Eligibility Criteria: Identify as"),
  JSON.stringify(maxima),
);

check(
  "(constructed) this programme is designed for women",
  flagged("This programme is designed for women looking to start a career in technology."),
);
check(
  "(constructed) a named programme that is a programme for women",
  flagged("Project Grace is a graduate programme for women entering the technology industry."),
);
check("(constructed) a women-only intake", flagged("This is a women-only intake for our 2027 graduate cohort."));
check("(constructed) for women only", flagged("The Grace stream is for women only."));
check(
  "(constructed) applicants must identify as a woman",
  flagged("Applicants must identify as a woman or non-binary person to be eligible."),
);
check(
  "(constructed) open to those who identify as Aboriginal or Torres Strait Islander",
  flagged("This position is open to candidates who identify as Aboriginal or Torres Strait Islander."),
);

// --- and the encouragement that must stay unrestricted ---------------------

check(
  "we encourage women to apply is not a restriction",
  !flagged("We encourage women to apply."),
);
check(
  "we strongly encourage women and gender-diverse people to apply is not a restriction",
  !flagged("We strongly encourage women and gender diverse people to apply for this role."),
);
check(
  "a programme that encourages women to apply is an invitation, not a reservation",
  !flagged("Our graduate program encourages women to apply for roles in technology."),
);
check(
  "an employee network in a benefits paragraph is not a restriction",
  !flagged("Our Women in Technology program supports women through mentoring and sponsorship."),
);
check(
  "a mentoring programme the employer runs is not a restriction on this role",
  !flagged("We run a mentoring program for women and offer paid parental leave."),
);
check(
  "a diversity target is not a restriction",
  !flagged("We are committed to increasing the number of women in engineering to 40% by 2028."),
);
check(
  "an invitation to apply that names a group is not a restriction",
  !flagged("We invite Aboriginal and Torres Strait Islander people to apply."),
);
check(
  "an equal-opportunity statement that encourages women is not a restriction",
  !flagged("We are an equal opportunity employer and encourage women to apply for this role."),
);
check(
  "Kinexus: a company supporting women through its own mentoring program is not a restriction",
  !flagged("Kinexus supports women in Defence through our female mentoring program and rewards referrers."),
  "Kinexus — Software Engineer",
);
check(
  "Optus: an employee network for women in a benefits list is not a restriction",
  !flagged(
    "Build meaningful connections through employee-led networks and diversity initiatives including " +
      "Culture Connect, Elevate Women, Disability Network and Express Yourself (LGBTQIA+).",
  ),
  "Optus",
);
check(
  "a women's network the employer runs is not 'you'll be part of a community of women'",
  !flagged("Our women in tech community of practice meets monthly and is open to all staff."),
);

// --- self-identification named in a diversity statement ------------------
//
// All three are verbatim from ads on the workstation, and all three were
// flagged by the first "who identify as" pattern on 26 September 2026. Each is
// an employer listing who it welcomes; none restricts who may apply.

check(
  "AEMO: welcoming those who identify as Aboriginal is not a restriction",
  !flagged(
    "We welcome people of all backgrounds, including people with disabilities and neurodivergence " +
      "and those who identify as Aboriginal and/or Torres Strait Islander.",
  ),
  "Australian Energy Market Operator — Senior Analyst",
);
check(
  "Smartgroup: welcoming people who identify as LGBTQ+ is not a restriction",
  !flagged(
    "We welcome people from diverse backgrounds to join our team, including Aboriginal and Torres Strait " +
      "Islander peoples, veterans, people with disability, people who identify as LGBTQ+, all gender " +
      "identities, and people of any socioeconomic status, age, race, national origin or ethnicity.",
  ),
  "Smartgroup Corporation — Database Analyst",
);
check(
  "Victoria's Big Build: a workforce target naming people who identify as women is not a restriction",
  !flagged(
    "We are committed to building a workforce that reflects the community we serve and encourage " +
      "applications from groups underrepresented in transport and construction, including: Women (and " +
      "people who identify as women), Aboriginal and Torres Strait Islander people, refugees and asylum " +
      "seekers, and people from disadvantaged backgrounds.",
  ),
  "Victoria's Big Build — Graduate, Data and Information Technology",
);
check(
  "Maxima: an employee-assistance line for people who identify as Aboriginal is not the restriction",
  !flagged(
    "Smart team members can enjoy a range of benefits, including a free weekly lunch, access to discounts " +
      "and perks via Smart rewards, an Employee Assistance Provider with a dedicated line for people who " +
      "identify as Aboriginal and/or Torres Strait Islander, regular wellbeing initiatives and free flu vaccinations.",
  ),
  "Maxima Group Training — First Nations Information Technology Traineeship",
);

// --- benefits and support programmes named in boilerplate ------------------
//
// Constructed on review, 26 September 2026, as the shapes a benefits paragraph
// takes. None restricts who may apply, and each was flagged: an over-flagged
// role is invisible, so these are held to the same bar as the real negatives.

check(
  "women-only networking events in a benefits list are not a restriction",
  !flagged("Benefits include access to women-only networking events, a wellbeing allowance and paid parental leave."),
);
check(
  "eligibility for a support programme on identifying as a group is not a restriction on the role",
  !flagged("You may be eligible for our support program if you identify as neurodivergent."),
);
check(
  "a mentoring programme designed for women is an employee programme, not the role",
  !flagged("Our mentoring program is designed for women in engineering."),
);

// --- degenerate input ------------------------------------------------------

check("an empty body is not a restriction", !flagged(""));
check("whitespace is not a restriction", !flagged("   \n  "));

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

// What an advertisement says about who it will screen out, read from its text.
//
// Two things measured on danny's applications up to 1 October 2026 stop an
// application before anybody reads it, and both are usually printed in the ad:
//
//   - **A stated years-of-experience requirement.** SEEK turns it into a
//     screening question ("How many years' experience do you have as a software
//     engineer?") and rejects on the answer automatically. It was named in 20 of
//     the 24 rejections whose SEEK feedback listed the questions, and of the 15
//     applications to ads stating three years or more, none got past a first
//     screen. Two years is not hopeless: Terra AI asked for "2 years of
//     professional experience" and still invited him to interview.
//   - **Instructions the autopilot cannot follow.** Lynxx's ad asked for a code
//     repository link in the cover-letter field and the word "NetworkSim", and
//     said applications without them would not be reviewed. It was rejected for
//     "not following the application instructions", out of about 800 applicants.
//
// Both detectors here are deliberately narrow, because they feed stop-only
// policy fields (`maxStatedYears`, `holdAdsWithInstructions`) and a false
// positive costs a role that was worth sending. Each returns the phrase it
// matched, so the run log can show why a role was held and a person can check.

/** A stated experience requirement, as the ad worded it. */
export interface StatedYears {
  /** The smallest number of years any requirement in the ad states. */
  years: number;
  /** The words it was read from, verbatim. */
  phrase: string;
}

/**
 * The words that, right after "N years", make it an experience requirement.
 *
 * "3+ years of commercial experience", "2 years' experience", "5+ years as a
 * full stack developer", "4+ years in software engineering", "3 years building
 * production software". Without one of these, a number of years is something
 * else: "150 years of heritage", "a 2-year max term", "3 years in a row".
 */
const REQUIREMENT_TAIL = new RegExp(
  "^(?:" +
    // "of [adjectives] experience", "experience", "exp"
    "(?:of\\s+)?(?:(?:proven|demonstrated|solid|strong|relevant|recent|direct|practical|hands-on|full-time|" +
    "non-internship|professional|commercial|industry|working|work|paid|software|technical|engineering|programming|" +
    "development|it|production|post-graduate|post-qualification|previous|prior|related|similar|combined)[\\s,]+)*" +
    "(?:experience|exp\\b)" +
    "|(?:of\\s+)?(?:commercial|professional|industry)\\b" +
    "|as\\s+an?\\s" +
    "|in\\s+(?:a\\s+|an\\s+|the\\s+)?(?:commercial|software|similar|related|professional|industry|data|it\\b|web|front|back|full|" +
    "devops|cloud|qa|testing|engineering|development|programming|analytics|a\\s+similar|a\\s+related)" +
    "|(?:building|developing|working\\s+(?:in|as|with|on)|delivering|writing|programming|designing)\\b" +
    ")",
  "i",
);

/**
 * Years of a named tool rather than of work: "3+ years' experience with React",
 * "4 years experience in Python, Django and AWS".
 *
 * Left out on purpose, the distinction `commercialYearsGate` in apply/honesty.ts
 * already draws: a profile can honestly hold four years of a language from
 * study and personal work, and the answer bank says so. What it cannot meet is
 * years in a job, which is what a bare "3+ years' experience" or "two years as
 * a developer" asks for. A tool followed by another word ("experience in
 * Software development") is a field and still counts.
 */
function isToolYears(after: string): boolean {
  const lead = after.match(/^(.*?)\b(?:experience|exp)\b/i)?.[1] ?? "";
  // "2 years of professional experience in Python" is paid work, whatever tool.
  if (/\b(?:commercial|professional|industry|paid|work|working)\b/i.test(lead)) return false;
  const rest = after.replace(/^.*?\b(?:experience|exp)\b\s*/i, "");
  if (rest === after) return false;
  if (/^(?:with|using|working with)\b/i.test(rest)) return true;
  return /^in\s+[A-Z][\w.+#-]*(?:\s*(?:,|\/|&|\(|$)|\s+(?:and|or)\s)/.test(rest);
}

/** Context just before the number that makes it history rather than a requirement. */
const HISTORY_BEFORE = /(?:over the (?:last|past)|for the (?:last|past)|for over|founded|established|in business for|celebrating|more than|nearly|almost)\s*$/i;

/**
 * The smallest years-of-experience requirement an ad states, or null.
 *
 * The smallest rather than the largest, because ads often state two -- "2+ years
 * of commercial experience" and later "5+ years leading teams (nice to have)" --
 * and this feeds a rule that can only stop an application. Stopping on the
 * larger would hold a role the ad says is open at two.
 *
 * Ranges read their lower end: "3-5 years of experience" is a three-year
 * requirement. One year or less is never returned: it is the floor for an
 * entry-level ad and screens out nobody who applied.
 */
export function statedYearsRequired(body: string): StatedYears | null {
  const text = body.replace(/\s+/g, " ");
  const pattern = /\b(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*\d{1,2}\s*\+?\s*)?(?:years?|yrs?)(?:['’]s?)?\s*(?:-\s*)?/gi;
  let best: StatedYears | null = null;
  for (const m of text.matchAll(pattern)) {
    const years = Number(m[1]);
    if (!Number.isFinite(years) || years < 2 || years > 20) continue;
    const at = m.index ?? 0;
    const before = text.slice(Math.max(0, at - 30), at);
    if (HISTORY_BEFORE.test(before)) continue;
    const after = text.slice(at + m[0].length, at + m[0].length + 80);
    if (!REQUIREMENT_TAIL.test(after)) continue;
    if (isToolYears(after)) continue;
    const phrase = (m[0] + after.split(/[.;\n]/)[0]).trim().slice(0, 120);
    if (best === null || years < best.years) best = { years, phrase };
  }
  return best;
}

/**
 * Phrases that mean the ad asks for something a form-filler cannot do.
 *
 * Each one was written against a real ad, and each requires the ad to say what
 * happens to an application that ignores it, or to set a test, because "tell us
 * why you want to work here" in a cover letter is advice and not an instruction.
 */
const INSTRUCTION_PATTERNS: RegExp[] = [
  /include the (?:word|phrase|code|keyword)\b[^.]{0,60}/i,
  /to (?:prove|show) (?:that )?you (?:have )?read[^.]{0,40}/i,
  // Not a bare "without ... will not be considered": that is usually an
  // eligibility line ("without an active clearance cannot be considered"), which
  // the scorer already treats as a requirement, not an instruction.
  /without these (?:three |two )?things[^.]{0,60}/i,
  /applications? (?:that do not|which do not|without|not) (?:include|includ|contain|have|provide|address|respond)[^.]{0,80}will not be (?:considered|reviewed|progressed|accepted)/i,
  /do not send (?:us )?a cover letter[^.]{0,60}/i,
  /in (?:the|your) cover letter[^.]{0,40}(?:answer|address|tell us about|send us|respond to|include a link)[^.]{0,40}/i,
  /(?:must|please) (?:address|respond to) (?:the|each of the|all) (?:key )?selection criteria/i,
  /read (?:this|the) (?:ad|advert|advertisement|job ad) (?:carefully|to the end|in full)[^.]{0,40}/i,
  // "To be considered, your cover letter must include a link to a short video
  // introduction" -- Blackbook AI. Only what a form fill cannot supply: a link,
  // a sample, a transcript, an answer. "Applications must include a resume and
  // cover letter" is met by every application and is not an instruction; 25 of
  // the 26 live ads saying "must include" on 16 October 2026 meant that.
  /\b(?:cover letters?|applications?|submissions?) (?:must|needs? to|are required to) (?:include|contain|have|provide)\b[^.]{0,80}\b(?:link|url|video|loom|portfolio|github|repository|repo|code samples?|writing samples?|work samples?|transcripts?|salary expectations?|answers? to|responses? to)\b/i,
];

/**
 * A request for a recorded video, made of the applicant. "Apply with your CV,
 * then email a short Loom video ... Applications without a Loom video will not
 * be considered" -- Tasman Asset Finance Studio, whose only reply was to ask for the
 * video. Read a sentence at a time and only where the sentence is about
 * applying, because "video" in an ad is mostly the job ("short-form video
 * content") or the employer's own process ("video interview", "video
 * screening"), and neither is something the applicant must send now.
 */
const VIDEO_ASK =
  /\b(?:record|send|email|share|upload|include|attach|submit|provide)\b[^.]{0,60}\b(?:video|loom)\b|\blink to (?:a|an|your) (?:short |brief )?video\b|\bvideo (?:introduction|intro|cover letter|pitch|of yourself)\b|\bloom\b/i;
const ABOUT_APPLYING = /\b(?:apply|applying|applications?|cover letter|considered|introduce yourself|introducing yourself|tell (?:us|me))\b/i;

/**
 * Applying somewhere other than SEEK. "Choose the opportunity ... then apply
 * through the relevant job posting in StoneX Careers site"; "please apply
 * through the Commission's website, not through SEEK". A Quick Apply sent to
 * such an ad reaches nobody who is reading. Not when the ad offers SEEK as
 * well ("Apply via Seek or the Solentive website"), speaks to its own staff
 * ("current employees apply through the internal careers page"), or only
 * points somewhere to read more.
 */
const APPLY_ELSEWHERE =
  /\bapply (?:(?:directly|online) )?(?:with us )?(?:via|through|on|at|using|by visiting) (?:[\w’'&.-]+ ){0,6}?(?:careers? (?:site|page|portal|website)|website|web ?site|recruitment portal)\b|\bto apply,? (?:please )?(?:visit|go to|head to)\b[^.]{0,60}\b(?:careers?|website|portal)\b/i;
const NOT_THROUGH_SEEK = /\b(?:not|rather than|instead of) (?:through |via |on |using )?(?:the )?seek\b/i;
const EITHER_OR_INTERNAL = /\bseek\b|\bor\b|\binternal\b|\bemployees?\b|\bfind out more\b|\blearn more\b/i;

function sentencesOf(body: string): string[] {
  return body
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s !== "");
}

/**
 * The instruction an ad gives that the autopilot cannot follow, or null.
 *
 * The autopilot sends the same form fill and letter to every ad. Where an ad
 * sets its own test -- a word to include, a link in the letter field, selection
 * criteria to address, a recorded video, an application made on its own site
 * -- sending without it is a rejection the employer has already announced,
 * and the Lynxx ad said so in as many words. Video and own-site instructions
 * added 16 October 2026 from Blackbook AI, Tasman Asset Finance Studio and StoneX,
 * all sent and all unwinnable on the ad's own terms. Final-year and
 * penultimate-year only is `restricted.ts`, which keeps such a role off the
 * hand-over list as well.
 */
export function applicationInstructions(body: string): string | null {
  const text = body.replace(/\s+/g, " ");
  for (const pattern of INSTRUCTION_PATTERNS) {
    const m = text.match(pattern);
    if (m !== null) return m[0].trim().slice(0, 140);
  }
  for (const sentence of sentencesOf(body)) {
    if (VIDEO_ASK.test(sentence) && ABOUT_APPLYING.test(sentence) && !/\binterview/i.test(sentence)) return sentence.slice(0, 140);
    if (APPLY_ELSEWHERE.test(sentence) && (NOT_THROUGH_SEEK.test(sentence) || !EITHER_OR_INTERNAL.test(sentence))) {
      return sentence.slice(0, 140);
    }
  }
  return null;
}

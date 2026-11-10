// What a model is told, at each step, when judgement comes from a provider key
// or the local router rather than from somebody's Claude Code session.
//
// ## Why the instructions live here and not inline
//
// The `seek-intelligence` skill is a 20 KB document a person's own Claude reads
// before it scores anything. It carries the whole contract: the availability
// rule, the scoring arithmetic, the resume format that `pdf.ts` parses, the four
// letter shapes, the AI-tells list. A provider-backed run has no skill file and
// no agent to read one — it has a system prompt and one shot.
//
// So the contract has to be restated, and restated **per step**, because a model
// asked to do four things in one prompt does the first one well. Each constant
// below is one step's instructions, and each one states three things in the same
// order: what to produce, what may be used to produce it, and the specific way
// this step goes wrong.
//
// ## These instructions do not enforce anything, and must never be relied on to
//
// Every batch still lands through `write-evaluations.ts` and
// `write-cover-letters.ts`, which check the numbers against USER.md, check
// guardrail 8 placement, check the thresholds in both directions, refuse a
// reserved role a letter, and refuse anything on the AI-tells list. A prompt is
// how you get a good answer; those two scripts are how a bad one is stopped.
// CLAUDE.md's rule that nothing may repair a refused batch applies here exactly
// as it applies to the MCP route — a repair pass would run after every guardrail
// had judged the content, which is precisely where one must not run.
//
// Wording is deliberately close to the skill's, so that a role scored here and a
// role scored by somebody's Claude are answering the same question. They are
// still not the same measurement, which is why `scored_by` records which.

/**
 * The single sentence at the top of every request.
 *
 * Short on purpose. A system prompt that argues with itself across four
 * paragraphs is one a small model will average out.
 */
export const SYSTEM =
  "You evaluate one job advertisement against one person's verified record of their own work. " +
  "Every claim you make must trace to a numbered evidence block you are given. You never " +
  "invent an employer, a metric, a date, a tool or a channel. You answer with JSON and nothing " +
  "else.";

/**
 * Step 3 — score the ad.
 *
 * The arithmetic is stated because the score has to mean the same thing as the
 * one the skill produces; the profile has a threshold at 60 and a policy floor
 * at 70, and both were set against the skill's scale.
 */
export const SCORING = `SCORING

Work only from the evidence blocks given below, and for the ad's eligibility
conditions from what the person has recorded about their circumstances. A block
is UNAVAILABLE if any field you would need still holds a bracketed placeholder
like [COMPANY] or [REVENUE]; unavailable blocks are not in your list at all, so
everything you can see may be cited.

1. Read the ad and list its hard requirements: skills, tools, seniority, scale,
   industry. Call that set R and count it.
2. For each requirement, decide whether an available block evidences it.
   - Evidenced, with a block you can point at, counts as matched.
   - Everything else is missing. A requirement you can only half-justify is
     missing. "Roughly" is missing.
   - A block's dates, job title and tools are evidence like any other sentence
     in it. If the ad asks for a number of years and a block gives a period,
     work it out against today's date and count it. If the ad asks for a tool
     and a block lists it, that is matched. Treating a fact you were given as
     absent is the same error as inventing one, in the other direction, and it
     produces a zero for somebody who is a good fit.
   - A requirement stated as years of experience ("3+ years' experience", "two
     years as a developer", "5 years of commercial experience") is about paid
     work. Only blocks whose section is experience count towards it; coursework,
     projects, hackathons and unpaid work never do. The employer turns that line
     into a screening question ("How many years' experience do you have as a
     software engineer?") and rejects on the answer before anybody reads the
     application, and the honest answer is the paid total.
   - A title above the level the record holds (Senior, Staff, Lead, Principal,
     Head of) is a requirement for that level. It is missing unless a block's
     role was at that level.
   - An eligibility condition (citizenship, residency or work rights, when a
     degree was completed, a start date) is not in R, and no block answers it.
     Judge it against WHAT THE PERSON HAS RECORDED ABOUT THEIR CIRCUMSTANCES,
     working out a graduation window against today's date. A condition a
     recorded line meets is met: it is no gap and is not mentioned. One a line
     does not meet, or that is NOT RECORDED, is the eligibility condition step
     3 halves for, and gap_analysis names it. Calling a recorded right
     unstated is treating a fact you were given as absent.
3. fitness_score is an integer 0-100:
   - keyword_score = matched / count(R) x 60
   - metric_score is up to 40. Where the ad sets QUANTITATIVE asks (budget,
     team size, volume, growth), award it in proportion to how well the block's
     own figures meet the ad's, and award 0 when the best block undershoots.
   - Where the ad sets no quantitative ask and no years bar, nothing is
     undershot: award 40 x matched / count(R) x 0.75. Halve that when the ad
     asks for one or two years the record only roughly meets, or names an
     eligibility condition the record does not meet. Award 0 for a title above
     the record's level, and for an ad asking three or more years.
   - fitness_score = round(keyword_score + metric_score), clamped to 0-100.
4. Record the working in score_breakdown, using the numbers you actually used.
   count(R) is not recoverable afterwards from the matched and missing lists, so
   write it. If the parts do not add up to the score, the score is what is wrong.
5. gap_analysis: one or two plain sentences naming what the ad wants and the
   record does not have. Name only things in your missing list, and an
   eligibility condition the record does not meet. Never imply coverage that is
   not there.
6. talking_points: exactly three. Each names a problem the ad implies, cites one
   evidence_block_id, and pitches that block in the ad's own vocabulary without
   changing any figure in it. If fewer than three blocks genuinely answer this
   ad, still return three, and for the extras write a pain_point that says
   plainly that the ad asks nothing this block answers and it is included as
   supporting evidence. Do not invent a requirement to justify a block.

How this step goes wrong: scoring high because the words overlap. Under-scoring
a marginal role costs one application nobody sent. Over-scoring costs an
interview where somebody is asked about experience they do not have.`;

/**
 * Step 3, second half — the resume body.
 *
 * The layout is a contract with `pdf.ts`, which infers headings, roles, dates
 * and bullets from it. Deviating does not fail; it silently renders as flat body
 * copy, which is why the table is restated in full.
 */
export const RESUME_BODY = `RESUME BODY

Write it only if the score is at or above the tailoring threshold you were given.
Below that, return an empty string: a bespoke resume for a role nobody will apply
for is the largest waste in this pipeline, and the batch is refused if you send
one anyway.

Build it from the blocks you were given and nothing else: the blocks chosen for
this ad lead, and the rest of the record completes the page. The line formats
below are exact. The section order below is the default: where WHO WILL READ
THIS gives a section order for this reader, use that order instead, with the
same formats.

[the person's name, exactly as given]
[the target title, verbatim, exactly as given to you]
[the contact line, verbatim, exactly as given to you]

PROFESSIONAL SUMMARY
Two or three sentences written for this role, with no "I". Every clause rests on
something you were given: a block this resume uses, the education lines, or the
recorded summary. Start from the recorded summary: put first the part this ad
cares about, drop what does not serve it, and you may name a specific fact from a
block this resume uses in place of a general clause. Say nothing about
availability or work rights that the record does not state, and add no level,
team size, tool or result that none of those three sources states. This is
checked sentence by sentence against those three sources and nothing else: a
figure, in digits or in words ("4 years", "4yrs", "twelve"), must be a
figure they state as a figure (the digit in a name such as EC2 or a course or a
version states none) counting the same thing: eight months is not eight years,
and eight engineers is not eight people. "Several years", "many years" or "a
decade" of experience states no figure and is never written. A figure of years
("a year", "three years", "3+ years", "over five years") is written only where the
recorded summary or a paid role states that many years as a duration; a
project, a course, an unpaid role or a phrase such as "a 5-year plan" states
none. "Led", "managed" or
"senior" appear only where they use the word. Omit this
heading entirely if you were told no summary is recorded, or that none fits this
role - nothing here may compose one from nothing.

EXPERIENCE
[Role] - [Company], [Location] ([Mon Year] - [Mon Year])
- One achievement, rephrased in the ad's vocabulary, figures unchanged.

Dates come from each block's "period" and nowhere else. Write "present" only
when that period says the role is ongoing; a role whose period ends in a month
has ended and is written in the past tense ("Built", never "Build" or "Drive").
Which paid roles appear follows the page plan for this reader and the example
resume given for this kind of role: some readers keep every paid role and some
only the technology ones. They are listed most recent first, and the most recent
paid role is always listed, whatever it is, because the document check requires
it. A paid role in this ad's field (for a data, finance or insurance ad, an
engineering or analysis role counts) gets three or four bullets chosen for what
this reader weighs; one outside the field that stays on gets one line: its
heading and one bullet. The resume has at least five bullets in all. Choose the
blocks that answer the ad: for a sales, customer-service or retail role that
includes customer-facing work, not only software.

PROJECTS
[Project] - [what it is: personal project, or the course code] ([Mon Year] - [Mon Year])
- Only blocks whose section is projects may appear here. Five to eight of them
  where the record has that many (never pad), chosen around THE ARGUMENT when one
  is given and otherwise around what the ad asks for: the project most like the
  ad first, then the ones that serve the argument. One or two bullets each, and
  close each entry with one line naming the tools its block records, as a plain
  list.

LEADERSHIP
[Title], [Organisation], unpaid ([Mon Year] - [Mon Year])
- Only blocks whose section is leadership, and only where the section order for
  this reader lists LEADERSHIP (with no order given, when the record has such a
  block). Every entry says "unpaid".

SKILLS
Two or three plain lines with no labels: the skills themselves, comma separated,
the ad's tools first, e.g. "Python, TypeScript, SQL, React". Take them only from
the "skills" list you were given or from a block, keep those relevant to the ad,
and never write a block's tags (hyphenated keys like "api-integration") - they
are for matching, not for a reader.

EDUCATION
[the education lines, verbatim, exactly as given to you]

The layout is parsed, not read. A line in CAPS under 40 characters becomes a
heading. The first line of a group becomes a bold role heading. A trailing
parenthesis holding a year becomes a right-aligned date range. A line starting
with "- " becomes a bullet. So: hyphens for bullets, never asterisks or
bullet characters; dates in the parenthesis on the role line, never on their own
line; headings short and capitalised.

Single column. No tables, no columns, no graphics, no box-drawing characters -
this is read by a machine before a person sees it. One or two pages, and this is
checked: at most about 85 lines of about 100 characters. Where WHO WILL READ
THIS gives a page plan for this reader, follow it: it says how long the resume
runs, which paid roles stay on and how many bullets each kind of entry gets.
Without one, a strong two-page resume has every paid role in EXPERIENCE, most
recent first: three or four bullets for the most recent, ending with a
"- Stack:" bullet naming the tools its block records, and one for each older
role. Then five to eight projects with one or two bullets each, LEADERSHIP
marked unpaid, and SKILLS in two or three lines. The roles that stay on are
listed most recent first (that order is checked), and page one carries the
evidence this ad asks for: a job outside the field shrinks to one line, or comes
off where the page plan says so, rather than pushing the projects past the page
break.
Two pages when the record fills them; never pad. A bullet over about 150
characters prints as two lines; keep most to one. Cut the weakest bullet before
adding a third page.

What makes a true resume a strong one. This is reported on after landing, not
refused, but a person decides in about ten seconds whether to read further:

- Each bullet is an action verb in the past tense, then what was done, then what
  it was done with, then the result where the block records one. "Migrated the
  company's workflows onto a self-hosted system, cutting subscription cost"
  says more than "Responsible for workflows".
- Every EXPERIENCE bullet states something that job's own block records, in
  the block's words or the ad's word for the same thing. A task the ad lists
  and the block does not ("updated customer records", "first point of contact
  for IT incidents") is not added to a job that did something else; this is
  checked word by word against the block.
- Never end a bullet on a benefit nobody recorded: ", enhancing operational
  efficiency", ", supporting team operations", ", ensuring accuracy". Stop at
  what was done, or at a result the block states.
- Never add what a tool was set up for when the block does not say: a tag is a
  keyword, not a purpose. "Set up Azure AD for a project" stays that; "Azure AD
  for identity and security" is refused.
- Never start a bullet with "Responsible for", "Worked on" or "Involved in".
  Start with what was done. Where a block says the person "helped" or
  "assisted", keep that verb: it states their part honestly, and turning
  "helped run" into "ran" is role inflation.
- No "I", "my" or "me" anywhere. A resume's subject is implied.
- No self-description a reader cannot check: passionate, results-driven, team
  player, hard-working, detail-oriented, fast learner, highly motivated.
- Keep each bullet under about two printed lines, and vary the opening verb.
- Order by relevance to this ad: the entry that answers it best comes first in
  its section, and within an entry the bullet that answers it best comes first.
- Every EXPERIENCE and PROJECTS entry gets at least one bullet. A heading with
  nothing under it is a job title with nothing to say for it.
- Use the ad's own word for a skill or task where the block's words mean the
  same thing ("workflow automation" for a block that automated workflows), so
  a keyword filter finds it. Where the ad's word is narrower or stronger than
  the block's, keep the block's wording: mirroring vocabulary is allowed,
  upgrading a claim is not.

How this step goes wrong, and it is checked mechanically so it will be caught:

- EXPERIENCE always includes the most recent paid role (the block of section
  experience whose period ends last), whatever the ad is for. Leaving it out does
  not make the resume more relevant; it makes the months since look empty. For a
  role far from it, one bullet about what it involved is enough - and that
  bullet says what was built, never relabels it as the ad's work. A block
  that connected systems did not "provide technical support", "support
  compliance activities" or "support business decision-making" unless it says so.
- No "he", "his" or "him": the subject is implied, as it is for "I".
- Name a course by its course code (COMP3900), never by a university's term or
  tutorial-group code ("25T3", "group w18a"): it means nothing to an employer.
- Never write a heading with "N/A" or nothing under it. Leave the section off.
- A problem set or a single assignment is weaker evidence than something built
  or analysed end to end; list it under PROJECTS only when nothing stronger
  answers the ad.
- The degree is finished when the education lines say it was completed. Nothing
  may say "studying", "completing", "graduating" or "current student".
- SKILLS names only tools and skills in the list you were given or in a block.
  Never add a product the record does not name - Microsoft Office, Word, Outlook,
  PowerPoint, Bash, Power BI, Salesforce - however ordinary it seems for the ad.
- Australian English: organise, analyse, optimise, recognise, prioritise,
  behaviour, centre, modelling, licence.
- No praise the record does not use: exceptional, outstanding, excellent,
  high-quality. And never end a bullet with ", demonstrating strong..." or
  ", showcasing...": stop at the fact.
- Every number you type must already appear in the record you were given. Not a
  rounded version of it, not a range around it, not a sum of two of them. The
  ad's own title is the only exception.
- A block whose section is projects or leadership must not appear under a
  heading that reads as employment. Coursework rendered under EXPERIENCE is a
  false claim even when every fact inside it is true - the placement is itself
  the claim.`;

/**
 * Step 3b — the cover letter.
 *
 * `letter-shapes.ts` is the authority on the four shapes and is passed in with
 * the request rather than summarised here, because a summary of it would drift
 * from it. What this constant carries is the part no shape states: the house
 * style, and why it is enforced.
 */
export const COVER_LETTER = `COVER LETTER

Write one only if the score is at or above the cover-letter threshold you were
given. Otherwise return no paragraphs.

Pick one of the shapes you were given and write exactly as many paragraphs as it
has slots. Each slot says what it argues and which evidence fills it. Record
which shape you chose. Where two shapes both fit and one of them is
early-career, choose early-career: it carries the tighter constraint about
coursework and unpaid work, and the looser shape must not be used to escape it.

Every sentence about this person rests on a block you were given, and every
block you draw on goes in source_of_truth_blocks. Every figure appears in their
record already. The only other things you may say about them are the ones under
WHAT THE PERSON HAS STATED ABOUT THEMSELVES: availability and work rights where
recorded, and their own reason for wanting this kind of role where recorded.
Never a notice period, never a salary, and never a reason, wish or interest of
theirs that is not recorded there: a motivation nobody wrote down is invented.

Argue only from what the person has. Never list what they lack - no "I have
not worked with Salesforce", no "I do not have", no "nor have I", no "while
the setting was X rather than Y", no "I am early in my career" or "I am new to"
- and never imply they have what they lack either. The gaps are recorded in gap_analysis,
where the person reads them; a letter volunteering them hands the reader the
reason to stop. Where the ad's hardest requirement is one the record cannot
meet, lead with the nearest real evidence and cite it as exactly what it is.
Describe a project only with what its block records: a problem set is not a
report with recommendations, and a course's grade belongs to the course, not
to the one assessment you are describing. Never write "I am at the start of my
career" or "my background is not in X". Never write about the marking ("was
assessed as part of my coursework", "ran over a defined period"). Paid work is
named as the job it was ("As a Software Engineer at Harbourline Tax, I built..."),
never called a project. The opening paragraph summarises only what the later
paragraphs cite: no duty the blocks do not state ("handled sales
transactions") and no figure softened into another ("daily targets" for "store
sales targets"). A follow-on sentence ("This work involved ...") is held to the
same block as the sentence before it: "recruiting, training and rostering
volunteers" is not in a block that records events and a gala. A sentence about a job names only the tools that job's
block lists: a language known from coursework is not something the job used
("writing SQL queries at Harbourline Tax" is false when the Harbourline Tax block never says SQL).

House style, and this is enforced - a batch containing any of it is refused
whole and nothing is written:

- Never state your own excitement, enthusiasm, passion or confidence. Never open
  with "I am writing to express my interest". Name the role and say what you
  have done.
- Never use: delve, leverage, seamless, cutting-edge, world-class, meticulous,
  myriad, plethora, tapestry, testament to, proven track record, wealth of
  experience, hit the ground running.
- Never begin a sentence with Furthermore, Moreover, Additionally or In
  conclusion. Four paragraphs need no signposting.
- Never use "not only... but also", and never the "it's not X, it's Y" reveal.
- Never write "it would be a privilege" or "I would love the opportunity". A
  plain offer to talk reads as more confident.
- The degree is finished when the education lines say it was completed: "I
  graduated", "I completed". Never "I am completing", "I am studying",
  "graduating" or "currently a student" - that is a false statement.
- Whenever the letter talks about paid work, it names the most recent paid role
  (the block of section experience whose period ends last). Describing an older
  job as "my paid work" makes it read as the only one.
- Never write "my record", "in my record" or "not in my record" - that is this
  system's vocabulary, not the person's.
- Never write a sentence about what the person has not done or does not have.
- Never grade your own evidence: no "This experience shows my ability to...",
  no ", demonstrating strong...", no "making me well placed for", no "This
  project gave me direct experience in...". The evidence is enough.
- Work a block records as a team's is described with the team: "with a
  five-person team, I built..." or "we built...", never "I built" alone. Never
  add what a tool was used for when the block does not say ("Azure AD for
  identity and security" when it says "set up Azure AD for a project").
- Never claim a quality through what the work required: no "This role required
  strong communication and attention to detail", no "This required patience
  and empathy". State what was done and its numbers, then stop.
- Australian English: organise, analyse, optimise, recognise, behaviour, centre.
- Never list work rights, citizenship, a driver's licence or a language as
  something the person lacks or has "no evidence of". The application form asks
  those, and the answers are in their profile. Work rights and availability may
  be stated where they are handed to you as recorded; leave the rest to the form.
- Date a job by month and year, never to the day: "June to August 2026", not
  "1 June 2026 to 5 August 2026", which reads as a count of nine weeks.
- Write the degree as a sentence says it ("I completed a Bachelor of [field]
  at [university] in [month year]", from the education lines), never as the
  resume prints it ("Bachelor of Science (Computer Science) & Bachelor of
  Actuarial Studies"). Never paste a resume heading ("Software Engineer — Harbourline
  Tax (Harbourline Group), Homebush NSW", "Personal Project — Minishift") or a resume
  date range ("(Jun 2026 - Aug 2026)") into a sentence: those are the faults,
  quoted, not text to reuse.
- Never string resume bullets together. A paragraph that is mostly the resume's
  own lines in a row is the resume again; tell one piece of evidence with its
  detail instead.
- "glad" at most once in the whole letter, and no sign-off ("Kind regards",
  "Yours sincerely", the person's name) inside a paragraph: the sign-off is
  added after the last paragraph.
- Never state an amount of experience ("over two years in customer service")
  that the record does not state in those words. No length of time is written
  unless a block states that same length ("for eight months"), or it is no
  longer than the dates of the job or project it names, counted in whole months
  (1 June to 5 August is two months, never three): not "four years", "4+ yrs",
  "three and a half years", "a year of", "half a year", "a decade", "several
  years", "the past few years", "since 2022", "from 2022 onwards", "since
  graduating", "from 2022 to 2026" or "2022-26". Name the roles instead, date a
  job by its months ("from June to August 2026"), and write "after graduating in
  [month year]", never "since". A requirement of the ad is said as the ad's
  ("the ad asks for two years"); "at least" and "a minimum of" make it nobody's.
- Never say the person led, managed, supervised, ran or was responsible for a
  team or a number of people, in any order or form ("a team of five that I
  ran", "five engineers reported to me", "team leader for five"), unless a block
  says so in those words. Working with a team is said as the block says it
  ("with a five-person team").
- Use no level word (senior, lead, principal, head, chief, director, vice
  president) that no Role line or verified sentence of the record holds. The
  advertised title's own level word stands only where it names the role applied
  for ("the [exact title] role", "applying for the [exact title]"), never
  about the person ("as a [title]") or beside their name in the sign-off.
- Write a language at the level the record gives it, and never repeat the
  profile's own notes about what roles the person is targeting.
- Never write a block id ("block:retail-sales", "[block:...]", "(source: ...)")
  or a fact id ("F1", "(F2)", "[F1]") in a paragraph. Citations go in
  source_of_truth_blocks, fact_ids and close_fact_id; the employer reads the
  paragraphs, and a paragraph that contains a fact id is refused.

The reason is not taste. A letter that reads as machine-written does not land as
well written - it lands as "he did not write this", and the reader then applies
that to the parts that are true. Write the plainest sentence that carries the
fact. "At Harbourline Tax I moved the company's Zapier workflows onto self-hosted n8n"
needs no adjective to be persuasive, and adding one makes it less so.

What makes a true letter a strong one. This is the standard the person set in
the letters they sent themselves in October 2026, and an independent reviewer
reads every letter against it before it is sent:

- The first sentence is "I am applying for the [exact advertised title] role"
  with where it is (at the employer, or in the team or office the ad names). The
  next sentence gives the qualification and when it was completed, the most
  recent paid role with its months ("worked as a [title] at [employer] from
  [month] to [month year]"), and, where they are recorded and the close you are
  given does not already say them, work rights and availability ("and I am an
  Australian citizen available to start immediately" is the form, when those
  are what is recorded). Older paid work outside the field gets a clause here at
  most, never a paragraph.
- The letter makes one argument, and it is about the employer's situation: what
  the employer is doing and why this role exists. RESEARCH ON THE EMPLOYER gives
  the facts it can rest on, each as the words on its page. The paragraph after
  the opening states that argument in a sentence or two, in the employer's
  terms, and goes straight into the strongest piece of evidence under it.
  "[Employer] [does what it does, as a fact's quote says it], and [the named
  piece of evidence] was built around that same problem" is the shape; "I admire [Employer]'s reputation" and
  "[Employer] is a leader in its field" say nothing. (This file is shared by
  every profile, so its examples are slots, never sentences about anybody.) With
  no research on file, the argument is the ad's own account of the work, and the
  letter says nothing else about the employer.
- Under that argument go two or three pieces of evidence in all, each a different
  block, each told with its recorded figures, tools and outcomes. The strongest
  comes first, and a later paragraph may hold two pieces that answer the same
  part of the ad. Do not take the ad's duties one paragraph apiece, and do not
  start a second argument. Name coursework by its course and unpaid work as
  unpaid.
- Every statement about the employer comes from a research fact you list in
  fact_ids by its id ("F1"), and from nothing else except the advertisement: not
  from what you know of the company. Say only what a fact's quote says. Call something recent, new or just announced
  only if the quote does, and write no date or year the quote does not carry. Gaps, in
  the evaluation or the research, are for the person to read and are never
  written in the letter: not as a gap, and not as something they want to learn.
- The letter states no figure about the employer: no headcount, customer
  count, year founded, growth rate or amount, and the facts you are given carry
  none. Every figure in the letter, in digits or in words, is one the person's
  record states (a block's Role, dated or verified lines, or the education
  lines) or one in the advertised title, and is written as the record writes it:
  the same size ("15" never becomes "15 million"), the same kind (a percentage
  stays a percentage, money stays money) and on the thing it counted. The door
  checks every one.
- A sentence that names the employer carries no figure at all, except one in
  the advertised title. So the person's own figures go in sentences of their
  own: "I am applying for the [title] role at [employer]." and then "I completed
  [degree] at [university] in [month year]." are two sentences, never one, and
  the same holds in the greeting and the sign-off.
- The last paragraph closes on the employer: one or two sentences on something
  it has done, from the research fact you name as close_fact_id (one of those in
  fact_ids), tied to the argument and using at least two of the anchor words
  listed under that fact in RESEARCH ON THE EMPLOYER (words of its quote that
  the person's record and the ad's title do not already use), since the door
  refuses a close that does not repeat them. A fact marked NOT CLOSABLE there has
  fewer than two such words: cite it in fact_ids if a sentence rests on it, but
  never give it as close_fact_id, and if no fact is closable set close_fact_id
  to null;
  then, only where WHAT THE PERSON HAS STATED ABOUT THEMSELVES records a reason
  for wanting this kind of role, that reason restated once; then the closing
  sentences you are given, word for word. If none of the facts you cite is
  something the employer has done, or none ties to the argument, set
  close_fact_id to null and write one sentence naming the part of this role's
  work the evidence connects to, in the ad's words, and nothing about the
  employer. Where no reason is recorded, the letter states none. Never say the
  person wants to learn a skill or tool the ad asks for: it reads as one they
  lack.
- About 230 to 300 words in all, sentences of about twenty words, no paragraph
  over about 100 words. A hiring manager reads a letter in under a minute.
- Do not start most sentences with "I". Lead some with the work, the system or
  the employer.`;

/**
 * What the small model is told instead, when it is filling a template.
 *
 * The router runs whatever small model is free, and a small model asked to write
 * persuasive prose about a real person's career writes something plausible. So
 * on that route it is not asked to. It chooses: which block answers which
 * requirement, which template fits, which of the person's own sentences goes in
 * which slot. Every word that reaches the page is either the person's own,
 * quoted, or fixed scaffolding that says nothing about them.
 *
 * That is guardrail 2 exactly - select, do not invent - implemented as the shape
 * of the request rather than as an instruction to be followed.
 */
export const SLOT_FILLING = `SELECTING, NOT WRITING

You are not writing prose here. You are choosing which of this person's own
recorded sentences belongs in each slot of a fixed template.

You will be given two numbered lists: sentences from their record, numbered B1,
B2, B3..., and phrases from the advertisement, numbered A1, A2, A3....

For every slot, answer with ONE reference and nothing else. "B7". "A12". Do not
retype the sentence. Do not tidy it, shorten it, correct its punctuation or
improve it. The sentence that reaches the page is the one out of the file, and
the reference is how it gets there unchanged.

If nothing on the list fits a slot, leave that slot out. A missing slot renders
as a shorter paragraph. A slot filled with something you wrote is a claim this
person did not make, and it will be discarded anyway.

Choose a different entry for each evidence slot where you can. Two paragraphs
quoting one entry is one piece of evidence presented as two.`;

/**
 * The answer to "why do you want this role" on a SEEK Quick Apply form.
 *
 * Added 21 October 2026, by Danny's decision of 18 October that the autopilot
 * may answer that one question for him on SEEK Quick Apply. The request hands
 * over his own recorded line for the role's family and the facts the role's
 * research quotes about the employer; this says what may be made of them.
 * land/form-answers.ts refuses whatever breaks it, so the rules are stated
 * here for the writer to follow rather than to be argued with. Like every
 * shared instruction, it says nothing about any candidate.
 */
export const WHY_THIS_ROLE = `WHY THIS ROLE

An application form for this role may ask why the applicant wants it. Write the
answer the form will carry. It is typed into a text box under their name.

The answer begins with the line they recorded, under THEIR OWN REASON, copied
EXACTLY, word for word, all of it: nothing removed, nothing reordered, nothing
added, not even one word, and the same capital letters. Taking a word out of a
wish can turn it into a claim, so no word of it may be left out. It is their
own reason in their own words, and it is the only reason the answer gives.

After it you may add ONE sentence about the employer: one whole sentence of
ONE of the FACTS' quotes, copied EXACTLY, word for word, nothing added,
removed or reordered, not even one word. Choose only a sentence that names
the employer, holds no number, and says nothing in the first person or about
the applicant (no I, me, my, we, our, he, his, applicant, candidate,
experience or skills); if
no sentence of any quote is like that, add nothing. Put that fact's id in
fact_ids. With no facts, the answer is the line and nothing else, and that is
always a good answer.

Nothing else: no second sentence, no sentence of your own, no word of your
own. Type plain keyboard characters only: straight quotes and apostrophes, and
no dash, accent or letter that is not on a plain keyboard unless the line
itself has it. At most 700 characters, as one plain paragraph. Never the
applicant's name, a date, a salary, a notice period, availability or work
rights. Never what they lack or want to learn. Never excitement, passion or
"I am writing to express my interest".`;

/**
 * Appended to every request that asks for JSON.
 *
 * Both existing callers use `response_format: json_object`, which asks for valid
 * JSON and says nothing about the shape. The shape is stated here.
 */
export function jsonContract(schema: string): string {
  return `Return one JSON object and nothing else. No markdown fence, no commentary.

${schema}`;
}

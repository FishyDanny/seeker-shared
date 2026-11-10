# Applications to companies not on SEEK: pasted JD to resume and cover letter

Danny pastes a job description (JD) for a company Seeker does not scrape. Claude
produces a tailored resume and cover letter and files them in a folder named
after the company. If the application progresses, Danny comes back and asks for
interview prep. A copy of this file may also be kept in the applications folder
(`<your-vault>/Applications/EXTERNAL_JD_WORKFLOW.md`); if you keep one, edit both
together.

## Output location

`<your-vault>/Applications/<Company>/`

- Folder name is the company name as the company writes it (`Canva`, not
  `Canva Pty Ltd`). Check first whether the folder already exists and reuse it.
- Files, named so they can be attached as they are:
  - `<Name>-<Role>-<Company>.pdf` (resume)
  - `<Name>-Cover-Letter-<Role>-<Company>.pdf`
  - the same two as `.txt` and `.json` (the editable sources the PDFs came from)
  - `JD.txt` (the pasted advertisement, verbatim)
  - `Research notes.md` (what was found about the company, with the source of
    each fact, so interview prep can start from it)
- Interview prep, when asked, goes in the same folder as
  `<date> <Role> - interview prep.md`.

## Source of truth

`profiles/danny/USER.md` in the Seeker repository is the only source for what
Danny has done. Read it fresh every time; it changes.

Do not use older instruction files or base resume PDFs kept beside the
applications as sources of fact. They may predate the current record and
describe an older profile. They are useful only as a record of style.

The Seeker guardrails (see `CLAUDE.md`) apply in full, because these documents
go to employers under Danny's name:

1. Only write about an achievement, metric, tool or channel that is in a verified
   `USER.md` block. Select blocks and rephrase wording to mirror the JD; never
   change a number, date, company, title or channel.
2. No role inflation. Titles stay as recorded.
3. Coursework appears only under PROJECTS or EDUCATION and names its course;
   unpaid or society work appears only under LEADERSHIP or PROJECTS and is marked
   unpaid. Never under EXPERIENCE.
4. Where the JD asks for something no block supports, do not paper over it. Do
   not imply it either. Mention the gap to Danny in chat, and leave it out of the
   documents.
5. A bracketed placeholder in a block means that block is unavailable.
6. Where `USER.md` carries a caution about how something is worded or answered,
   follow it.

## Procedure

0. Check whether Danny has already applied, on the Pi, not this workstation. The
   workstation's `sync/danny/submission-ledger.json` and `email-signals.json` are
   stale copies (on 14 October 2026 they were last written on 23 September and 17
   August), and checking them reported "not applied" for a role he had applied
   to the day before. Read `~/seeker-data/sync/danny/submission-ledger.json`
   (sends) and `email-signals.json` (`applications_seen` holds SEEK's confirmation
   emails; `signals` holds replies) over `ssh seeker-host`. For a SEEK ad, the job
   page's own "You applied on ..." line is authoritative. A role sent by hand
   outside SEEK appears in neither file, so ask Danny if in doubt.
1. Save the JD to `<Company>\JD.txt`.
2. Read `profiles/danny/USER.md`: the Operator Profile, Education, the blocks,
   and the "Positioning by kind of role" section. Choose the blocks that best fit
   this JD, and note the requirements nothing supports.
3. Research the company (WebSearch / WebFetch). Aim for what a hiring manager
   would notice if it were missing: what they build or sell, who their customers
   are, anything recent (product launch, funding, acquisition, engineering blog,
   stated values or stack), and the team or program the role sits in. Record each
   fact with its source in `Research notes.md`. Use only facts that were
   actually found. If little is findable, say so and write the letter from the
   JD alone rather than inventing colour.
4. Write the resume body in the plain-text format of
   `profiles/danny/resume-variants/*.txt` (name, headline, contact line, then
   PROFESSIONAL SUMMARY, EXPERIENCE, PROJECTS, SKILLS, EDUCATION). Start from the
   closest variant, reorder and reword to the JD's vocabulary, and keep the
   headline to a title Danny has held or a plain description of the role sought,
   never the ad's seniority. Save it as `<Name>-<Role>-<Company>.txt`.
5. Check it before rendering, from the `pipeline` directory:

   ```bash
   npm run check-resume -- --profile danny "<path to the .txt>"
   ```

   Fix every error. Read warnings and advice; they are usually right.
6. Write the cover letter as JSON in the shape of
   `sync/danny/cover-letters/*.json` (`sender`, `recipient`, `company`,
   `job_title`, `date`, `greeting`, `paragraphs`, `sign_off`,
   `source_of_truth_blocks`, `template`). Use `Dear Hiring Manager,` unless the
   JD names a person.
7. Render both:

   ```bash
   cd <seeker-checkout>/pipeline
   npm run render-external -- --out "<the company folder>" --resume "<resume .txt>" --letter "<letter .json>"
   ```

   Then open the PDFs and look at them: one or two pages, nothing cut off.
8. Tell Danny what was chosen and what the JD asks for that the record does not
   support, in a few lines. Do not paste the documents into chat.

## Cover letter rules

These come from letters Danny read after they had gone out and did not like.

- Specific to this company and this role. It must name the company and say, in
  one or two sentences, why this company and this work, using something found in
  the research. A letter that would read the same with another company's name
  swapped in has failed.
- Do not list what Danny lacks. No "I have not worked with X" and no "nor have
  I". The gaps are for Danny to know, not for the reader to be handed. A closing
  paragraph is a plain offer to talk, or a further requirement met with its
  evidence.
- Three to four short paragraphs, under one page. Plain, direct Australian
  English (`organisation`, `specialise`, `programme` only where the company uses
  it).
- For graduate and early-career roles say what he wants to learn and how he
  would contribute while learning. Evidence of both comes from the blocks, not
  from adjectives.
- Quote metrics exactly as `USER.md` records them. Do not combine two blocks'
  facts into a new claim.
- No generated-sounding phrasing: stated excitement ("I am thrilled", "I am
  passionate"), "I am writing to express my interest", delve, leverage,
  seamless, proven track record, "not only ... but also", sentence-initial
  "Furthermore". The full list is `pipeline/src/ai-tells.ts`. If a sentence
  could appear in anyone's letter, cut it.
- Early-career evidence rule: where the evidence is coursework or a society, the
  letter says so honestly rather than describing it as employment.

## Interview prep (only when asked)

Read the existing folder first: the JD, the research notes, and the two
documents that were sent, since the interviewer has them. Prep covers what the
resume claims and the likely questions on each claim, the JD's requirements
mapped to a STAR story each (the story bank is at
`<your-vault>/Interview Preparation/<story bank>.md`),
the questions the role is most likely to ask technically, the honest answer to
each gap, and questions for Danny to ask them drawn from the research. Every
story must be true to `USER.md`.

## Not part of this workflow

- Nothing here is scored, written to `sync/`, or sent. Danny submits the
  application himself.
- Do not run Seeker pipeline steps for these roles; they are not in the board
  data and `render-external` deliberately writes only to the folder given.

# Global job-search platforms: features Seeker could learn from

**Date:** 6 November 2026. **Purpose:** ideas that could help people find suitable work or reduce job-search effort. This is research, not approval to build or evidence of better hiring outcomes.

## Method and limitations

We reviewed official pages and search excerpts across Australia, Asia, Europe and North America, plus public services, interview practice and credentials. Individual product descriptions are backed by their own pages; they are **vendor or service claims**, not hands-on verification. Some direct pages were inaccessible; the linked source notes say when an excerpt was used. We reviewed repository source, not live Pi configuration or user data. Features, pricing, geography and terms can change. Where sources do not prove an effect on interviews or time saved, the benefit below is a hypothesis.

**Corrections to earlier reports:** The earlier claims that direct outreach produces 10–15% responses, portal applications 2–5%, or applying within 24 hours yields 3–5 times more callbacks are **unverified and withdrawn**. There was no support for the claimed counts of research sources. The earlier spec also presents ATS keyword coverage as a probability of passing an ATS; that is not established. Treat `docs/additional-gaps-analysis.md`, `docs/feature-roadmap-spec.md` and `docs/comprehensive-feature-spec.md` as historical proposals needing correction, not implementation-ready designs. In particular, do not implement an SMTP or MX result as a verified individual, auto-generate meeting invitations, infer ghost jobs from age, or scrape restricted services based on those documents.

## Platform survey

| Platform and region | Interesting candidate-facing feature | What Seeker might learn | Source |
|---|---|---|---|
| GradConnection / SEEK Grad, Australia | Graduate search plan records degree, graduation and citizenship criteria. | Graduate eligibility and opening-date tracker with evidence. | [Notes](sources/gradconnection.md) |
| Prosple, Australia and Asia | Graduate listings separate work rights and qualifications, including pre-registration. | Explicit open / upcoming / unknown state. | [Notes](sources/prosple.md) |
| SEEK, Australia and NZ | Choose a saved résumé for each application. | Make the exact submitted document easy to inspect; extend existing document flow. | [Notes](sources/seek-profile.md) |
| SEEK Security Hub, Australia | Explains job-scam indicators and independent verification. | Practical, sourced safety checklist without a false safe/scam verdict. | [Notes](sources/seek-safety.md) |
| Workforce Australia | Job alerts can use email or SMS. | Per-user alert preferences and grouped digest; check what Seeker already sends first. | [Notes](sources/workforce-australia.md) |
| JobAccess, Australia | Adjustment guidance and a workplace adjustment passport. | Private, opt-in interview adjustment checklist and official resources. | [Notes](sources/jobaccess.md) |
| myfuture, Australia | Interests, skills and values assessment plus occupations and courses. | Explore adjacent career paths without treating suggestions as verified skills. | [Notes](sources/myfuture.md) |
| Fair Work Ombudsman, Australia | Minimum pay and award guidance. | Offer page links to authoritative wage and award guidance, not inferred legal rulings. | [Notes](sources/fair-work.md) |
| MyCareersFuture, Singapore | Structured conversion programmes with eligibility conditions. | Link locally relevant retraining or career-transition pathways. | [Notes](sources/mycareersfuture.md) |
| Jobstreet, Southeast Asia | Interview question builder by question category. | Selectable practice questions backed by the user's own story bank. | [Notes](sources/jobstreet.md) |
| Wellfound, global startup roles | Salary/equity and preferences in search. | Separate stated pay, benchmark estimates and unknown; keep equity separate. | [Notes](sources/wellfound.md) |
| Handshake, US students | Work-authorisation fields distinguish sponsorship and unknown. | Show job-specific eligibility evidence, not an invented yes/no. | [Notes](sources/handshake.md) |
| Welcome to the Jungle / formerly Otta, UK/Europe | Personalised recommendations and preferences. | Explicit, reversible feedback such as “not this role”; never bury unreviewed matches silently. | [Notes](sources/welcome-to-the-jungle.md) |
| LinkedIn, global | Requirements and profile qualification comparison. | Improve Seeker's existing evidence-linked gap view rather than inventing ATS pass rates. | [Notes](sources/linkedin.md) |
| Indeed, global | Personal job list across saved, applied and interview states. | Easier chronology across Seeker's existing records, with provenance. | [Notes](sources/indeed.md) |
| Glassdoor, global | Candidate-contributed interview reviews. | Link to interview experiences where legitimately accessible; label anonymous and potentially stale. | [Notes](sources/glassdoor.md) |
| Arbeitnow, Germany | Search categories for visa sponsorship and relocation. | Make jurisdiction-specific constraints visible with ad evidence; unknown remains unknown. | [Notes](sources/arbeitnow.md) |
| EURES / Europass, Europe | Living/working information and portable digital credentials. | Optional resource links and user-controlled proof pack. | [EURES](sources/eures.md), [Europass](sources/europass.md) |
| UK careers service | Compare suggested careers from an assessment. | Optional career exploration separate from actual eligibility. | [Notes](sources/uk-careers.md) |
| CareerOneStop, US | Skill self-assessment and related occupations. | A user-led exploration tool; no automatic claims from ratings. | [Notes](sources/careeronestop.md) |
| Forage, global | Employer-designed work simulations. | Gap-to-practice links; simulations stay projects/study, never employment. | [Notes](sources/forage.md) |
| Interviewing.io, global tech | Interview practice and feedback. | Link practice options when an assessment or interview is confirmed. | [Notes](sources/interviewing-io.md) |
| CodeSignal, global tech | Some assessment results can be shared again. | Private record of results, expiry and permitted reuse. | [Notes](sources/codesignal.md) |
| Credly, global | Credential links with issuer and criteria. | Evidence wallet for credentials with explicit verification status. | [Notes](sources/credly.md) |
| Levels.fyi, global tech | Compensation data with proof-document-based verification for a specific stream. | Show source and pay components, not a universal salary prediction. | [Notes](sources/levels.md) |
| LinkedIn Learning, global | Targeted courses with exercises and quizzes. | Link individual lessons to interview gaps; surface price and availability. | [Notes](sources/linkedin-learning.md) |
| Job Accommodation Network, US | Free workplace accommodation guidance. | A private resource directory with appropriate Australian equivalents. | [Notes](sources/jan.md) |

**Not a platform recommendation:** Remote's own [careers page](sources/remote.md) is a useful example of why a “remote” label is insufficient: some roles have specific location or timezone restrictions.

## Ideas for Seeker, ordered by likely immediate usefulness

Status is an assessment of inspected code and existing proposal documents, not an assertion about live deployment. “Investigate” means the code review was not exhaustive.

1. **Graduate programme calendar and eligibility sheet.** Record the employer's published opening date, deadline, degree, graduation-window and work-rights criteria; show source, last checked and unknowns. Prosple and GradConnection illustrate the need. **Status:** investigate existing closing-date and eligibility work; new programme-level grouping may add value. **Payoff:** find eligible graduate work without repeatedly researching dates.
2. **Pre-send evidence and document receipt.** For a selected role, show exact résumé and letter versions, application answers and source citations as a reviewable pack; record what was actually submitted where supported. SEEK offers document choice. **Status:** extend existing document packs, authorisation and ledger; first audit their current coverage. **Payoff:** avoid wrong or outdated documents.
3. **Scam-safety review.** Link to Scamwatch and SEEK guidance and highlight a *quoted* request for upfront money or sensitive identity material; let the person verify using independently found contact details. **Status:** no dedicated detector found in reviewed code. **Payoff:** reduce risk of money or identity loss. No inference that a listing is safe or fraudulent, and no auto-contact.
4. **Assessment and interview action pack.** When a reply is reviewed and confirmed, gather existing prep, dated instructions, source-quoted requirements and links to practice; provide a private scratchpad. **Status:** extend `pipeline/src/prep-docs.ts` and `InterviewMode.tsx`; mock questions were already proposed. **Payoff:** make better use of a real interview opportunity.
5. **Role-by-role eligibility evidence.** Display confirmed / excluded / unknown for location, work rights, graduation dates and required licences, with ad excerpts and the person's own stated criteria. Handshake and Arbeitnow demonstrate the difference between a source label and a decision. **Status:** eligibility, prefilter and policy gates exist; audit their coverage. **Payoff:** less time on demonstrably ineligible roles without silently discarding unknowns.
6. **Evidence-to-practice links.** For a recurring, genuine skills gap, suggest an independently selected Forage simulation or lesson, showing time, cost and source. The user decides whether it is useful. **Status:** new link-out concept; prep and gaps already exist. **Payoff:** turn repeated gaps into practical skill building and possible job-search evidence. Completion is not employment or a verified claim until reviewed by the person.
7. **Reusable assessment record.** Keep a user-entered record of assessment provider, result link, completion date, expiry and whether it may be shared; avoid storing raw tests or claiming employers accept reuse. **Status:** investigate existing application packs and prep; possible new capability. **Payoff:** save time before repeated assessments.
8. **Evidence/credential wallet.** List user-provided portfolio links, credential issuer, evidence, expiry and explicit “user supplied / externally verified / not checked” status; export only selected items. **Status:** application form answers already support portfolio URLs; broader wallet not established. **Payoff:** make it easier to demonstrate existing work. No automatic updates to `USER.md`.
9. **Opt-in adjustment resources and request drafts.** Link to JobAccess; optionally let a person draft a private request for an interview accommodation. **Status:** not found in reviewed source. **Payoff:** make interviews more accessible. Never infer disability, include sensitive information in application materials or transmit it without explicit consent.
10. **Offer comparison and local pay rights.** Show base, super, bonus, equity, leave and deadlines as separate sourced fields, plus Fair Work links. Unknown values stay blank; the user determines applicable awards. **Status:** already proposed as gap 34; verify existing offer UI before design. **Payoff:** compare real income and conditions.
11. **Confirmed-versus-estimated salary display.** Distinguish ad-listed range, user-entered offer and dated external benchmark with sample size and currency if available. **Status:** salary data and filtering already exist; assess display. **Payoff:** avoid prioritising work on an unsourced pay estimate.
12. **Career-adjacent exploration.** Show alternative role families drawn from public career resources and the user's chosen interests, separately from verified evidence and the apply queue. **Status:** archetypes already proposed; Seeker already has search tracks. **Payoff:** discover more possible jobs; validate on real searches.
13. **Company-side research pack.** Beside a role, collect user-opened, legitimately available employer pages and clearly labelled interview experiences. Show dates and separate official facts from anonymous reports. **Status:** employer facts/research notes already exist; interview review availability is uncertain. **Payoff:** better preparation for a specific employer without claiming reviews predict the experience.
14. **Candidate-controlled recruiter visibility.** Prepare a previewable, selective profile or export for a marketplace such as Wellfound, showing exactly what will be shared. **Status:** conceptual, not verified as an existing feature. **Payoff:** an additional path to opportunities. Seeker cannot reproduce a hiring marketplace or promise recruiter traffic; default private and no publishing without explicit consent.
15. **Application journey timeline.** Combine existing ledger entries, human-entered status, email signals and actions into one source-labelled chronological view, with proposed updates reviewed by the user. **Status:** timeline, email proposals, correspondence and analytics already exist; investigate whether consolidation would solve actual friction. **Payoff:** less time switching screens; never turn an unconfirmed signal into a fact.
16. **Better remote eligibility.** Where an ad explicitly says remote, show country, timezone and office conditions with the original quote; do not infer “work from anywhere”. **Status:** investigate current eligibility and location handling. **Payoff:** reduce unsuitable applications.
17. **User-controlled matching feedback.** Allow “more like this” or “not this role” as reversible preferences with reasons, and display what changed. Do not train on sensitive traits or hide jobs without a visible reason. **Status:** check existing search filters and scoring before proposing a new model. **Payoff:** less triage noise; not evidence of improved outcomes until measured.
18. **Selective graduate and event collections.** Group upcoming events, pre-registration and internships by verified source and deadline. Link out rather than assume access to university-only content. **Status:** extend current UNSW and employer intake; alerts and source access need verification. **Payoff:** discover paths outside standard job postings.

## What Seeker already has

The source review found Hunter contact discovery, uncertain contact verification, user-sent outreach drafts, LinkedIn CSV matching, interview prep, email-alert intake, manual/confirmed email-derived status proposals, reminders, analytics funnels, and role liveness/freshness controls. See [the evidence map](sources/seeker-capability-review.md). These are **not new feature gaps**. Existing capability may nevertheless need usability, coverage or reliability work after testing.

## Counterarguments and checks

- **More features may slow the job search:** start with the tasks behind real replies and high-fit applications, not a large new marketplace or training catalogue. Features only earn continued investment if users actually use them.
- **Platform capabilities are not proof of impact:** feature pages describe products, not controlled studies. There is insufficient evidence here to claim an interview-rate increase, ROI, or precise effort estimate.
- **A warning can create false confidence:** official Scamwatch and SEEK both warn that even trusted platforms can carry scams. Show evidence and a route to verify, not “safe”.
- **Automated judgement can hide good roles:** an [academic survey](sources/academic-fairness.md) discusses biases and missing-data issues; keep unknowns visible, explain filters, and permit review. Evidence is broad, not a measurement of Seeker.
- **A marketplace cannot be recreated by a profile export alone:** Wellfound depends on employer participation. A Seeker prototype can help prepare a profile; it cannot guarantee recruiter contact.
- **Sensitive data and source access are real constraints:** links, credential and accommodation details require consent and scoped access. Scraping, partner APIs, copyright, robots rules and budgets require separate review before any integration.

## Hypotheses and evidence strength

1. **Beyond application tracking:** supported as a descriptive observation by independent services (JobAccess, Forage, EURES). This does not prove users need all three in Seeker.
2. **Useful adaptations without marketplace access:** plausible for private checklists and link-outs (JobAccess, Scamwatch, Fair Work); outcome benefit is untested.
3. **Some proposed gaps overlap existing Seeker functionality:** supported by repository source inspection, not live verification. See the source review above.

Triangulation for product effectiveness is **insufficient**: no controlled before/after study was performed, and vendor pages cannot independently substantiate their own outcome claims. An evaluation should record time spent, user decisions and actual responses without attributing causality to small samples.

## Recommended next investigations

1. Inspect the existing application pack and graduate-eligibility flows; then mock up a single review screen for one real shortlisted role.
2. Validate whether a graduate calendar and interview action pack would change Danny's daily workflow.
3. Prototype a source-linked safety checklist before attempting automated classification.

These are research recommendations only. No product behaviour or user data was changed.

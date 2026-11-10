# Seeker: consolidated job-search product specification

> **Superseded on 9 November 2026 by [seeker-combined-spec.md](seeker-combined-spec.md)**, which merges this file with every other spec, plan and report in the project and checks each item against the code. This file is kept as history.

**Status:** draft for Danny's review; not an implementation plan or approval to build.  
**Created:** 6 November 2026.  
**Payoff:** help people find suitable paid work, preserve evidence for the job search and save time.  
**Scope:** consolidate today's 15 proposed features, 20 additional considerations, global-platform research, and related earlier improvement ideas. Features are independent workstreams, not a commitment to implement them all.

This document supersedes the proposals in [feature-roadmap-spec.md](feature-roadmap-spec.md), [comprehensive-feature-spec.md](comprehensive-feature-spec.md) and [additional-gaps-analysis.md](additional-gaps-analysis.md); they are retained as historical material. Where they conflict, this document takes precedence, subject to `CLAUDE.md`, `PRODUCT.md` and an explicit decision by Danny. Research sources and qualifications are in the [global landscape](research/global-job-platforms-2026/2026-11-06-landscape.md).

## 1. Problem and outcomes

Seeker helps a job seeker discover relevant opportunities, decide where to spend attention, prepare accurate applications, track outcomes and respond to employers. The existing product supports a policy-gated unattended SEEK Quick Apply workflow and manual handovers; this specification **does not remove or extend that authority**.

Outcomes to validate, not promises: more usable opportunities reviewed; fewer missed deadlines or unsafe applications; less repetitive work; better preparation for real assessments and interviews; and fewer inaccurate or stale claims sent. Measure actual results for an agreed cohort and period; do not assert causal uplift without a suitable comparison.

## 2. Non-negotiable rules

1. **Candidate truth:** `CLAUDE.md` guardrails 1–8 govern all candidate-facing and employer-facing text. Only verified, available Source of Truth blocks support candidate claims; placement and titles must be honest. A proposed skill, imported credential, simulation, interview answer or self-rating is not a verified claim. Courses and volunteering are not paid employment.
2. **Existing writing doors:** generated evaluations, letters and related artefacts use existing landing, validation and review paths; no later prose repair may bypass them. Mechanical checks are partial: they cannot establish that every sentence or source fact is true. Preserve staleness and review signals.
3. **Person controls decisions:** no new feature sends a job application, outreach message, connection request or calendar invitation, creates an employer-facing profile, or makes an inferred answer into a fact. Status changes require an explicit person decision. Existing autopilot runs only under the existing standing policy, consent and approval/ledger gates. Separately, opted-in reminders may send notifications to the person's own configured destination; every new channel needs explicit approval and its own design before it can send.
4. **Unknown is not no, zero or safe:** absent evidence remains unknown; risk indicators do not prove fraud, a ghost job, employer intent or candidate eligibility. Mark the source, instrument, date and uncertainty.
5. **Ownership and privacy:** per-profile access uses existing ownership resolution; no cross-user or cross-profile data exposure. Network imports remain private, do not retain their email column or reach a model as prohibited by `server/src/network.ts`. Sensitive health, work-rights, identity and contact data is optional, minimised, never disclosed without explicit approval, and deletable by the owner where legally and technically possible. Do not delete or mutate the append-only submission ledger as a side effect of these features.
6. **Source access and security:** respect platform terms, robots restrictions and applicable law; no anti-bot evasion. User-supplied URLs, redirects, documents, emails and model output are untrusted. Use guarded fetches, public-address/redirect checks, timeouts, size limits, rate limits, safe file parsing and prompt-injection boundaries. No fetching internal services or arbitrary private network URLs.
7. **Money and credentials:** third-party services are optional, disabled until configured and consented to, with a visible provider, data shared and cost or unknown cost before use. Never expose credentials via an API, logs, client bundle or model prompt. No purchase, OAuth grant or outbound transmission without the user's approval.
8. **Interface:** preserve accessible WCAG 2.2 AA, keyboard operation, reduced motion, responsive layouts, existing design tokens and windowed table performance; never convey meaning by colour alone.

## 3. Existing baseline and design boundaries

This is a code/document review, not a live Pi audit. Before implementing each workstream, inspect the actual configuration, endpoints, storage ownership and tests; reuse existing functionality and record discrepancies.

| Existing foundation | Evidence | Implication |
|---|---|---|
| Evidence-backed evaluations and missing requirements | `pipeline/src/scoring/evaluate.ts`, `schema/job.schema.json` | Extend recorded score working; do not fabricate older breakdowns. |
| Submission ledger, policy gates and duplicate protection | `pipeline/src/apply/ledger.ts`, `pipeline/src/apply/local-gates.ts` | The ledger records sends, not tentative review or outreach; do not rewrite its semantics. |
| Hunter, contact confidence and outreach drafts | `pipeline/src/contact-provider.ts`, `pipeline/src/contact-verify.ts`, `server/src/outreach.ts` | Preserve published/guessed distinctions. DNS or SMTP success does not verify the intended person. |
| Network import and company matching | `server/src/network.ts`, `dashboard/src/components/NetworkPanel.tsx` | Extend conservatively; current import intentionally drops email and is never sent to a model. |
| Interview preparation | `pipeline/src/prep-docs.ts`, `dashboard/src/components/InterviewMode.tsx` | Improve existing prep rather than replace it; keep candidate story citations. |
| Mail alerts, reply signals, reminders and analytics | `pipeline/src/ingest-email.ts`, `pipeline/src/email-signals.ts`, `server/src/reminders.ts`, `server/src/analytics.ts` | Reuse and show provenance; email signals remain proposals until approved. |
| Liveness and freshness | `pipeline/src/liveness.ts`, `pipeline/src/apply/local-gates.ts` | First-seen time is not posting time; recent and live are different facts. |
| Profile intake and Source of Truth append | `server/src/intake.ts`, `server/src/sot-append.ts`, `pipeline/src/draft-blocks.ts` | Keep operator review, append-only constraints and source excerpts. |

### Shared data and integration contract

- Data is classified as **generated** (rebuildable with provenance), **operator-owned** (changed only through authorised server endpoints), or **append-only fact** (existing ledger). A design for a new store must specify its owner, backup, sync exclusions, retention and deletion; it must not silently put user decisions in generated artefacts.
- New optional schema fields have a version, optional/null semantics, source and observation timestamp where relevant. Old records render “not recorded”; no bulk backfill may invent an instrument, date, identity, document hash or source. Keep older readers compatible and preserve raw ad data.
- Any automated or third-party action reports `available`, `unavailable`, `failed`, or `not configured` distinctly. A failed provider never becomes a positive verdict; processing is idempotent, scoped and retryable without duplicate sends.
- Side-effect-free previews precede persisted changes. The server uses the existing ownership and consent pathways. Existing scripts own pipeline steps 1, 2, 4–8; agents do not improvise those steps or manually drive an application.
- Credentials for optional OAuth integrations need platform-appropriate encrypted storage or an established OS secret store, least privilege, rotation and revocation; design the exact storage and threat model before implementation. No tokens or personal documents in public URLs or unprotected logs.

## 4. Discovery and search intelligence

### D1. Graduate programmes, events and eligibility

**Inspiration:** Prosple, GradConnection, Handshake. Record programme, intake year, source URL, verified opening/closing dates, location, work rights, graduation window, required qualifications and event links. Distinguish published, operator-entered, inferred and unknown; allow programme records independent of a live role.

**Acceptance:**
- [ ] Open, future and closed dates are shown only when explicitly supported, with timezone and source; missing or conflicting dates display unknown or conflict.
- [ ] A person can filter, save or dismiss opportunities without changing job application status; reminders reference the exact date and source.
- [ ] An unconfirmed eligibility item is never displayed as pass/fail or used as a silent exclusion. Repeated source observations do not duplicate a programme.

### D2. Eligibility, remote constraints and deal-breakers

**Design:** show per-role requirements for work rights, qualification, licence, location, remote country/timezone, salary and commute. Maintain explicit pass / fail / unknown with the ad evidence and user-entered preferences. A hard filter is opt-in per criterion and only acts on a supported incompatibility; uncertain items remain reviewable. A queue rejection is not an `Archived` application status.

**Acceptance:**
- [ ] Missing pay, work rights or remote geography yields unknown; “remote” alone never means anywhere in the world.
- [ ] Each hard-filter exclusion records the relevant preference, source and reason in the existing inspector; a person can change the preference and re-evaluate without erasing the ad.
- [ ] Unknowns cannot trigger an application or bypass existing eligibility and policy gates. Existing salary-floor and location rules are tested for compatibility.

### D3. Timeliness, liveness and source-aware alerts

**Design:** present source-published posted date separately from Seeker's first and last observations, last successful liveness check and operator-entered close date. Optional more-frequent discovery may only be enabled source by source after terms, load, policy and cost review; there is no assumed two-hour schedule or 24-hour success benefit. Existing timers and auto-apply policy remain unchanged until expressly approved.

**Acceptance:**
- [ ] “First seen today” is never labelled “posted today” without a source-published date; stale/failed checks are shown separately from confirmed closed.
- [ ] Any optional poll is bounded, idempotent, records last success and failure, honours source limits and cannot create duplicate applications or alter the send policy.
- [ ] A person can opt into a grouped, frequency-configurable alert for matching roles; a failed channel is visible and does not discard the opportunity.

### D4. Reposts and possible stale listings

**Design:** expose existing dedupe/liveness evidence: ad copies, observed dates and source links. Offer a factual “seen before” or “listing status unknown” cue, never a “ghost job” judgement from age, reposts, missing replies or a short description.

**Acceptance:**
- [ ] A cue displays the actual observed copies and check dates; unknown relationships remain unmerged.
- [ ] No age or repost count asserts a hiring outcome or automatically reduces a fitness score; the person may inspect the listing and decide.

### D5. Job-alert and external-listing intake

**Design:** extend existing SEEK/Jora digest ingestion and manual pasted-role workflow. For each new alert format use a provider-approved, consented route; extract canonical source links and run the same existing intake, dedupe, prefilter and scoring doors. Unsupported or forbidden pages get a manual paste/link handover rather than an improvised scrape.

**Acceptance:**
- [ ] Repeated canonical alerts for the same role are idempotent and preserve the alert origin; bad, blocked, expired or partial inputs are named and not silently made complete.
- [ ] A pasted description stays labelled user-supplied; it is not represented as employer-verified. A link to a private, loopback, metadata or redirect-to-private address is refused.
- [ ] Provider emails are not marked read, deleted or forwarded as a hidden side effect; no new mailbox access is granted by default.

### D6. Optional browser clipper and cross-ATS assisted autofill

**Design:** consider a browser extension that the user activates to clip permitted page text/URL and save it through existing intake; an assisted autofill may fill approved answers into an explicitly chosen form but never submit. User-visible preview and platform permissions come before transfer. This addresses the prior form-recorder suggestion; no generic field mapping is trusted without user review.

**Acceptance:**
- [ ] Extension requests only required site permissions, sends only previewed content to the profile selected, and displays blocked/unsupported sites rather than promising universal access.
- [ ] Autofill maps each value to a known answer or explicit user entry, leaves unknown/sensitive questions blank, and shows the person what changed before they submit themselves.
- [ ] Captured page content is treated as untrusted; extension tokens are scoped and revocable. No site-specific integration proceeds before terms and security review.

## 5. Scoring, prioritisation and pay

### S1. Explainable multidimensional match

**Design:** retain the existing global fitness score and instrument. Offer separately sourced dimensions for role requirements, preferences, compensation and work arrangement; cultural signals and risks are optional quoted observations, not invented scores. Each dimension has a named method, evidence and unknown state. Never reconstruct an old model's reasoning.

**Acceptance:**
- [ ] A dimension only displays a score when its inputs and method were recorded; an absent salary, culture or location yields “not known”.
- [ ] Role match points back to available profile blocks and job requirements; source, method, score date and instrument remain distinguishable.
- [ ] Old evaluations and deterministic estimates continue rendering without being upgraded to a model judgement or changing the current send threshold.

### S2. Keyword coverage and requirements

**Design:** compare a versioned, explicit set of job requirements with the selected résumé text and verified blocks. Mark employer-stated required / preferred / unspecified and distinguish literal counts from human/model interpretation. An optional coverage fraction describes **only the selected terms**, not any ATS pass probability; no 75% target or fabricated candidate statistics.

**Acceptance:**
- [ ] Each listed term cites the source wording, selection method and whether it appears in the selected document; a phrase repeated often is not automatically labelled critical.
- [ ] With zero selected terms or an unavailable résumé, show “not measured”; a missing keyword never causes unsupported experience to be inserted.
- [ ] Coverage and fitness are labelled as different measurements and users can inspect their denominators and source version.

### S3. Career direction, adjacent roles and feedback

**Design:** let the person configure named search tracks, interests or archetypes and review adjacent career resources from myfuture/CareerOneStop. Feedback such as “more like this” is reversible and explainable, not hidden learning from sensitive traits. Opportunities outside the current track remain inspectable; self-assessment is not a verified work claim.

**Acceptance:**
- [ ] A user can create, edit, disable and delete a preference and see which explicit rule made a suggestion; existing tracks are reused where appropriate.
- [ ] Missing evidence yields no fabricated archetype or experience; exploration never changes eligibility, score or autopilot policy without an approved separate change.
- [ ] Suggestions include source and jurisdiction and are separate from actual qualifying roles. Preference changes do not silently delete or archive jobs.

### S4. Salary evidence, benchmarks and offers

**Design:** distinguish ad-published range, manually entered offer, minimum-award guidance and third-party market estimates. Record currency, period, location, role/level, date, method, sample size if supplied, and whether super is included. A benchmark needs an appropriately licensed, relevant source; do not bundle invented static numbers. Offer comparison keeps base, super, bonus, equity, leave, work arrangement and deadlines separate.

**Acceptance:**
- [ ] Unknown salary, award coverage, sample size, equity value or super treatment remains unknown; a legal minimum is not a market salary.
- [ ] A side-by-side offer view supports independent operator-entered offers, source links, correction and deletion; it does not infer an offer from email or change status.
- [ ] No “below market”/quartile label appears without a current, licensed and sufficiently comparable dataset with its methodology and limitations available. Link to Fair Work instead of declaring legal compliance.

### S5. Outcome learning and response prediction

**Design:** show descriptive employer/source history using confirmed applications and clearly attributed observed replies; show denominators, date window, incomplete mailbox coverage and small-sample warnings. Silence is not ghosting. Prediction of callback/interview probabilities is **research-only**, not a production promise or ranking input until independently validated for calibration, sample sufficiency, drift and fairness, and separately approved.

**Acceptance:**
- [ ] A company history shows counts, source, period and unknowns; zero recorded replies is never called a zero employer response rate if coverage is incomplete or said to prove intent.
- [ ] No automated status, employer penalty or routing change follows a small sample. If no data exists the UI says “not measured”.
- [ ] Any research model is offline and opt-in, uses a time-separated holdout, reports calibration and uncertainty, compares a simple baseline and records exclusions; insufficient data blocks probability display and use by autopilot.

## 6. Profile, documents and application readiness

### A1. Reviewed profile import and evidence completeness

**Design:** improve existing résumé/Word/PDF intake and per-block review. Extract the candidate's own supplied text into editable draft blocks with verbatim source excerpts, placeholders for absent facts and explicit work/study/unpaid type. Never automatically overwrite or append to `USER.md`; the existing person-approved Source of Truth process remains authoritative.

**Acceptance:**
- [ ] The user sees source excerpts and exact proposed content, can edit or reject each draft, and must approve each addition through the existing append-only path; unsupported fields remain placeholders.
- [ ] Empty, scanned/unreadable, unsupported or oversized files return different actionable results. Existing blocks and other profiles remain unchanged.
- [ ] Duplicate IDs and invalid placement are rejected; the import does not present a résumé upload, simulation or model assertion as independently verified fact.

### A2. Pre-send pack, immutable receipts and document versions

**Design:** extend existing application packs, policy review, ledger and hashes so a person can inspect the exact selected résumé, cover letter and answers, citations, staleness and authorisation before a send where the workflow supports that. Record a protected snapshot or content digest of what was actually sent *only when observable*, with time, source, instrument and policy/operator authorisation. Preserve existing ledger entries; legacy filename-only records remain filename-only. Optional PDF pack export merges only user-selected documents after review.

**Acceptance:**
- [ ] Preview identifies exact file versions and unresolved gaps, and sends continue to pass the existing plan hash, review, stale-document, policy, consent and duplicate gates.
- [ ] Editing/regenerating a document after a confirmed send cannot change the historical snapshot or imply that a different file was sent; unknown historical bytes are labelled unknown.
- [ ] Export contains only explicitly selected files and indicates preparation, not submission. A failed render or validation cannot produce a “ready” receipt.

### A3. Form coverage and supported ATS handover

**Design:** present filled, unanswered, deferred, intentionally blank and unsupported fields from the existing plan. A percentage, if shown, is **field coverage**, not confidence or probability of acceptance. Compute it only over the displayed answerable required fields; keep optional, unknown and conditionally hidden fields separate. Greenhouse's data and SEEK's existing driver have different capabilities; unsupported ATS flows hand over to the person.

**Acceptance:**
- [ ] The display gives numerator and denominator and field-level provenance; an empty or unreadable denominator shows “not measured”, not 0% or 100%.
- [ ] A field is “filled” only when a plan has an explicit value; unmapped sensitive questions remain unresolved and all gaps require an explicit decision before authorisation.
- [ ] Changing the form, answer or document invalidates the relevant approval as the existing plan contract requires; the coverage indicator grants no send authority.

### A4. Résumé and letter portability

**Design:** investigate whether replacing the existing `pdflatex` letter renderer with a tested TypeScript renderer, or packaging the dependency more reliably, improves installation. Preserve existing letter content, escaping, template names, rendering semantics and validation. Portable document versions remain attributable to the source artefacts.

**Acceptance:**
- [ ] Before choosing a replacement, compare sample letters, pagination, text extraction, fonts, Unicode and output fidelity against the current renderer; retain a named fallback until accepted.
- [ ] A missing renderer or failed compile produces an actionable error and cannot leave an old PDF labelled current. Resume/letter guardrails remain in force.

### A5. Credential wallet and selective visibility

**Design:** an optional private list of portfolio links, proof documents and credentials, with issuer, user-supplied date, expiry and status (`user supplied`, `externally verified`, `not checked`). A link, badge or document is not proof of employment or automatic permission to add a claim to `USER.md`. Optionally produce a user-previewed export for an external marketplace; no assumption of employer network or integration.

**Acceptance:**
- [ ] The owner can add, review, correct, remove and selectively export records; each item identifies source and verifier if verified. Unsupported verification is “not checked”.
- [ ] No profile or document becomes public or is sent externally without a per-export review and consent; revocation/deletion and known limitations are visible.
- [ ] Generated applications draw candidate claims only from approved Source of Truth blocks, not directly from wallet uploads.

## 7. Interviews, practice and accessibility

### I1. Interview and assessment action pack

**Design:** extend existing `prep-docs.ts` and `InterviewMode.tsx` after a person confirms an interview or assessment. Present employer instructions and due dates with sources, existing cited talking points, company research with source dates, person-written notes and selected practice links. Provide a focused live-call view and a private scratchpad; the view must not assume every candidate may use assistance during an interview.

**Acceptance:**
- [ ] The pack labels confirmed facts, inferred questions and unknowns separately; employer-specific details link to the original correspondence or employer page.
- [ ] The person can view and update private notes without changing application status or transmitting notes. A stale or missing research source is shown as such.
- [ ] The same pack remains usable with keyboard and screen reader on desktop and phone; no arbitrary response-time promise is made before measurement.

### I2. Mock questions and practice

**Design:** generate or select 5–10 optional practice prompts from the job description and cited gaps, grouped by behavioural, technical and situational type. The user writes or records their own practice answer; optional feedback must cite the answer and job requirements, not predict the interview result. Recording requires explicit consent and its own retention/deletion design.

**Acceptance:**
- [ ] Each question explains the relevant requirement and is labelled practice, never an actual employer question. Unsupported candidate claims are not presented as suggested facts.
- [ ] Practice can be saved, edited and deleted privately; when no model is available, existing prompts or an empty state remain usable without a paid fallback.
- [ ] Links to Interviewing.io or other practice providers disclose the provider and any known or unknown cost before opening.

### I3. Skill-gap practice and reusable assessment record

**Design:** optionally associate recurring requirement gaps with reviewed learning resources, Forage simulations or targeted lessons, including source, time and price when known. A separate private record tracks assessment provider, completion, expiry, result link and the person's understanding of whether reuse is permitted.

**Acceptance:**
- [ ] Resource suggestions are clearly optional and do not stop applications or claim completion. Simulation work is study/project evidence, not employment.
- [ ] Assessment reuse is shown as user-reported or provider-confirmed with evidence; an unknown employer policy remains unknown. Never store raw proprietary test questions by default.
- [ ] Users can remove records and links, and a provider's changing availability or cost is visible rather than treated as a guarantee.

### I4. Private adjustment support

**Design:** link Australian users to JobAccess and allow an optional, private draft accommodation request. No medical condition is inferred from profile or behaviour and nothing is included in an application automatically. Any disclosure is a separate, explicit user action.

**Acceptance:**
- [ ] Resource links work without supplying a diagnosis. A draft remains private until explicitly copied or sent by the person outside this feature.
- [ ] The owner can delete the draft; it never enters scoring, employer research, logs or model prompts by default. Access remains profile-scoped.

## 8. Calendar, scheduling and notifications

### C1. Confirmed interview events and timezones

**Design:** extend existing date-only stage records with optional, person-confirmed interview events. A source may propose date/time, timezone, meeting location and employer-provided video link, but it must not invent missing information. Store the original time/zone and an unambiguous instant only when determinable; ambiguous daylight-saving times require clarification. Start with a downloadable calendar file; optional Google/Outlook integration needs a separately reviewed permission and security design.

**Acceptance:**
- [ ] A person reviews and confirms an event before it is added to their own calendar; unclear dates, timezone offsets and conflicts remain unconfirmed.
- [ ] Display local and original time with zone; changing or cancelling an event is explicit and preserves its provenance. No application status or external invitation is changed automatically.
- [ ] Only the person-approved employer-provided link is displayed; an absent link prompts follow-up. No meeting room or video meeting is automatically created, and no availability of an employer is asserted.

### C2. Reminders and digests

**Design:** extend existing reminders and digests for confirmed interview events, optional T-24h/T-1h reminders, upcoming programme deadlines and a weekly high-fit summary. Per-profile preferences specify timezone, channels, quiet hours and opt-in. Email is the baseline where configured; SMS/push are optional future channels with separate cost and permission approval.

**Acceptance:**
- [ ] No notification is sent without the person's opted-in destination and schedule; reminders include the confirmed time, role link and provenance but no unnecessary sensitive content.
- [ ] Duplicate delivery is prevented across retries; delivery failure, missing transport and disabled preference are distinct and visible. Cancelling an event suppresses future reminders.
- [ ] Digests use recorded score instrument and a configurable threshold, show “no results” honestly, and provide an opt-out. No unapproved Twilio or push integration is assumed.

## 9. Relationships and ethical outreach

### R1. Contact discovery, certainty and company history

**Design:** build on existing Hunter/provider and ad extraction. Separate a published address, provider-reported record, deliverability check, constructed guess and operator-confirmed contact. A title match or successful mail-server check cannot prove a person is the hiring manager or owns the mailbox. Provider search, costs and use of third-party data require opt-in and terms review; SMTP probing remains off by default.

**Acceptance:**
- [ ] A contact shows source and date; guessed, published and person-confirmed states never collapse into “verified identity” based on DNS, SMTP, catch-all or inferred naming patterns.
- [ ] No user sees a false match based solely on a generic employer domain or title; an empty provider response remains empty, and provider failures are named.
- [ ] No provider search, probe or contact happens without the relevant approved configuration; provider data never silently enters the candidate's Source of Truth.

### R2. Relationship workspace and introduction paths

**Design:** consider a private person-level workspace linked to multiple roles and manually recorded interactions, without changing `network.ts` rules. Matching identical names or shared employers is insufficient to merge identities or prove a mutual introduction; require user confirmation. A connection's CSV entry remains a connection, not a confirmed hiring contact. Relationship labels are entered by the person, not AI-generated scores of people.

**Acceptance:**
- [ ] The person may link/unlink existing role contacts and add notes, reminders and optional relationship labels; potential matches remain separate until explicitly confirmed.
- [ ] Imported network emails remain discarded; imported relationships are not sent to a model, auto-promoted into contacts or used for automatic outreach.
- [ ] A proposed introduction states the user-supplied evidence and can be rejected or deleted. A shared employer alone never proves two people know each other.

### R3. Follow-up sequences and direct outreach drafts

**Design:** extend existing follow-up drafts and reminders with optional user-defined sequences and records of portal versus person-reported outreach. A draft quotes or cites available verified talking points; it never claims an application was sent when the ledger/operator record does not establish that. Messaging, InMail and referral drafts are copy/open-in-mail only; the person reviews, chooses the recipient and sends. Direct contact complements a portal application; it is not described as guaranteed ATS bypass or legally required compliance.

**Acceptance:**
- [ ] Each sequence step appears as a reviewable task; a user-confirmed reply, opt-out, cancellation or changed recipient stops later reminders until the person decides otherwise.
- [ ] Drafts label constructed addresses, link candidate claims to verified evidence and never create, send or schedule messages automatically.
- [ ] Timeline records only an actual confirmed send or a person's explicit record, not a generated draft. Comparisons of channels show sample, missing-data and selection-bias limits; no asserted lift.

### R4. Inbound discovery and external profile review

**Design:** offer a selective preview/export of verified profile details and optional headline/summary suggestions for a user to copy to LinkedIn, Wellfound or another site. Compare terms against relevant ads without asserting recruiter visibility. No LinkedIn scraping, auto-connection, bulk messaging or marketplace publication.

**Acceptance:**
- [ ] Every suggested claim can be traced to a verified block or is omitted; the user sees exactly what would be copied and controls disclosure.
- [ ] Seeker never modifies the external profile or promises employer traffic; unverified third-party feature availability is labelled unknown.

## 10. Trust, company research and journey management

### T1. Job-scam safety review

**Design:** present an optional, source-linked Scamwatch/SEEK checklist and, when found, quote a request for upfront payment or sensitive information with surrounding context. Tell the person to independently find official contact details; do not automatically contact or label a job safe/fraudulent. Absence of warning signals is not clearance.

**Acceptance:**
- [ ] A flagged phrase links to the original quoted passage and guidance; a user can dismiss it locally. Legitimate text about *not* paying is not presented as a payment demand without context.
- [ ] No match produces “no signal found”, never “verified safe”. Guidance about identity documents and independent checking remains available even when the ad contains no signal.
- [ ] The review does not upload full mailbox content to an external provider by default, change status or bypass an existing application gate.

### T2. Employer and interview research

**Design:** extend existing employer facts and role notes with a reviewable source list and links to legally accessible candidate interview information. Separate employer-published facts, anonymous reports, user notes and speculation; show observation date, source and uncertainty. Do not scrape Glassdoor or private services without authorisation, or use anonymous reviews to fabricate application prose.

**Acceptance:**
- [ ] Each displayed fact has a working source reference or is labelled user-entered; a removed, blocked or dated page is not silently reported as current.
- [ ] Anonymous interview experiences are explicitly unverified and are not presented as questions this employer will ask the candidate.
- [ ] Research failures leave the existing application flow usable and cannot be repaired into invented facts.

### T3. Application journey and status proposals

**Design:** bring existing ledger, manual status, correspondence, email signals, documents, follow-ups and actions into a source-labelled chronology. Email-derived status changes are reviewable proposals; existing explicit operator status remains authoritative.

**Acceptance:**
- [ ] An inferred email signal is visually distinct from an operator-confirmed status and links to the supporting message; ambiguous or unrelated messages cannot auto-advance a role.
- [ ] Accepting, declining or deferring a proposal is explicit and auditable; a duplicate mail message cannot create duplicate timeline events or duplicate sends.
- [ ] Manual, policy-authorised and imported application records remain distinguishable, with missing history marked unknown rather than backfilled.

### T4. Funnel and rejection insights

**Design:** improve existing analytics rather than replace it. Display application cohorts and observed stages, source coverage, median timing and relevant denominators. Optional rejection categories record *what an employer stated* or what the person entered, separately from any hypothesis; no invented causes or employer judgement from silence.

**Acceptance:**
- [ ] Counts and conversion percentages specify event, cohort and period; zero denominator is not measured, and partial ingestion/small samples are disclosed.
- [ ] A rejection without a stated reason is “not provided”; assigning or changing a category requires an operator decision and preserves any source text.
- [ ] Filtering, score comparisons and channel breakdowns are descriptive, not guarantees or causal claims, and do not modify application statuses.

### T5. Mobile triage, bulk actions and similar-role exploration

**Design:** audit current responsive card layout and bulk actions before extending. A small-screen workflow should prioritise replies, high-fit opportunities, deadlines and permitted status updates. Similar-role suggestions may use existing ad requirements and verified evidence, with visible method and user control; they are suggestions, not interview-probability estimates.

**Acceptance:**
- [ ] Core triage, document review and operator-confirmed status changes work on narrow screens without horizontal page scrolling; existing keyboard/focus standards remain met.
- [ ] Any bulk operation previews affected roles, requires explicit confirmation and reports per-role errors; it cannot bulk-submit applications or silently discard records.
- [ ] A similar-role result says which observable attributes matched; no interview or outcome is invented and excluding the suggestion never deletes or archives it.

## 11. Learning, improvement and evidence building

These features focus on helping the person learn faster from experience, build credible evidence and systematically improve interview performance—often bigger bottlenecks than application volume once discovery works.

### L1. Structured rejection feedback and pattern analysis

**Design:** when an employer provides a rejection reason (especially post-interview), record exactly what they said with source and date, optionally link it to specific blocks or gaps, and surface patterns across rejections. Show recurring themes ("technical depth", "culture fit", "experience level") with counts and examples; suggest concrete evidence-building or role-targeting adjustments. Never infer a rejection cause from silence or fabricate an employer's words.

**Acceptance:**
- [ ] Each rejection preserves the employer's actual quoted text or is marked operator-entered; a missing reason stays unknown and is not replaced by a guess.
- [ ] Pattern recognition displays sample size, earliest/latest dates and the specific roles; no automatic scoring penalty or status change follows a theme.
- [ ] Suggested improvements link to verified gaps or cite the rejection text; they never claim a change guarantees a different outcome or insert unsupported experience.

### L2. Application velocity and engagement health check

**Design:** track weekly and monthly application counts, response rates, interview conversions, time spent per application, submission accuracy (corrections needed) and follow-up completion. Display current rate versus recent average with a trend; flag extended quiet periods and show actionable breakdowns (bottlenecks, high-effort steps, skipped follow-ups). All metrics need denominators and coverage notes; predictions remain research-only.

**Acceptance:**
- [ ] Velocity comparisons specify the comparison window and handle partial weeks, holidays and changed search activity; zero applications with zero suitable roles is not flagged as a drop.
- [ ] Response and conversion rates show denominators, date range and incomplete mailbox/status coverage; small samples and silence are never presented as employer verdicts.
- [ ] Time and accuracy measurements identify specific workflow steps and preserve operator decisions; no automatic application or target is created from a metric.

### L3. Skills-to-evidence mapping and gap prioritization

**Design:** for each recurring job requirement across high-fit roles, show which verified blocks provide evidence, which have no evidence yet, how often the gap appears and suggested evidence-building paths (project idea, simulation, course, volunteer opportunity) with realistic time, cost and resulting evidence type. The person decides whether to build evidence or change search focus; a gap alone never blocks an application.

**Acceptance:**
- [ ] Each requirement links to its source roles and dates; existing evidence cites the relevant block and placement, and missing evidence stays explicitly unknown.
- [ ] Suggestions include provider, time estimate, price and deliverable type (project, certificate, reference); completion is not automatically promoted to paid employment.
- [ ] Gap frequency counts only reviewed roles in a stated period; the person can dismiss, defer or accept suggestions without changing eligibility or scores.

### L4. Interview debrief capture and performance patterns

**Design:** after an interview (triggered by user or a confirmed stage), prompt for questions asked, topics covered, what went well, what didn't and what to improve. Store debriefs privately per profile with role link and date; surface patterns across interviews ("system design asked 4 times, only 1 prepared story") and recurring difficult topics. Optionally link patterns to story-bank gaps or practice resources. Never infer interview content from a job description or share a debrief externally without explicit export.

**Acceptance:**
- [ ] Debrief fields are all optional and user-entered; no question, performance rating or topic is fabricated from the job ad or inferred from an outcome.
- [ ] Patterns display sample size, date range and actual recorded topics; a topic appearing once is not labelled recurring, and an unanswered question is not automatically a failure.
- [ ] The user can edit, delete and export debriefs; they remain profile-scoped and do not enter evaluations, letters or model prompts by default.

### L5. Referral request assistant and relationship tracking

**Design:** when a connection works at a company where the person is applying or interested, show exactly what verified evidence can be shared, draft a specific, non-burdensome referral request citing the role and relevant blocks, and track who was asked, when, response and outcome. Optionally remind for gentle follow-up after a person-approved delay. The person reviews the draft, chooses the recipient and sends through their own method; no automatic connection request or message.

**Acceptance:**
- [ ] Every claim in a draft request traces to a verified block; unsupported skills and inflated titles are omitted, and the role link is confirmed current.
- [ ] The request is copy-only and never sent automatically; tracking records only explicit user entries, and reminders can be dismissed, snoozed or deleted.
- [ ] No email address from the network CSV is used; the person supplies or confirms contact method. Failed or declined requests do not penalize the connection or role.

### L6. Portfolio project suggester and evidence planning

**Design:** based on recurring gaps in high-fit roles (from L3), suggest specific portfolio projects that close 2-3 gaps simultaneously, take realistic time (8–40 hours), produce linkable/describable evidence and align with actual applied roles. Show existing similar candidate projects as examples where available; link to relevant tutorials, datasets or starter templates with provider and cost. The person decides whether to start, defer or dismiss; project completion is study/personal-project evidence, not paid employment.

**Acceptance:**
- [ ] Each suggestion cites the relevant gaps, target roles and sample size; time estimates are labelled approximate and based on disclosed sources or stated assumptions.
- [ ] Linked resources are current at suggestion time with provider and cost; broken, unavailable or changed resources show that state rather than promise access.
- [ ] Completed projects remain in the user's own project section; they never auto-populate employment history or claim employer/client payment without explicit verified evidence.

### L7. Pre-send application quality check

**Design:** before authorizing an application, show a reviewable quality summary: résumé staleness (days since last verified block), coverage of required versus preferred skills with evidence strength per requirement, identified risks (stale document, missing answers, untested configuration) and an optional operator-calibrated threshold suggestion. The check is informational; the person decides whether to send, defer and strengthen, or decline. No automatic rejection or score penalty.

**Acceptance:**
- [ ] Staleness, coverage and risks cite their measurement method, comparison date and data; missing or unavailable inputs yield "not measured", not a pass/fail verdict.
- [ ] Evidence strength reflects verified block recency, relevance and detail as recorded, not inferred performance; weak evidence never triggers unsupported claim insertion.
- [ ] The user can override any warning, adjust their own threshold and send; the check does not change existing policy gates, duplicate protection or ledger writes.

## 12. Workstream contracts, storage and rollout

### 11.1 Data ownership and security requirements

These are contracts, not instructions to create a parallel store where one already exists.

| Data | Authority and intended lifetime | Implementation requirement |
|---|---|---|
| Job listing, eligibility, salary, source observations | Generated from a named source and timestamp; user-supplied material is marked | Store separately from operator decisions; preserve raw source and null/unknown fields; re-fetch must not erase notes. |
| Preferences, notes, relationship links, interview drafts, offers | Operator-owned, per profile | Profile-scoped APIs, explicit edits/deletion, atomic writes and appropriate locks; define backup, sync and retention before rollout. |
| Interview event | Proposed from a source; confirmed by person | Preserve original time and zone, confirmation state and provenance; calendar sync may not grant third-party access to unrelated events. |
| Evidence, credentials, imported documents | User-controlled sensitive material | Minimum necessary retention and access, no implicit model or external transfer; deletion flow with clear limits and audit of exports. |
| Application receipt / submission ledger | Append-only record of an observed or explicitly recorded send | Do not replace `submission-ledger.json`, infer history or stamp current hashes onto old artefacts. Distinguish filename from observed bytes. |
| Provider keys / OAuth | Secret; optional configuration | Established encrypted secret storage, scoped tokens, revocation and redacted logs; API reports presence/status, not secret value. |

**Conceptual provenance record:** source type (`employer`, `board`, `operator`, `model`, `third party`), source reference, observed time, value and method/instrument when applicable. These fields are absent or unknown when not established; provenance alone does not verify truth. Use existing schemas first; adding fields requires a versioned schema change and contract tests across pipeline, server and dashboard.

**Failure and concurrency:** all integrations must return a specific unavailable/error state, preserve the last *dated* successful observation where appropriate and never signal success from an empty or failed run. Use existing locking/atomic-write patterns; retry and dedupe by stable event identity. Scheduling, refresh, sync and user edits must not overwrite one another or duplicate notifications/submissions. If a new cross-service event mechanism is needed, design it per workstream rather than introduce an unreviewed shared database.

### 12.2 Delivery sequence and decision gates

These are proposed priorities, not deadlines or approved spend. A separate design, implementation plan and review is required per workstream.

1. **Learn and improve faster:** L4 (interview debriefs) and L1 (rejection patterns) help extract value from existing opportunities with minimal new infrastructure.
2. **Build credible evidence:** L3 (skills-to-evidence mapping) and L6 (portfolio suggestions) address the "not enough X" bottleneck systematically.
3. **Leverage relationships:** L5 (referral assistant) exploits existing network data with proven callback impact.
4. **Protect active opportunities:** verify existing pack and reply workflows; consider A2, I1 and C1/C2. First measure missed or difficult steps.
5. **Discover suitable paid work:** D1/D2/D5 and D3, subject to source permissions and factual date checks.
6. **Protect trust:** T1, provenance improvements, S2 and S4. Do not enable unattended actions from unverified data.
7. **Remove repetitive work:** A1/A3, T3/T4 and mobile improvements in T5, extending rather than duplicating existing features.
8. **Monitor health:** L2 (velocity check) and L7 (quality check) support ongoing search sustainability.
9. **Build relationships and explore:** I2/I3, A5 and R1–R4; third-party data and disclosure require explicit consent.
10. **Explore later:** S3/S5, optional browser extension, external calendar integrations, alternative PDF rendering and paid providers only after an identified user need and separate approval.

No payment provider, hosting change, provider key, wider scraping schedule, new public endpoint, new unattended submission path or marketplace launch is authorised by this document. A visual prototype, legal/privacy review, access permissions or user testing may be necessary before selecting a workstream.

### 11.3 Verification and success criteria

Every workstream is complete only when its acceptance criteria and these cross-cutting checks pass:

- **Baseline and UX:** verify current behaviour and configuration first; test empty, typical and large datasets, screen-reader/keyboard and narrow screens. Document real performance measurements rather than a made-up latency target.
- **Truth and safety:** test missing blocks, changed blocks, incorrect placement, unsupported claims, old evaluations, stale files, adversarial job text and partial validation coverage. Prove no new path bypasses existing writers or application gates.
- **Ownership:** test two profiles and unauthenticated users for every new API, download, event and background run; ensure private network, correspondence and health-related information cannot leak into logs, another profile or an unapproved provider.
- **Deterministic correctness:** test empty denominators, daylight-saving transitions, unknown dates, conflicting sources, duplicate alerts, invalid/unsafe URLs, stale liveness, bad currency/salary periods, missing transport and interrupted retries.
- **External side effects:** test explicit consent, declined consent, permission revocation, idempotency, no accidental application/email/calendar send, and no secrets in responses. Test a dry run or mocked provider before using live credentials.
- **Migration and operations:** test legacy files without new fields, rollback without data loss, atomic writes, concurrent requests, sync ownership and current deployment paths. Never backfill confidence, date or sent evidence without evidence.
- **Learning features (L1-L7):** test operator-entered versus system-inferred data, small samples, privacy of debriefs and personal notes, pattern thresholds, evidence type boundaries (project vs employment), and no automatic claim insertion from suggestions.
- **Evaluation:** capture an agreed baseline and follow-up for time spent, opportunities reviewed, user corrections, actual confirmed outcomes and false exclusions. Report sample size and coverage; do not infer improvement from counts or compare channels causally without appropriate study design.

## 13. Traceability: original proposals

The numbers below are from the original 15-item discussion. The later `feature-roadmap-spec.md` reordered several items; its labels are mapped in the next table. “Covered” means specified here, **not implemented**.

| Original | Topic | Consolidated requirement |
|---:|---|---|
| 1 | Multidimensional scoring | S1 |
| 2 | Weighted keyword gap analysis | S2 |
| 3 | Résumé match rate | S2, explicitly keyword coverage, not ATS-passing probability |
| 4 | Résumé profile import | A1 |
| 5 | Deal-breaker filters | D2 |
| 6 | Career archetypes | S3 |
| 7 | Application funnel | T4, extending existing analytics |
| 8 | Interview briefing | I1 |
| 9 | Mock interviews | I2 |
| 10 | Alumni/network discovery | R2, respecting existing import safeguards |
| 11 | Salary benchmarking | S4 |
| 12 | Browser extension | D6 |
| 13 | Weekly digest | C2 |
| 14 | Autofill confidence | A3, coverage rather than confidence |
| 15 | Alert ingestion | D5 |

### Later roadmap numbering, for avoidance of doubt

| Roadmap feature | Consolidated requirement | Roadmap feature | Consolidated requirement |
|---:|---|---:|---|
| 1 | S1 | 9 | D2 |
| 2 | S2 | 10 | T4 |
| 3 | S2 | 11 | A3 |
| 4 | S3 | 12 | I1 |
| 5 | S4 | 13 | I2 |
| 6 | A1 | 14 | R2 |
| 7 | D6 | 15 | C2 |
| 8 | D5 | | |

### Additional gaps 16–35

| Gap | Topic | Consolidated requirement |
|---:|---|---|
| 16 | Calendar integration | C1 |
| 17 | Interview reminders | C2 |
| 18 | Timezones | C1 |
| 19 | Video link / meeting coordination | C1: employer-provided link; no automatic meeting or room creation |
| 20 | Relationship CRM | R2 |
| 21 | Warm introductions | R2 |
| 22 | Follow-up sequences | R3 |
| 23 | Relationship strength | R2: operator label, not inferred score |
| 24 | Employer response patterns | S5 |
| 25 | Hiring manager discovery | R1: uncertain identities remain uncertain |
| 26 | Direct outreach alongside portals | R3: user-controlled, no claimed ATS bypass or uplift |
| 27 | LinkedIn profile feedback | R4 |
| 28 | InMail drafts | R3 and R4: copy only, no automated messaging |
| 29 | Hiring velocity | D3/D4: observed age, not inferred intent or hiring speed |
| 30 | Ghost-job indicators | D4: observations only; no ghost-job verdict |
| 31 | Application timing | D3: terms-approved freshness, no claimed callback advantage |
| 32 | Success prediction | S5: research-only until validation and separate approval |
| 33 | Status from email | T3: proposal and confirmation |
| 34 | Offer comparison | S4 |
| 35 | Rejection patterns | T4 |

### New global research considerations

| Research idea | Consolidated requirement |
|---|---|
| 1. Graduate calendar | D1 |
| 2. Pre-send evidence and receipt | A2 |
| 3. Scam-safety review | T1 |
| 4. Interview action pack | I1 |
| 5. Eligibility evidence | D2 |
| 6. Gap-to-practice links | I3 |
| 7. Assessment record | I3 |
| 8. Evidence/credential wallet | A5 |
| 9. Adjustment resources | I4 |
| 10. Offers and pay rights | S4 |
| 11. Stated versus estimated pay | S4 |
| 12. Adjacent-career exploration | S3 |
| 13. Company research | T2 |
| 14. Candidate-controlled visibility | R4 and A5 |
| 15. Application timeline | T3 |
| 16. Remote eligibility | D2 |
| 17. Reversible matching feedback | S3 |
| 18. Graduate/event collections | D1 |

Other earlier ideas are also retained: manual form recording and assisted filling in D6; removing or packaging LaTeX in A4; mobile triage, similar roles and bulk actions in T5; document versioning and PDF pack export in A2; and alert-based intake in D5.

## 13. Evidence, corrections and exclusions

- The earlier claims of 2–5% portal responses, 10–15% direct responses, 3–5× improvements from applying within 24 hours, and exact research-source counts were not substantiated and are withdrawn. Vendor marketing and keyword coverage do not establish ATS screening probabilities.
- Existing code already covers parts of many proposals; [the repository evidence review](research/global-job-platforms-2026/sources/seeker-capability-review.md) and the [global landscape](research/global-job-platforms-2026/2026-11-06-landscape.md) explain observed support and research limitations. Neither proves what is currently enabled on the Pi.
- **Excluded:** fabricating candidate experience, automated LinkedIn connection requests, bypassing access restrictions, indiscriminate mass applications, automatic outreach, auto-publishing private data, predicting employer intent from silence, and automated meeting creation merely from email. A negotiation chatbot is not required; S4 provides factual offer comparison and external guidance instead.
- **Decision still required:** which workstream to implement first, whether any paid service or additional source access is wanted, and whether external calendar integration is worth its privacy cost. The existence of this spec grants none of those permissions.

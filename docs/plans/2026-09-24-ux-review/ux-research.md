# Seeker dashboard redesign: UX research brief

Researched 24 September 2026. Each principle is followed by the URL it comes from. Where a principle is my own inference from a source rather than something the source says, it is marked **(derived)**. Competitor claims mostly come from rival vendors' blogs, so each one names its source.

---

## 1. Onboarding and time to first value

1. **Show the few options most people need, and put the rest one step away.** Progressive disclosure "defers advanced or rarely used features to a secondary screen, making applications easier to learn and less error-prone."
   https://www.nngroup.com/articles/progressive-disclosure/
2. **Skip up-front tutorials and teach in context instead.** NN/g found that tutorials interrupt people, are quickly forgotten and do not make tasks faster. They can even make tasks feel harder. Where a tutorial is unavoidable, keep it short and optional, with a visible Skip.
   https://www.nngroup.com/articles/onboarding-tutorials/
3. **An empty state should say what is happening, teach, and link straight to the task.** NN/g's three guidelines are: communicate system status ("There are no records to display for the selected date range"), give learning cues, and "provide direct pathways … to getting started with key tasks".
   https://www.nngroup.com/articles/empty-state-interface-design/
4. **Ask one thing per page when the audience is not confident.** GOV.UK splits questions onto separate pages because "low-confidence users find them easier to use". It also finds these pages work better on mobile and handle errors and saved progress better.
   https://design-system.service.gov.uk/patterns/question-pages
5. **Fewer choices mean faster decisions.** Hick's Law: decision time rises with the number and complexity of choices. Laws of UX gives the example of Slack, which hides everything except the message box until new users have learned to send a message.
   https://lawsofux.com/hicks-law/ and https://lawsofux.com/cognitive-load/
6. **Never use placeholder text as a label or as an answer.** Placeholders "hurt usability more than help". They vanish while you type and are hard for users with visual or cognitive impairments. Labels belong outside the field.
   https://www.nngroup.com/articles/form-design-placeholders/
7. **Save text fields explicitly, save toggles immediately, and always confirm the save.** Primer: "When designing a form, start with an explicit saving pattern." Automatic saving is for imperative controls such as toggles, "when the user expects instant feedback". If the change is not visible on screen, confirm that it succeeded.
   https://primer.style/product/ui-patterns/saving/
8. **Validate when the user leaves a field, not while they type, and keep what they entered.** Baymard found inline validation shortens error recovery. It should fire when a field is finished, and a form must never discard the user's input.
   https://baymard.com/blog/inline-form-validation

## 2. Trust and transparency when automation acts for the user

1. **Say what the system can do, and how well.** These are HAX G1 and G2 of Microsoft's 18 Guidelines for Human-AI Interaction. They are grouped into four phases: at the start, during interaction, when things go wrong, and over time.
   https://www.microsoft.com/en-us/haxtoolkit/ai-guidelines/ (guideline names G1-G18 as listed at https://www.microsoft.com/en-us/haxtoolkit/library/page/3/)
2. **Say why the system did what it did (G11), and warn of consequences before an action (G16).** Provide global controls (G17), make dismissal and correction efficient (G8, G9), and notify users when behaviour changes (G18).
   https://www.microsoft.com/en-us/haxtoolkit/library/page/3/
3. **Help users calibrate their trust, not maximise it.** PAIR: "the user shouldn't trust the system completely. Rather … the user should know when to trust the system's predictions and when to apply their own judgement."
   https://pair.withgoogle.com/chapter/explainability-trust/
4. **Show confidence in categories, and explain things at the moment they happen.** PAIR recommends High, Medium and Low bands with guidance on what to do at each, and warns that "showing more granular confidence can be confusing if the impact isn't clear". It also says: "The perfect time to show explanations is in response to a user's action."
   https://pair.withgoogle.com/chapter/explainability-trust/
5. **Let users supervise automation and take control back.** PAIR's Feedback + Control chapter recommends that users can edit output or turn it off. For new or high-stakes situations, it recommends supervision over automating everything.
   https://pair.withgoogle.com/chapter/feedback-controls/
6. **Avoid automation surprise.** In human-factors research, automation surprise is the operator asking "what is it doing now, why did it do that, what will it do next?" It comes from gaps in the user's mental model combined with interfaces that fail to make the automation's current status and behaviour obvious.
   https://dl.acm.org/doi/10.1145/2702123.2702521 and https://www.researchgate.net/publication/270960170_Automation_surprises
7. **Keep the system's status visible, and always give the user a way out.** These are Nielsen heuristics #1 and #3. Status tells users "what the computer is up to at any time", and they need a "clearly marked emergency exit".
   https://www.nngroup.com/articles/visibility-system-status/ and https://www.nngroup.com/articles/user-control-and-freedom/
8. **Confirm only actions that are consequential and irreversible, and name the action.** Too many warnings train people to click through. Use specific button labels, not Yes/No. For the most dangerous operations, require a deliberate act such as typing a word.
   https://www.nngroup.com/articles/confirmation-dialog/
   NN/g's State of UX 2026 calls trust "a major design problem" for AI. It says building trust takes "transparency, control, consistency, and support when the system fails".
   https://www.nngroup.com/articles/state-of-ux-2026/

## 3. Dashboards and data tables

1. **A dashboard shows current status in one view.** Encode quantities with length and 2D position (bars, lines), which people read without effort. Avoid area encodings for comparisons.
   https://www.nngroup.com/articles/dashboards-preattentive/
2. **Tables serve four tasks: find, compare, view or edit one record, and act on records.** The first column should be a human-readable identifier. Filters should be "discoverable, quick, and powerful". Freeze the header row. Open a record in a non-modal side panel so the table stays in view. Support batch actions with checkboxes.
   https://www.nngroup.com/articles/data-tables/
3. **Match the type of message to its urgency.** An indicator, a validation and a notification are different things. Only notifications that need action should interrupt. Passive ones only inform.
   https://www.nngroup.com/articles/indicators-validations-notifications/
4. **Status trackers put the latest update first, in plain words, with dated history.** For long processes, give regular updates even if they carry little detail. Avoid back-end jargon.
   https://www.nngroup.com/articles/status-tracker-progress-update/
5. **Colour is never the only signal.** WCAG 1.4.1 (Level A): colour must not be "the only visual means of conveying information". Pair every status colour with a text label or an icon.
   https://www.w3.org/WAI/WCAG21/Understanding/use-of-color.html
6. **Mobile tables: lock the headers, let people choose a subset of columns, and show when there is more to scroll to.** Design the desktop table first. On a narrow screen only about two wordy columns fit.
   https://www.nngroup.com/articles/mobile-tables/
7. **A zero needs a reason (derived from heuristic #1).** A tile reading "0" gives no status unless it says why it is zero, and it becomes the automation-surprise case in §2.6.
   https://www.nngroup.com/articles/visibility-system-status/

## 4. Microcopy and UX writing

1. **Use plain English, sentences of 25 words or fewer, and the active voice.** GOV.UK: "1 in 6 adults in England have very poor literacy skills". Plain English also helps highly literate readers, who "prefer plain English". Use "buy", not "purchase".
   https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-language/
2. **Use sentence case.** GOV.UK style is "School holiday and term dates", not title case. NN/g's position is only "pick one capitalization style (sentence- or title-case) and stick to it". It also advises against all caps, which "negatively impacts legibility".
   https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/style-guides/a-to-z-style-guide/ and https://www.nngroup.com/articles/tabs-used-right/
3. **Clarity beats personality.** Mailchimp: "it's always more important to be clear than entertaining". Keep the voice constant and adjust the tone to the reader's state of mind.
   https://styleguide.mailchimp.com/voice-and-tone/ and https://styleguide.mailchimp.com/writing-principles/
4. **Error messages say what went wrong and how to fix it, in the user's words.** Use visible, redundant indicators that do not rely on colour alone. Do not show an error before the user has made one.
   https://www.nngroup.com/articles/error-message-guidelines/ and https://www.nngroup.com/articles/hostile-error-messages/
5. **Be specific ("Missing '@' in email address"), not generic ("Invalid input").**
   https://baymard.com/blog/inline-form-validation
6. **Label buttons with the action they perform ("Delete file" / "Keep file"), not "OK" or "Yes".**
   https://www.nngroup.com/articles/confirmation-dialog/

## 5. A minimalist, professional visual system

1. **Pick values from a fixed scale.** Refactoring UI recommends a constrained spacing and sizing scale rather than ad-hoc values. It also says to have 8–10 greys, because "almost all of a UI is grey".
   https://refactoringui.com/ (principles summarised in https://github.com/simonstadlinger/zettelkasten/blob/master/books/refactoring-ui/spacing-sizing-system.md)
2. **Use an 8-point spacing base.** Material 3: "Spacing units follow an 8dp scale". Material also names its colour roles (surface, primary, container, and "on-" colours for text drawn on top of each).
   https://m3.material.io/styles/spacing/overview and https://m3.material.io/styles/color/roles
3. **Give every colour a role, and switch themes by changing the tokens.** Primer's functional tokens (such as `bg-default` and `border-muted`) reference base tokens and "respect color modes". shadcn/ui pairs each background with a foreground (`--primary` with `--primary-foreground`) and redefines the same variables under `.dark`.
   https://primer.style/foundations/color/overview/ and https://ui.shadcn.com/docs/theming
4. **A 12-step scale gives each step a job.** Radix: steps 1–2 are app backgrounds, 3–5 component states, 6–8 borders, 9–10 solid fills, 11–12 text. Every step has a matched dark variant.
   https://www.radix-ui.com/colors/docs/palette-composition/understanding-the-scale
5. **Keep neutrals calm and chrome dim.** Linear's 2026 refresh made navigation "slightly dimmer, allowing the main content area to stand out". It also made headers consistent across views and moved to a warmer, less saturated grey.
   https://linear.app/now/behind-the-latest-design-refresh and https://linear.app/changelog/2026-03-12-ui-refresh
6. **Use disciplined monochrome with one accent.** Vercel's Geist is essentially black, white and grey, with blue reserved for links and red and amber for errors and warnings. It uses a sans face plus a mono face for metadata.
   https://vercel.com/geist/introduction and https://vercel.com/geist/typography
7. **Make focus visible and keep it uncovered.** WCAG 2.2 SC 2.4.11 Focus Not Obscured (Minimum) is **AA**: a focused element must be at least partly visible. SC 2.4.13 Focus Appearance is **AAA**, so it is an aspiration rather than a requirement. Focus rings must still meet 1.4.11 Non-text Contrast (3:1).
   https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html , https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html , https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html

## 6. Competitors

**Onboarding flows are short and front-load the screening answers.**
- **LoopCV**, from its own blog: (1) create an account and upload a CV, (2) define a "loop" (title, location, CV), (3) choose **auto-apply or review-first**, (4) daily scanning starts. It claims about five minutes. The mode is set per search and can be switched at any time. The tracker shows "where, when, which CV version, current status".
  https://blog.loopcv.pro/how-loopcv-works/ and https://www.loopcv.pro/manual/
- **JobCopilot**, per Adzuna and third-party pages: upload a resume, answer the common screening questions (salary, work authorisation, notice), then set titles, locations and industries. Setup takes 15–30 minutes. The caps are 20 or 50 applications a day depending on plan. There is start, pause and stop, and the agent **pauses itself if the user does not check in within 60 days**. The tracker is kanban-style.
  https://www.adzuna.co.uk/blog/jobcopilot-review-alternatives/ and https://jobboardsearch.com/auto-apply
- **Simplify Copilot** is an autofill browser extension, not an agent that submits. It fills known fields from the profile on 100+ ATS types (Workday, Greenhouse, Lever…). The user presses submit.
  https://help.simplify.jobs/articles/1749022-installing-and-setting-up-copilot and https://simplify.jobs/copilot
- **Teal and Huntr** are trackers. Huntr uses a kanban board (Saved → Applied → Interviewing → Offer) with a contact CRM on each card. Teal uses a list or table with more fields and adds resume keyword matching. This comparison is from Huntr's own blog.
  https://huntr.co/blog/huntr-vs-teal
- **Sonara** shut down on 1 February 2024 because of funding, and BOLD later relaunched it, per third-party write-ups. Users reported poor matching and application errors.
  https://www.remotejobassistant.com/blog/sonara-ai-review and https://www.tealhq.com/post/sonara-review

**What users complain about:**
- **LazyApply** has a Trustpilot score of **2.1/5 from 110 reviews**, fetched 24 Sep 2026. Other sources report figures between 1.9 and 2.4. Complaints include automation that fails ("could not even enter my First Name"), a Gmail-only restriction not disclosed at signup, unanswered support, and refunds. LoopCV, a competitor, summarises the recurring complaints on Trustpilot and Reddit as "answers filled incorrectly on screening questions" and "skipped or mis-filled applications". It advises users to "verify the answers it gave". Other third-party reviews report applications sent to irrelevant roles.
  https://www.trustpilot.com/review/lazyapply.com and https://blog.loopcv.pro/lazyapply-review/
- **AIApply** has a Trustpilot score of **4.2/5 from 1,821 reviews**, fetched 24 Sep 2026. Negative reviews cite applications sent to irrelevant roles, cover letters with outdated resume information, credits running out quickly, and charges after cancellation. The claim of a Trustpilot integrity warning comes from third-party blogs only; I could not confirm it on the page.
  https://www.trustpilot.com/review/aiapply.co and https://www.wobo.ai/blog/aiapply-review/
- **Across the category**, NBC News and Yahoo News coverage report that recruiters are flooded with generic AI applications. One LazyApply user applied to about 5,000 jobs and got about 20 interviews.
  https://www.nbcnews.com/tech/innovation/ai-making-job-applications-easier-creating-another-problem-rcna179683 and https://www.yahoo.com/news/articles/chatbots-sent-jobs-market-chaos-050000992.html

The pattern: competitors sell **volume**, and the complaints are about **relevance, fabrication and opaque billing or control**. That is the gap Seeker can occupy.

---

## Implications for Seeker

Each decision below is framed to work with Seeker's existing rules in CLAUDE.md, not against them.

1. **The home screen answers "what is it doing, why, and what next" (HAX G11, automation surprise).** Show a status line at the top, for example: "Applying is on. Sent 3 of 8 today on SEEK. Next run tonight at 2am." This replaces a row of KPI tiles that open on zeros. The "of 8" must be `effectiveDailyCap`, the minimum of `dailyCap` and the SEEK per-board cap. It must never be `dailyCap` on its own.
2. **Never show a bare zero; name the binding constraint.** "0 sent" must say which of these applied: applying is off; applying is on but no consent is recorded (`consentBlocked`); no SEEK session was ever captured, or the session has expired; nothing cleared the score threshold; waiting for a cover letter (`skipped_no_letter`); the daily cap was reached; or the form-read cap was reached. For example: "Nothing sent: of 37 live SEEK roles, the best scored 60." This is the "quiet night" failure CLAUDE.md warns about, and fixing it is the single highest-value change.
3. **Be honest about what is sent and what is prepared.** Split roles into **Sent for you (SEEK)** and **Ready for you to send** (employer boards, with letter and resume attached). Never use copy like "it applies for you" across the board. This honesty, together with the score thresholds and the no-fabrication guarantee, is the contrast with LazyApply and AIApply. Put it in the positioning copy.
4. **Keep both gates on consent to auto-apply; improve the wording, not the number of steps.** Show the consent paragraph in plain English under 25 words per sentence, then the typed phrase. NN/g reserves typed confirmation for exactly this class of action, and HAX G16 asks for consequences up front. Rewording the paragraph changes its digest, so every profile that has already agreed will see "the wording has changed since you agreed". Treat a copy edit here as a release, not a tweak.
5. **Pause instead of undo.** A sent application cannot be recalled, so say so plainly next to the switch. Put a one-click **Pause applying** in the top bar on every page (HAX G17, heuristic #3). This is deliberately asymmetric: turning applying back on sets `enabled` again, so Resume goes back through the typed-phrase gate. Pausing is one click and resuming is not. Do not build a symmetric toggle. Keep a visible submission log (time, employer, role, resume and letter used), laid out like an NN/g status tracker.
6. **Build setup as a computed checklist on a single "Get started" page.** Every step's state comes from `readiness`/`setup-guide`, and there is no "mark done" button. Each step links straight to its task (NN/g empty states). Replace any tour with contextual hints.
7. **Show "Not answered yet" for `[PLACEHOLDER]` values, never grey placeholder text that looks like an answer.** Labels sit above fields. Use a distinct amber "Not answered yet" chip, with the USER.md caution text shown read-only beside the field.
8. **Save explicitly in the Operator Profile form, with toggles saving instantly (Primer).** Show a clear inline "Saved" confirmation. Never autosave an empty field, because the server rejects blanks. Validate when the user leaves the field, and keep what they typed.
9. **Show score bands with the instrument that produced them.** Use Strong, Possible or Weak, with the number secondary (PAIR categorical confidence). Always label the scorer (for example, "Scored by Claude" or "Estimated by keyword match"), because scores from different `scored_by` values are not comparable.
10. **Every match explains itself in context.** When a row is opened, the side panel shows which USER.md blocks matched, the gap analysis, and the documents generated. That is PAIR's "explain in response to a user's action", and it follows NN/g's advice to open records in a non-modal panel. The panel also shows the document's staleness verdict (current, stale or unknown), and "unknown" is never displayed as current.
11. **Mailbox signals are proposals.** Show "The employer wrote: '…'. Mark as Rejected?" with the quoted sentence and one click to accept (HAX G9 and G11). The status never changes on its own.
12. **Table defaults:** role and employer in the first column, a sticky header, sortable score, filter chips (track, status, board, "needs you"), row actions on hover or in a kebab menu, and batch archive. Below about 640px, each row becomes a card showing role, employer, score band, status and a single primary action.
13. **Status colours always come with a text label (WCAG 1.4.1).** Use neutral for New, blue for In progress, green for Sent or Offer, amber for Needs you, and red only for errors and genuine blocks. Keep red for errors so it keeps its meaning (NN/g hostile patterns).
14. **Visual tokens:** a 4/8px spacing scale; a type scale of about 12/14/16/20/24/32; one accent colour; a 12-step neutral scale in the Radix or Primer style with paired dark-mode tokens; dimmed navigation in the style of Linear; and a 2px focus ring at 3:1 or better that sticky headers never cover (WCAG 2.4.11).
15. **Microcopy rules:** sentence case everywhere, plain words ("Send", not "Submit application"), active voice, and errors that name the fix ("Your SEEK sign-in expired. Sign in again to resume applying.").

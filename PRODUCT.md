# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The operator, a recent university graduate looking for software, data, actuarial and insurance or finance work in Sydney. He opens the dashboard mostly on a laptop, once or twice a day: to see what the overnight run found and sent, to read and decide on scored roles, and to pick up the documents for roles he applies to by hand. The site also serves a few other accounts (friends with their own profiles), who did not build it and meet it cold; the server keeps every account to its own profiles.

## Product Purpose

Seeker is an autonomous job search. For each profile it scrapes the boards nightly (SEEK, Jora, Workforce Australia, employers' own ATS boards, UNSW Connect, Employment Hero and others), scores every role against the person's verified experience in `profiles/<slug>/USER.md`, writes a tailored resume and cover letter above a threshold, sends SEEK Quick Apply applications unattended within a standing policy, and hands over every other role with its documents and form answers for the person to send. Success is applications that are true, well matched and sent on time, with the person spending their attention on decisions rather than on finding and formatting.

## Positioning

Every claim Seeker makes about a person is traceable to a block in their own Source of Truth, and the system refuses rather than guesses: a gap stays a gap, an estimate is labelled as one, a role it cannot send is handed over rather than half-sent. The dashboard is where that evidence is shown: the score's working, the gaps, the cited blocks, which instrument scored it, and why something was refused.

## Operating Context

- A daily rhythm: the nightly run at 09:10 on a Raspberry Pi, apply cycles at 13:00, 16:00, 19:00 and 22:00, and the person checking in between.
- Jobs are triaged from a table of thousands of scored roles (filtered by status, board, eligibility and search text), then opened one at a time to read the score's working and pick up the resume and cover letter PDFs.
- Roles nothing can send are applied to by hand on the employer's form, then marked "I sent it".
- Replies arrive by email; the To do page lists the ones asking for something.
- Home is a Sydney suburb (USER.md `- Location:`); the operator will work in Sydney only.

## Capabilities and Constraints

- React 18 + Vite + Tailwind 3 single-page app (`dashboard/`), hash-routed, served by an Express server on the Pi. React and react-dom are the only runtime dependencies.
- Design tokens live in `dashboard/tailwind.config.js` and `dashboard/src/index.css`; the kit is `dashboard/src/ui/`; `dashboard/test/design-lint.test.ts` holds the rules at zero (no arbitrary text sizes, no hex in a className, only defined brand shades, no native confirm/prompt, no removed focus outline).
- The jobs table is windowed for thousands of rows and needs a uniform row height.
- Light only. Dark tokens were defined in `index.css` but no component used them, so the app has never rendered dark; whether to build a dark scheme is undecided.
- The dashboard never writes pipeline artefacts; operator-owned files are written only through the server's endpoints.
- No control may be added that sends an application, turns applying on without the consent gate, or reads back a stored key.

## Brand Commitments

- Name: Seeker. No logo beyond a wordmark.
- Voice: plain, exact Australian English; says what happened and what to do next; never claims more than the evidence shows; no hype, no exclamation marks.
- Explanations stay available but move off the main surface: short labels and one-line hints on screen, the longer reasoning in small "Why?" disclosures. Factual copy is not deleted (decided by Danny, 14 October 2026).

## Evidence on Hand

- Real data on the Pi: about 12,900 scored roles for danny, documents, the submission ledger, run reports. Screens should be judged against that volume, not against an empty profile.
- No testimonials, customers or metrics for marketing exist, and none may be invented.

## Product Principles

1. Evidence before conclusion: a score shows its working, a refusal shows its reason, an estimate says it is one.
2. An absence is never shown as a fact: null is "not measured", never 0; an empty list says which kind of empty it is.
3. The person decides; the system prepares. Nothing infers a status, a stage or an authorisation.
4. Calm by default, loud only when something stops the search: one red state at a time.
5. Dense enough to triage thousands of roles at a desk without scrolling sideways.

## Accessibility & Inclusion

WCAG 2.2 AA: 4.5:1 text contrast, 3:1 for controls and focus rings, visible focus on every interactive element, colour never the only signal, reduced motion honoured.

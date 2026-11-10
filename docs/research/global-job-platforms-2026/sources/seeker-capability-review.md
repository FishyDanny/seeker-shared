# Seeker capability review
- Source: repository source and documentation, inspected 2026-11-06, no live Pi test and no private profile data.
- Citations: `pipeline/src/contact-provider.ts`, `pipeline/src/contact-verify.ts`, `server/src/outreach.ts`, `server/src/network.ts`, `dashboard/src/components/NetworkPanel.tsx`, `dashboard/src/components/InterviewMode.tsx`, `pipeline/src/prep-docs.ts`, `pipeline/src/ingest-email.ts`, `server/src/intake.ts`, `server/src/analytics.ts`, `pipeline/src/email-signals.ts`, `pipeline/src/liveness.ts`, `pipeline/src/apply/local-gates.ts`, `deploy/seeker-daily.timer`.
- Existing: Hunter integration, known-versus-guessed contact handling, outreach drafts, LinkedIn CSV matching, interview prep, status proposals, reminders, funnel analytics, email intake and freshness/liveness gates.
- Unknown: live configuration and efficacy. A source review does not prove production state.

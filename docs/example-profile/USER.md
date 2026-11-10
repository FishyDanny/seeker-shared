# USER.md — Source of Truth (Sam Okonkwo, data analysis)

> **This is a worked example, and Sam Okonkwo does not exist.**
>
> Everything below is invented to show the shape of the file. Copy the structure,
> never the content — a block here would be a fabrication in your profile, which
> is the one thing this system exists to make impossible.
>
> Lines starting with `>` are blockquotes. **Nothing in a blockquote is ever
> rendered into a resume, a letter or a form.** That is where a note to yourself
> belongs. Everything outside one can end up in a document an employer reads,
> word for word — including a note you meant only for yourself.

## Operator Profile

- Preferred name: Sam
- Pronouns: they/them
- Location: Melbourne VIC
- Phone: 04XX XXX XXX
- Email: sam.okonkwo@example.com
- Work rights: Australian citizen. No sponsorship required.
- Seniority: early career — two years of paid analysis work
- Target roles: data analyst, business analyst, reporting analyst
- Salary expectations: [PLACEHOLDER]
- Resume contact line: Sam Okonkwo · Melbourne VIC · sam.okonkwo@example.com · 04XX XXX XXX
- Resume summary: Data analyst with two years building reporting for a
  logistics operator, working in SQL, Python and Power BI.

> `[PLACEHOLDER]` means *not settled yet*, and it is honest. A block containing
> one is treated as unavailable and will not be cited. Nothing will guess a
> number for you, and an application that needs one will stop and ask rather
> than fill it in.
>
> The two `Resume ...` lines above and the `## Education` section below are
> copied into documents **with no filtering at all**. An editorial note on any of
> them is printed on something an employer reads. Put notes in a blockquote.

## Education

- Bachelor of Commerce (Business Analytics), University of Melbourne, 2021–2023

---

## Achievement blocks

> Each block has an id that never changes, even when the facts inside it do. Ids
> are keys, not claims: they are recorded in every document written from them, so
> renaming one breaks the trail that proves where a sentence came from.
>
> The **prefix is load-bearing** and decides which heading a block may appear
> under:
>
> - `block:work-*` — paid employment. May appear under EXPERIENCE.
> - `block:study-*` — university coursework. PROJECTS or EDUCATION only, and it
>   must name the course.
> - `block:extracurricular-*` — unpaid or student-society work. LEADERSHIP or
>   PROJECTS only, and it must say it was unpaid.
>
> Putting coursework under EXPERIENCE is a fabrication even when every fact in it
> is true, because the placement is itself a claim. `npm run placement` checks
> this mechanically and errors.

### block:work-northbridge-analyst
- Role: Data Analyst — Northbridge Logistics, Melbourne VIC
- Section: experience
- Started: March 2024 – present
- Stack: SQL (PostgreSQL), Python (pandas), Power BI, dbt, Airflow
- Metrics (VERIFIED): owns the daily operations reporting for a fleet of 120
  vehicles. Rebuilt the on-time-delivery report from a spreadsheet somebody
  maintained by hand into a dbt model refreshed hourly, cutting the time to
  produce it from 3 hours a day to nothing. Found and corrected a duplicate-join
  error that had been overstating completed deliveries by 4% for eleven months.
  Built 6 Power BI dashboards used weekly by the operations and finance teams.
- Tags: sql, python, power-bi, dbt, airflow, reporting, logistics, data-quality

> **Numbers are sacred.** 120 vehicles, 3 hours, 4%, eleven months, 6 dashboards
> — every one of those may appear in a resume, and no other number may.
> `validate.ts` mechanically rejects any figure in a generated document that
> does not appear in this file. If an ad asks for experience with a fleet of
> 5,000 and yours is 120, that is a gap and it will be listed as one. It will
> not be rounded up and it will not be implied away.

### block:work-cafe-shift-supervisor
- Role: Shift Supervisor — Halcyon Coffee, Carlton VIC
- Section: experience
- Started: June 2022 – February 2024, part-time
- Metrics (VERIFIED): supervised a team of 4 across weekend trade. Wrote the
  rosters and handled cash reconciliation at close.
- Tags: leadership, rostering, customer-service

> Unrelated work belongs in the file. It is paid employment, it is honest, and
> the scoring step decides when it is worth including — which is more often than
> people expect for early-career applications, and never for a senior data role.
> Leaving it out to keep the file "on topic" only removes a choice.

### block:study-supply-chain-forecasting
- Course: BUSA30012 Applied Forecasting, University of Melbourne
- Section: projects
- Period: July 2023 – October 2023
- Stack: Python (statsmodels), R
- Metrics (VERIFIED): built a seasonal ARIMA model forecasting weekly demand for
  a public retail dataset, and compared it against a naive baseline across 3
  years of held-out data. Wrote the 4,000-word report. Graded 87.
- Tags: forecasting, python, r, time-series, statistics

> `Section: projects`, and the `Course:` line names the subject. Both are
> required for coursework, and the second is what stops a reader mistaking a
> university project for a job.

### block:extracurricular-datasoc-treasurer
- Role: Treasurer (unpaid) — Melbourne Data Science Society
- Section: leadership
- Period: February 2023 – November 2023
- Metrics (VERIFIED): managed a budget of $9,000 across 11 events. Moved the
  society's expense tracking off a shared spreadsheet onto a reconciled ledger,
  which cut the end-of-year audit from two evenings to one.
- Tags: leadership, budgeting, events, volunteering

> `(unpaid)` in the role line, and `Section: leadership`. Unpaid work is worth
> including and is never presented as employment.

### block:work-northbridge-cloud-migration
- Role: Data Analyst — Northbridge Logistics, Melbourne VIC
- Section: experience
- Started: [PLACEHOLDER — Sam has not settled the dates for this piece of work]
- Metrics (VERIFIED): [PLACEHOLDER]
- Tags: migration, aws

> A deliberately unfinished block, to show what one looks like. It has
> placeholders, so it is **unavailable**: nothing will cite it, no resume will
> mention it, and no letter will refer to it. `npm run readiness` lists it.
>
> This is the right way to record work you have not written up yet. The wrong way
> is to leave it out entirely and forget it happened — see `docs/checks.md` on
> the one failure no check can catch, and the block mirror on `#/setup` that
> exists to put it in front of you.

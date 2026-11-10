# USER.md — Source of Truth (Sample Person, fixture)

> A fixture for `server/test/sot-append.test.ts`, which reads it when the real
> profiles are not in the checkout (they are gitignored, so a clean worktree and
> CI never have them). Nobody real: every name, employer and number below is
> invented. It copies the SHAPES the real files use, measured on 21 October
> 2026, because a parser fails on shapes rather than on content: block headings
> at h3 only, ids cited inside guidance blockquotes, in backticks, in bold
> bullets and in indented continuation lines, and plain h2/h3 section headings
> between the blocks. Keep every one of those shapes when editing it; the test
> asserts each is present.

## Operator Profile

- Name: Sample Person
- Email: sample.person@example.com
- Location: Exampleton NSW
- Leave off resumes and letters: `block:extracurricular-sample-club`
- **Strongest evidence:** `block:work-sample-analyst` and `block:study-sample-capstone`
  (both cited by the positioning note below; neither mention is a declaration).

> Positioning note. Lead with `block:work-sample-analyst`; the capstone
> (block:study-sample-capstone) is coursework and stays under PROJECTS.
> Never cite block:work-sample-retail for a technical role.

## Education

- Bachelor of Examples, Example University, completed November 2025

### Results

- Distinction average (fixture only)

## Achievement Blocks

### Paid work

### block:work-sample-analyst

- Role: Data Analyst — Example Pty Ltd, February 2024 to present
- Section: experience
- Metrics (VERIFIED): reduced a monthly report from 3 days to 4 hours
  - Supporting detail, see block:work-sample-analyst-tools for the stack.

### block:work-sample-analyst-tools

- Role: Data Analyst — Example Pty Ltd (tools)
- Section: experience
- Stack (VERIFIED): SQL, Python, a spreadsheet nobody else could maintain

### block:work-sample-retail

- Role: Retail Assistant — Example Store, 2021 to 2023
- Section: experience
- Metrics (VERIFIED): trained 2 new starters

> This is a paid role outside the field. Cite it as `block:work-sample-retail`
> only where the ad asks for customer service.

### Coursework and unpaid work

### block:study-sample-capstone

- Course: EXMP3001 Example Capstone
- Section: projects
- Metrics (VERIFIED): a model scoring 0.81 on a held-out set

### block:extracurricular-sample-club

- Role: Treasurer (unpaid) — Example Society
- Section: leadership
- Metrics (VERIFIED): ran a budget of $2,000

## Notes for writers

> Mentions of ids in prose, like **block:work-sample-analyst** here, are
> citations. Only a heading declares a block.

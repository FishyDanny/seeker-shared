---
version: 1
slug: "dashboard-src-app-tsx"
primary_target: "dashboard/src/App.tsx"
related_targets: ["dashboard/src/components/JobTable.tsx","dashboard/src/components/JobDetail.tsx","dashboard/src/components/SideNav.tsx"]
---

## Scope

The signed-in Seeker dashboard (`dashboard/`): the shell and rail, the Jobs page (the old Today and Jobs entries merged), the jobs table, and a role's own page. Every other screen inherits the world through the tokens and the kit. Visitor mode: Operate.

## Audience and task

Danny, at a laptop, once or twice a day: see what the overnight run did, triage scored roles without scrolling sideways, open one, take its resume and cover letter, read why it scored what it scored, then open the employer's form. Constraints: thousands of rows (windowed, uniform row height), WCAG 2.2 AA, design-lint rules, nothing that sends an application.

## Direction contract

THESIS: Seeker is a record you can audit, so it is set out the way the best Australian public digital services set out a service: plain words, one task list per application, status as a word in a tag, nothing hidden. It refuses the SaaS card grid with one blue accent and an icon sidebar.

OWN-WORLD: A deep ink rail (#0B1716 to #15211F) holds the shell; content sits on a cool ground (#F4F7F6) with white working surfaces. One numbered ink-tinted neutral ramp is the only grey (raise from the exposure record). Action is a deep eucalyptus teal; focus is a wattle-yellow block with a dark inner ring, the same yellow marking "you are here" on the rail. State colours do jobs only: sent green, closing amber, stopped red, restricted violet, each always paired with its word. Public Sans throughout, set plainly, tabular figures in every number column. Small radii, 1px rules, no shadows on surfaces.

STORY: The visitor sees in one line whether last night worked, scans scored roles where fit is drawn on a fixed five-step weight ramp before the number is read (raise from the star atlas), opens one, and finds the same sections in the same places on every role (raise from the botanical folio).

FIRST VIEWPORT: Rail left (Launchpad, Jobs, To do, Special requests, Applications, Profile, Settings). Main: "Jobs" heading with the updated time and Refresh at right; one overnight notice line (applying state, sent today of cap, last search counts, replies waiting); tabs (Roles, Overnight, Scraped ads, Analytics, Outcomes, Runs, Find in documents); filters (search, status tabs, Found on, Only roles open to me); then the table in fixed columns: Fit, Role (wraps to two lines, tags on the line under it), Employer (wraps, salary under), Location with "(14 km)" from home, Found (from 1280px), Closes (from 1536px), and Status with the Resume and Letter links under it. Closes is a column only on wide screens because the date is typed by hand and absent on 8,192 of 8,252 roles; where it exists it shows as a tag in the role's line at every width. At 1024px Found and Closes give their width to Role, which is what the request is about; below 1024px the rows are cards. The primary action of a role is opening it from its title. A role page opens on its title block, then the signature task list.

FORM: Plain-Language Public Service, number 6 on the ordered list, seed key aa411979. Signature move: each role's application is a public-service task list (Resume, Cover letter, Application form, Follow-up), each line a plain status tag and its action, followed by the sections in the order Danny set: documents, Why this score with Gaps, Talking points, the application form, Follow-up, Timeline, then the rest. Destructive actions sit apart behind empty space (raise from the developer console). Selecting rows dims the rest of the table (raise from the streaming wall).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- Dark mode: the app has never rendered dark (the dark tokens existed and nothing used them). Light only for this build; decide later whether a dark ramp is wanted.
- Screens outside the Jobs page and a role's page keep their structure and long copy; only their tokens change in this build.

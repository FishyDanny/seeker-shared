# USER.md — Test Person

> A reduced copy of the SHAPE of profiles/danny/USER.md as it stood on 22
> October 2026, for the letter and document checks (final review B). It is a
> test fixture and not a profile: the contact details are invented, the marks
> and the long provenance notes are cut, and nothing reads it but the tests.
> What is kept is what the checks turn on, and each was the cause of a finding:
>
> - every Role line, which is where `recordNames` reads his own names from
>   (Minishift's "SaaS" and Super Compare's "Australian" were read as his);
> - figures 1 to 20, 25 to 29, 31, 32, 40, 50, 100, 150, 300, 500, 1,000 and
>   10,000 among others, "15" and "16" with them, so a digit check passes most
>   small numbers whatever they count (the old fixture held only "100" and hid
>   an employer's figure passing as his);
> - the road-safety block's caution, which writes in words the figure it says
>   must never be quotable ("a hundred thousand");
> - the Operator Profile's "about four years of practice" caution and the
>   blockquote's "two months and five days", which are no record of a duration;
> - Minishift's "for eight months", which is one.

## Operator Profile

- Name: Test Person
- Location: Ashfield, NSW 2131, Australia
- Phone: 0412345678
- Email: test.person@example.com
- Resume summary: Computer Science and Actuarial Studies graduate (UNSW, December
  2025) with paid software engineering experience at Harbourline Tax: built a
  client-facing platform and moved the company off bought SaaS onto bespoke
  systems. Builds in TypeScript, React, Python and PostgreSQL, and has applied
  machine learning and econometrics to real datasets. Available to start
  immediately.
- Software development experience, for "how many years" application questions:
  **about four years of practice since January 2022**, and **about three months
  of paid professional employment** (Harbourline Tax, from 1 June 2026).
  Answer a bare "years of experience" question with **four years**, because these
  fields ask about experience rather than employment and the practice is real.
  Never let that become a claim of four years of *employment* as a developer.
  If a form distinguishes professional or commercial experience, the answer
  there is under one year.
- Years as a software developer: **three years**. It answers SEEK's "How many
  years' experience do you have as a [role]?" when the role is a software one.
- AI-assisted development, for "how many years" application questions:
  **three years**. This is tooling fluency, not a claim of employment.
- Graduation: **December 2025.** UNSW, Bachelor of Science (Computer Science) and
  Bachelor of Actuarial Studies.
- Work rights: Australian citizen (no sponsorship required).
- Availability: **Available to start immediately.**

> **Resolved 7 August 2026 — the person ruled "three months".** He was shown that
> 1 June to 5 August 2026 is two months and five days. The "three months"
> phrasing is for the free-text experience field only.

## Education

### University of New South Wales — Sydney, NSW

Bachelor of Science (Computer Science) & Bachelor of Actuarial Studies.
February 2022 – December 2025.

Mathematics for Actuarial Studies and Finance 1A and 1B (MATH1151, MATH1251),
Microeconomics 1 and Macroeconomics 1 (ECON1101, ECON1102).

## Achievement Blocks

### block:harbourlinetax-systems-developer
- Role: Software Engineer — Harbourline Tax (Harbourline Group), Homebush NSW
- Section: experience
- Started: 1 June 2026 – 5 August 2026
- Stack: TypeScript, React, Python, MongoDB, Redis, Railway, AWS (EC2, Lambda,
  S3), Cloudflare, Azure AD, OCR
- Metrics (VERIFIED): builds internal tooling and outward-facing platforms by
  connecting systems to each other. Built harbourline.example, a client-facing
  platform where property clients view their reports and track expenses and
  events. Migrated the company's Zapier workflows to self-hosted n8n, cutting
  subscription cost and giving the team room to extend the workflows themselves.
  Replaced WPForms with a bespoke in-house forms system.
- **No numbers exist for this block.** Describe the scope, never invent a metric.

### block:roster-management-capstone
- Role: UNSW Capstone Project — Roster Management System (Sep 2025 – Dec 2025)
- Section: projects
- Stack: Python, TypeScript, React, Node.js, PostgreSQL, Supabase
- Metrics (VERIFIED): built a full-stack scheduling system automating rostering
  for teams of 50+ people, with a five-person COMP3900 project team; implemented
  shift trading, bidding, and availability constraint algorithms; achieved 100%
  test coverage through unit and integration testing; deployed to production.

### block:road-safety-ml
- Role: UNSW Machine Learning Project (ACTL3143) — Road Safety Risk Prediction (May 2025 – Aug 2025)
- Section: projects
- Metrics (VERIFIED): binary classification over 57,430 Australian road-fatality
  records (Australian Road Deaths Database, January 1989 - May 2025); the Random
  Forest reached 80% AUC-ROC (0.8062) and an F1-score of 0.7058 on the test set.
- **Corrected 27 September 2026 from his own report.** This block overstated the
  dataset as more than a hundred thousand traffic incidents, and that figure is
  deliberately not written here: `validate.ts` accepts any number this file
  contains, so quoting it would keep it quotable.

### block:trading-system
- Role: Personal Project — Automated Stock Trading System (Feb 2025 – May 2025)
- Section: projects
- Metrics (VERIFIED): built an algorithmic trading system processing real-time
  market data, returning 6-9% portfolio growth in paper trading.

### block:recipebrowser
- Role: Personal Project — RecipeBrowser, social recipe sharing platform
- Section: projects
- Stack: Next.js 16 (App Router), TypeScript (strict), PostgreSQL, Prisma
- Metrics (VERIFIED): full-stack application with session-based authentication,
  recipe CRUD with photo upload, and social features.

### block:jobautoapp
- Role: Personal Project — JobAutoApp, job application automation tool
- Section: projects
- Metrics (VERIFIED): built a personal productivity tool that scrapes job boards
  and tracks a status pipeline with dashboard analytics.

### block:file-sharing-server
- Role: Network Programming Project — Simple File Sharing Server
- Section: projects
- Stack: Python 3, socket, threading
- Metrics (VERIFIED): built a multi-threaded peer-to-peer file sharing application
  over TCP with heartbeat monitoring.

### block:northwind-technologies
- Role: Personal Project — Northwind Technologies, product studio template
- Section: projects
- Metrics (VERIFIED): wrote a six-stage delivery template set; built the studio's
  own site across six routes with eight Jest test suites.

### block:stripey-canvas
- Role: Personal Project — Stripey Canvas, interactive canvas application
- Section: projects
- Metrics (VERIFIED): built an interactive canvas application with real-time state
  management and a component-based UI.

### block:minishift-saas
- Role: Personal Project — Minishift, workforce management SaaS (January 2026 – present)
- Section: projects
- Metrics (VERIFIED): took a university group project on solo after the course
  ended and has continued building it as a side business for eight months;
  migrated the backend off Supabase onto self-hosted PostgreSQL, Redis and JWT
  auth; added Stripe billing with subscription gating across tiers.
- Tags: saas, typescript, react, express, postgresql
- **No revenue figure exists.** The repository names a revenue target of
  AU$500/month; a target is not income.

### block:super-compare
- Role: Personal Project — Super Compare, Australian superannuation comparison platform (October 2025 – May 2026)
- Section: projects
- Stack: React 18, TypeScript, Vite, Tailwind CSS, Radix UI
- Metrics (VERIFIED): built a comparison platform for five major Australian
  superannuation funds; built an interactive breakdown of the 15% contributions
  tax; met WCAG 2.1 AA. Covered by 26 test files.

### block:temp-gateway
- Role: Personal Project — Temp Gateway, temporary staffing marketplace (April 2026)
- Section: projects
- Stack: Next.js 15 (App Router), TypeScript, Prisma, PostgreSQL
- Metrics (VERIFIED): built a B2B marketplace connecting businesses with
  short-term workers.
- **It has no automated tests.** Fourteen commits over April 2026.

### block:job-forge
- Role: Personal Project — Job-Forge, local-first agentic job-search platform (April 2026 – May 2026)
- Section: projects
- Metrics (VERIFIED): built a desktop application unifying application tracking,
  ran the LLM-powered features through Ollama locally. Covered by 32 test files.

### block:tft-ai
- Role: Personal Project — TFT AI, computer-vision game automation (April 2026 – August 2026)
- Section: projects
- Metrics (VERIFIED): built an automation system that plays a game from the
  screen. Covered by 68 test files.

### block:study-ethical-ai
- Role: UNSW COMP4920 Group Project — Ethical AI Analysis (January 2025 – March 2025)
- Course: COMP4920 Professional Issues and Ethics.
- Section: projects
- Metrics (VERIFIED): evaluated DeepSeek and GitHub Copilot; collaborated in a
  team of five to produce technical reports.

### block:study-teacher-shortage
- Role: UNSW COMM2501 Project — NSW Teacher Shortage Analysis (September 2023 – December 2023)
- Course: COMM2501.
- Section: projects
- Metrics (VERIFIED): analysed large datasets to identify root causes of the NSW
  teacher shortage.

### block:study-econometrics-climate-growth
- Role: UNSW ECON3208 Econometrics Project — Weather and the Macroeconomy (June 2025 – August 2025)
- Course: ECON3208 Applied Econometric Methods.
- Section: projects
- Metrics (VERIFIED): individually estimated eight fixed-effects panel regression
  models of real GDP per capita growth on weather for all countries from 1950 to
  2022 (13,135 observations, 8,950 after cleaning); compared precipitation, 3-,
  5- and 10-year lagged temperature; found a turning point of 9.13 degrees
  Celsius and raised R-squared from 0.124 to 0.140.

### block:study-programme-evaluation
- Role: UNSW ECON2206 Econometrics Problem Set — Job Training Programme Evaluation (February 2025 – April 2025)
- Course: ECON2206 Introductory Econometrics.
- Section: projects
- Metrics (VERIFIED): tested a nested interaction restriction with an F-test at
  the 5% level.

### block:study-retirement-saving-critique
- Role: UNSW ACTL3191 Research Video — Saving Preferences after Retirement (February 2025 – April 2025)
- Course: ACTL3191 Superannuation and Retirement Benefits.
- Section: projects
- Metrics (VERIFIED): individually researched, critiqued and presented a study of
  retirees' saving preferences.

### block:study-retiremate
- Role: UNSW ACTL3192 Industry Challenge Group Project — RetireMate retirement planning concept (September 2025 – December 2025)
- Course: ACTL3192 Retirement Saving and Spending.
- Section: projects
- Metrics (VERIFIED): with his team (Team 5), proposed RetireMate, a retirement
  planning hub.

### block:study-facial-recognition-spoofing
- Role: UNSW COMP6841 Security Research Project — Spoofing Facial Recognition Systems (September 2024 – November 2024)
- Course: COMP6841 Extended Security Engineering.
- Section: projects
- Metrics (VERIFIED): individually tested printed-photo and digital-photo spoofing
  attacks against three facial recognition systems.

### block:extracurricular-tutoring
- Role: Volunteer literacy tutoring — Example Boys High School (January 2019 –
  December 2019) and Example Road School (August 2019 – September 2019)
- Section: leadership
- Metrics (VERIFIED): tutored new students in literacy one to two at a time across
  a full school year, working with 3 students in total.

### block:extracurricular-rotary
- Role: Director and Volunteer — Example Rotary Club (March 2018 – November 2019); Executive
  Member — Example Technical High School Interact Club (January 2020 – December 2021)
- Section: leadership
- Metrics (VERIFIED): approximately 300 hours volunteered across two local
  councils and local schools; ran charity events including the
  40 Hour Famine.
- **A community service award is NOT recorded** (2019, for 150+ hours).

### block:wattle-living-operations
- Role: Technology & Operations Coordinator — Wattle Living (contracted via
  Wattle Logistics), Western Sydney NSW
- Section: experience
- Period: November 2025 – 31 May 2026.
- Metrics (VERIFIED): set a facility record processing a full shipping container
  in 50 minutes through process optimisation; trained and onboarded new employees.

### block:riverbend-operations
- Role: Operations Support & Packer — Riverbend Fine Foods, Marrickville NSW (Dec 2022 – Mar 2023)
- Section: experience
- Metrics (VERIFIED): managed inventory tracking for 10,000+ items weekly;
  coordinated with a team of 10 to meet daily dispatch deadlines; improved packing
  efficiency by 10% through workflow optimisation; optimised team operations with
  those 10 colleagues for a 20% increase in daily throughput.

### block:retail-sales
- Role: Sales Consultant — Hearth (Example Retail Group), Burwood NSW (Dec 2021 – Mar 2022)
- Section: experience
- Metrics (VERIFIED): advised 50+ customers daily; increased individual sales by
  15% through needs analysis and communication; improved customer satisfaction
  scores by 15% through communication strategies.

### block:society-leadership
- Role: Student society leadership (unpaid) — UNSW (2023 – 2024)
- Section: leadership
- Metrics (VERIFIED): Vice President (Socials & HR) of the Harbour Cultural
  Society Oct 2023 – Oct 2024, coordinating an annual Gala for 100+
  attendees; MegaLAN, run with 10+ other societies.

## Figures the record holds elsewhere

> The real file's Open Questions, provenance notes and dated rulings hold every
> day of the month and these figures besides; listed here so the fixture's
> figure set is the real one, which is what a digit check is compared with.

Ruled on 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
25, 26, 27, 28, 29, 31 and 32, at 40, 50, 57, 67, 69, 76, 79, 80, 100, 122, 124,
145, 150, 300, 388, 393, 500, 505, 540, 838, 859, 1,000, 3,900, 10,000 and 24,100.

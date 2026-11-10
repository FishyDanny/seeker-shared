# Seeker Feature Expansion Specification (2026)

> **Historical; superseded.** Use [the consolidated mega spec](seeker-mega-spec.md). This draft contains unverified claims and requirements that conflict with the current safeguards; do not implement from it.

This document specifies 15 strategic feature additions to **Seeker**, expanding its scoring depth, intake speed, form intelligence, interview preparation, and operator workflow, while preserving its core guardrails: immutable Source of Truth (`USER.md`), evidence before assertions, and zero unverified claims.

---

## Architecture Principles & Guardrails

1. **Source of Truth Primacy**: No feature may generate or assert candidate experience not backed by a verified block in `profiles/<slug>/USER.md`.
2. **Deterministic-First Fallbacks**: Offline rule-based algorithms run first; AI model calls handle judgment only when enabled.
3. **Data Isolation**: Multi-user account isolation (`resolveDirs()`) applies to all new APIs, data stores, and webhooks.

---

## Module 1: Advanced Scoring & Match Intelligence

### Feature 1: Multi-Dimensional Scoring Rubric

#### Overview
Replaces single scalar scores with a 5-dimension rating breakdown (1 to 5 scale) alongside the global fitness score:
- **Role Match**: Core technical skill and proof point coverage.
- **Compensation**: Target salary vs. ad range / market rate.
- **Remote Policy**: Remote/hybrid/onsite alignment with user preferences.
- **Cultural Signals**: Company stage, stability, and work environment.
- **Red Flags**: Negative signals, high turnover warnings, restrictive clauses.

#### Technical Specs
- **Data Model**: Update `JobOpportunity` schema in `pipeline/src/types.ts`:
  ```typescript
  export interface DimensionScores {
    match: number; // 1-5
    comp: number; // 1-5
    remote: number; // 1-5
    culture: number; // 1-5
    redFlags: string[];
  }
  ```
- **Scoring Engine**: Modify `pipeline/src/scoring/rubric.ts` and `ai-score.ts` to output `dimension_scores`.

#### Acceptance Criteria
- [ ] `npm run score` outputs `dimension_scores` in `sync/<slug>/jobs/<id>.json`.
- [ ] Dashboard role detail page displays a 5-axis breakdown visualization.
- [ ] Roles with `redFlags.length > 0` display a warning badge on the table row.

---

### Feature 2: Weighted Keyword Gap Analysis

#### Overview
Extends basic missing keyword extraction by calculating keyword frequency and weight in job postings (e.g., "CI/CD (3x, Critical Requirement)").

#### Technical Specs
- **Engine**: `pipeline/src/scoring/keyword-weights.ts`.
- **Output**: Array of `{ term: string; adFrequency: number; resumeFrequency: number; weight: 'critical' | 'important' | 'nice-to-have' }`.

#### Acceptance Criteria
- [ ] TF-IDF analysis ranks missing terms by importance.
- [ ] Gaps view sorts by `weight` descending (Critical gaps top-listed).
- [ ] Mechanical validator verifies zero hallucinated keywords are added to generated resumes.

---

### Feature 3: ATS Keyword Match Rate Percentage

#### Overview
Calculates an explicit ATS keyword match percentage ($0-100\%$) indicating likelihood of passing automated ATS keyword filters (target: $\ge 75\%$).

#### Technical Specs
- **Formula**: `Match Rate % = (matched_weighted_keywords / total_weighted_keywords) * 100`.
- **Location**: Added to `JobOpportunity.match_rate`.

#### Acceptance Criteria
- [ ] Displayed as a percentage badge next to the Seeker fitness score.
- [ ] Sorting by "Match Rate" available on the main opportunity table.

---

### Feature 4: Archetype & North-Star Alignment

#### Overview
Evaluates roles against 3–5 explicit career archetypes (e.g., "AI Platform Engineer", "Fintech Backend Developer") defined in `profiles/<slug>/search.json`.

#### Technical Specs
- **Schema**:
  ```json
  "archetypes": [
    { "id": "ai-infra", "name": "AI Infra & Agents", "keywords": ["llm", "evals", "rag", "langchain"] }
  ]
  ```
- **Output**: `matched_archetype: { id: string; alignmentScore: number }`.

#### Acceptance Criteria
- [ ] Ad evaluator assigns the closest archetype and score (1-5).
- [ ] Operator can filter the job table by Archetype.

---

### Feature 5: Salary Benchmarking & Comp Intelligence

#### Overview
Compares listed salary ranges against local market data (Levels.fyi / Sydney tech benchmark datasets) to label roles as Below Market, At Market, or Top Quartile.

#### Technical Specs
- **Service**: `pipeline/src/pay-benchmark.ts` referencing `config/benchmarks/sydney-tech.json`.
- **Verdict**: `salary_verdict: "below" | "market" | "top-quartile" | "unspecified"`.

#### Acceptance Criteria
- [ ] Salary chip displays color-coded market position badge.
- [ ] Salary missing from JD defaults gracefully to `"unspecified"` without failing score.

---

## Module 2: Intake & Ingestion Automation

### Feature 6: One-Click Resume Profile Importer

#### Overview
Parses uploaded PDF/Word resumes to extract structured work history, skills, and contact info, generating initial draft blocks for `profiles/<slug>/USER.md`.

#### Technical Specs
- **Endpoint**: `POST /api/profile/import-resume`.
- **Safety**: Generates markdown blocks; uses `sot-append.ts` which requires operator review before writing to `USER.md`.

#### Acceptance Criteria
- [ ] PDF text extraction generates compliant `block:work-*` templates with `[PLACEHOLDER]` metrics.
- [ ] Zero automatic overwriting of existing `USER.md` content.

---

### Feature 7: Browser Extension (In-Page Job Scanner)

#### Overview
A Manifest V3 Chrome extension that lets the operator score any active web page with a single click.

#### Technical Specs
- **API Endpoint**: `POST /api/jobs/scan-url` accepting `{ url: string; profile: string }`.
- **Pipeline Call**: Triggers `scrape.ts --url <url>` followed by `score.ts`.

#### Acceptance Criteria
- [ ] Clicking extension button on LinkedIn/Glassdoor sends URL to Pi backend.
- [ ] Returns score summary and opens candidate role page in dashboard within 10 seconds.

---

### Feature 8: Inbound Job Alert Email Ingestion

#### Overview
Polls a dedicated email inbox or webhook to turn forwarded job alerts (SEEK, LinkedIn, Glassdoor) directly into scraped `raw/<id>.json` files.

#### Technical Specs
- **Script**: `pipeline/src/ingest-alerts.ts`.
- **Parser**: Extracts canonical URLs from HTML emails using regex mapping per board.

#### Acceptance Criteria
- [ ] Unread alert emails are fetched, URLs extracted, scraped, and added to `queue.json`.
- [ ] Deduplication step catches duplicate listings from alert emails.

---

## Module 3: Triage, Filtering & Form Confidence

### Feature 9: Hard Deal-Breaker Filters

#### Overview
Applies strict candidate preferences (e.g., Minimum Salary, Maximum Commute, Mandatory Remote) before AI scoring to eliminate non-viable roles early.

#### Technical Specs
- **Config**: `profiles/<slug>/search.json` -> `dealbreakers`.
- **Execution**: Run in `pipeline/src/prefilter.ts`.

#### Acceptance Criteria
- [ ] Roles violating deal-breakers are auto-archived with clear reason in `queue.json`.
- [ ] Filtered roles viewable in "Scraped Ads" inspector tab.

---

### Feature 10: Application Funnel & Velocity Analytics

#### Overview
Renders a visual conversion funnel tracking candidate progress across all 7 stage thresholds.

#### Technical Specs
- **API**: `GET /api/analytics` expanded with `funnel` breakdown.
- **UI Component**: `dashboard/src/components/FunnelChart.tsx` (Inline SVG).

#### Acceptance Criteria
- [ ] Displays conversion % between: Scraped -> Queued -> Shortlisted -> Applied -> Interviewing -> Offered.
- [ ] Nullable values handled cleanly when dataset is sparse.

---

### Feature 11: Form Autofill Confidence Rating

#### Overview
Quantifies how completely Seeker can fill a given ATS application form prior to launching the browser automation driver.

#### Technical Specs
- **Calculation**: `fillConfidence = (filled_fields_count / total_required_fields) * 100`.
- **Output**: Recorded in `sync/<slug>/apply-plans/<id>.json`.

#### Acceptance Criteria
- [ ] Displays fill confidence bar (e.g., "85% Auto-fill Confidence") in Apply panel.
- [ ] Highlights fields needing manual intervention in orange.

---

## Module 4: Interview Preparation & Networking

### Feature 12: Real-Time Interview Briefing Mode

#### Overview
A zero-distraction dashboard view designed for use during live interview calls.

#### Technical Specs
- **Route**: `/#/prep/:id`.
- **UI Layout**: Prominent display of 3 talking points, verified evidence block citations, gap mitigations, and company notes.

#### Acceptance Criteria
- [ ] Loads in < 200ms.
- [ ] High-contrast typography optimized for quick scanning during calls.

---

### Feature 13: Mock Interview Question Generator

#### Overview
Generates 5-10 role-specific technical and behavioral interview questions based on identified gaps and JD requirements.

#### Technical Specs
- **Endpoint**: `POST /api/jobs/:id/mock-interview`.
- **Storage**: `sync/<slug>/mock-interviews/<id>.json`.

#### Acceptance Criteria
- [ ] Questions target specific missing requirements identified during scoring.
- [ ] Allows candidate to type practice answers and store them per role.

---

### Feature 14: Company Alumni Network Detector

#### Overview
Cross-references target companies against imported LinkedIn network exports (`connections.csv`) to identify warm referral pathways.

#### Technical Specs
- **Script**: `pipeline/src/contacts/alumni.ts`.
- **Matching**: Direct string match on company names and domain patterns.

#### Acceptance Criteria
- [ ] Matches surface in the Contacts panel under "Internal Referrals".
- [ ] Prompts candidate with draft referral request templates.

---

## Module 5: Engagement & Automated Digest

### Feature 15: Weekly Executive Search Digest Email

#### Overview
Generates and sends a weekly summary email detailing top-fit opportunities, upcoming closing dates, and pending follow-ups.

#### Technical Specs
- **Script**: `pipeline/src/digest-weekly.ts`.
- **Schedule**: Cron trigger (Mondays at 08:00 AM).

#### Acceptance Criteria
- [ ] Emails top 5 scored roles ($\ge 70$ score) from the past 7 days.
- [ ] Summarizes active applications requiring candidate response.

---

## Roadmap & Implementation Phases

| Phase | Features Included | Core Deliverables |
|---|---|---|
| **Phase 1: Scoring & Filtering** | 1, 2, 3, 5, 9 | Multi-dimensional scoring, weighted gaps, deal-breakers, pay benchmarking |
| **Phase 2: Intake & Automation** | 6, 7, 8, 11 | Profile importer, browser extension, alert ingestion, fill confidence |
| **Phase 3: Interview & Analytics** | 4, 10, 12, 13, 14, 15 | Funnel analytics, interview mode, mock questions, alumni lookup, weekly digest |

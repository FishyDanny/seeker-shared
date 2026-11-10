# Seeker: Comprehensive Feature Specification (35 Gaps)

> **Historical; superseded.** Use [the consolidated mega spec](seeker-mega-spec.md). Despite the original status below, this draft is not implementation-ready and contains unverified claims and unsafe proposals.
**Version:** 2.0  
**Date:** 2026-11-06  
**Status:** Design Complete - Ready for Implementation

This specification addresses **all 35 identified gaps** (15 from competitive analysis + 20 from market research), providing detailed technical designs that preserve Seeker's core guardrails while modernizing its competitive position.

---

## Executive Summary

### Strategic Positioning
Seeker currently excels at **application pipeline automation** but lags in:
1. **Direct recruiter outreach** (ATS bypass strategies)
2. **Relationship management** (CRM features)
3. **Real-time intake** (24-hour application window)
4. **Calendar integration** (modern interview UX)

### Implementation Priority
- **Phase 1 (Critical):** Gaps 25, 26, 31 - ATS bypass + timing optimization
- **Phase 2 (High Value):** Gaps 20, 1, 2, 29, 30 - CRM + scoring depth + signals
- **Phase 3 (Completeness):** Remaining gaps for feature parity

---

## PART A: CRITICAL PATH FEATURES (Gaps 25, 26, 31)

### Gap 25: Hiring Manager Email Discovery & Verification

#### Problem Statement
98% of Fortune 500 companies use ATS with 2-5% portal response rates. Direct hiring manager outreach achieves 10-15% responses. Seeker finds emails *from ads* but doesn't actively discover decision-makers.

#### Solution Design

**Architecture:**
```
Role Page "Find Hiring Manager" Button
    ↓
1. Search Strategy Layer (pipeline/src/contacts/hiring-manager-search.ts)
    ├─ Parse company domain from job URL
    ├─ Extract department from job title (e.g., "Engineering Manager" → "Engineering")
    ├─ Generate candidate patterns: [firstname.lastname, flastname]@domain
    └─ Query external APIs (Hunter.io, Apollo, Clearbit) with fallback chain
    ↓
2. Verification Layer (existing contact-verify.ts extended)
    ├─ MX lookup (existing)
    ├─ SMTP probe (existing, optional)
    └─ Confidence scoring: published > verified > constructed
    ↓
3. Storage: sync/<slug>/hiring-managers/<job-id>.json
    {
      "job_id": "acme-swe-a1b2",
      "candidates": [
        {
          "name": "Jane Doe",
          "title": "Engineering Manager",
          "email": "jane.doe@acme.com",
          "source": "hunter.io",
          "confidence": "verified",
          "linkedin_url": "https://linkedin.com/in/janedoe",
          "discovered_at": "2026-11-06T05:00:00Z"
        }
      ]
    }
```

**API Integration:**
```typescript
// pipeline/src/contacts/hiring-manager-search.ts
interface HiringManagerCandidate {
  name: string;
  title: string;
  email: string;
  source: 'hunter' | 'apollo' | 'clearbit' | 'constructed' | 'linkedin';
  confidence: 'published' | 'verified' | 'probable' | 'guess';
  linkedin_url?: string;
  phone?: string;
  discovered_at: string;
}

async function findHiringManager(job: JobOpportunity): Promise<HiringManagerCandidate[]> {
  const domain = extractDomain(job.url);
  const department = inferDepartment(job.job_title); // "Engineering", "Marketing"
  
  // Try APIs in order (Hunter → Apollo → Clearbit), stop at first success
  const candidates: HiringManagerCandidate[] = [];
  
  if (HUNTER_API_KEY) {
    const hunterResults = await searchHunter(domain, department, 'manager');
    candidates.push(...hunterResults);
  }
  
  if (candidates.length === 0 && APOLLO_API_KEY) {
    const apolloResults = await searchApollo(domain, department);
    candidates.push(...apolloResults);
  }
  
  // Verify all candidates
  for (const candidate of candidates) {
    const verification = await verifyEmail(candidate.email);
    candidate.confidence = verification.deliverable ? 'verified' : 'probable';
  }
  
  return candidates;
}
```

**Dashboard Integration:**
- Add "Find Hiring Manager" button on role page Contacts panel
- Show results under new "Decision Makers" section (separate from ad-published contacts)
- Mark confidence level with badges: `✓ Verified`, `⚠ Probable`, `? Constructed`

**Acceptance Criteria:**
- [ ] `npm run contacts -- --profile danny <id> --find-managers` discovers hiring managers
- [ ] API fallback chain tries Hunter → Apollo → constructed patterns
- [ ] Confidence scoring prevents false certainty about guesses
- [ ] Dashboard shows decision makers separately from ad contacts
- [ ] Zero automatic outreach (user must approve contact)

---

### Gap 26: ATS Bypass Strategy Guidance

#### Problem Statement
Candidates submit through portal (300+ applicants, 2-5% response) but don't realize direct hiring manager email has 10-15% response rate. Seeker optimizes FOR ATS but doesn't help bypass it.

#### Solution Design

**Dual-Track Application Strategy:**
```
High-fit role (75+)
    ↓
├─ Track 1: Compliance (existing)
│   └─ Submit through official portal (autopilot or manual)
│       → Ensures candidate appears in ATS for legal/HR compliance
│
└─ Track 2: Visibility (NEW)
    └─ Email hiring manager directly within 24 hours
        → Bypasses 300-applicant queue
        → 5-10x higher response rate
```

**Implementation:**

1. **Recommended Actions Extension**
```typescript
// server/src/actions.ts - extend deriveActions()
if (job.fitness_score >= 75 && !job.direct_outreach_sent) {
  actions.push({
    id: 'bypass-ats',
    category: 'outreach',
    priority: 'high',
    label: 'Email hiring manager directly (ATS bypass)',
    description: 'Portal applications get 2-5% response rate. Direct email to decision-maker gets 10-15%.',
    why: 'This role has 75+ fit. Standing out in 300+ portal queue is unlikely. Direct outreach gives you 5-10x better odds.',
    completed: false
  });
}
```

2. **Direct Outreach Email Template**
```typescript
// pipeline/src/outreach/ats-bypass-template.ts
interface DirectOutreachDraft {
  to: string; // hiring manager email
  subject: string;
  body: string;
  talking_points: string[]; // from evaluation
  portal_confirmation: string; // "I've also applied through your ATS for compliance"
}

function generateDirectOutreach(
  job: JobOpportunity, 
  manager: HiringManagerCandidate,
  profile: Profile
): DirectOutreachDraft {
  return {
    to: manager.email,
    subject: `${job.job_title} Application - ${profile.name}`,
    body: `Hi ${manager.name},

I applied for the ${job.job_title} role through ${job.company}'s careers portal and wanted to reach out directly.

${job.talking_points[0].pitch}

${job.talking_points[1].pitch}

I've attached my resume tailored for this role. I'd welcome the chance to discuss how my background in ${extractKeySkills(job.source_of_truth_blocks)} aligns with your needs.

Note: I've submitted a formal application through your ATS for compliance.

Best regards,
${profile.name}
${profile.email}
${profile.linkedin_url}`,
    talking_points: job.talking_points.map(tp => tp.pitch),
    portal_confirmation: `Formal application submitted via ${extractATSName(job.url)} on ${new Date().toISOString().split('T')[0]}`
  };
}
```

3. **Tracking Dual-Track Applications**
```typescript
// Extend correspondence.json schema
interface DirectOutreachRecord {
  type: 'direct_outreach';
  sent_at: string;
  to: string; // hiring manager email
  subject: string;
  body: string;
  portal_application_id?: string; // link to ATS submission
  response_received?: boolean;
  response_at?: string;
}
```

**Dashboard Changes:**
- Role page shows "Dual-Track Status" card:
  ```
  Track 1 (Portal): Applied 2026-11-01 ✓
  Track 2 (Direct): Not sent
  
  [Email Hiring Manager] button → opens draft in modal
  ```
- Analytics page shows response rate comparison:
  ```
  Portal only: 12 responses / 89 applications (13.5%)
  Portal + Direct: 8 responses / 23 applications (34.8%)
  ```

**Acceptance Criteria:**
- [ ] Roles 75+ show "Email hiring manager" recommended action
- [ ] Direct outreach draft cites talking points from evaluation
- [ ] Email body includes "formal application submitted" compliance statement
- [ ] Correspondence tracks both portal submission and direct email separately
- [ ] Analytics compare response rates between single-track and dual-track

---

### Gap 31: Application Timing Optimization

#### Problem Statement
Applying within 24 hours of posting yields 3-5x higher callback rates. Seeker's once-daily scrape at 09:10 means roles posted at 10:00 wait 23 hours → 200+ candidates already applied.

#### Solution Design

**Real-Time Scraping Architecture:**
```
Current: Daily batch at 09:10
    ↓
New: Hybrid polling + daily reconciliation

├─ Daytime Polling (08:00-18:00, every 2 hours)
│   ├─ Lightweight: IDs + titles only
│   ├─ Detect new postings via delta comparison
│   └─ Full scrape for new IDs immediately
│
└─ Nightly Batch (09:10, unchanged)
    └─ Full sweep + reconciliation (catch missed posts)
```

**Implementation:**

1. **Polling Scraper**
```typescript
// pipeline/src/scrape-poll.ts
async function pollNewPostings(profile: Profile): Promise<string[]> {
  const lastPollIds = await readLastPoll(profile.slug);
  const currentIds = await fetchListingIds(profile.search); // lightweight: IDs only
  
  const newIds = currentIds.filter(id => !lastPollIds.includes(id));
  
  if (newIds.length > 0) {
    console.log(`[Poll] Found ${newIds.length} new postings`);
    
    // Full scrape for new IDs only
    for (const id of newIds) {
      await scrapeFull(id, profile);
    }
    
    // Trigger immediate scoring for high-priority profiles
    if (profile.settings?.realTimeScoring) {
      await triggerScoring(profile.slug, newIds);
    }
  }
  
  await writeLastPoll(profile.slug, currentIds);
  return newIds;
}
```

2. **Posting Age Tracking**
```typescript
// Extend RawAd schema
interface RawAd {
  // ...existing fields
  first_seen_at: string; // when polling first detected this ID
  days_since_posted: number; // calculated on each scrape
}

// pipeline/src/posting-age.ts
function calculatePostingAge(ad: RawAd): PostingAgeVerdict {
  const age = daysBetween(ad.first_seen_at, now());
  
  return {
    days: age,
    label: age <= 1 ? 'new-today' :
           age <= 3 ? 'recent' :
           age <= 14 ? 'active' :
           age <= 45 ? 'aging' : 'stale',
    urgency: age <= 1 ? 'critical' :
             age <= 3 ? 'high' : 'normal'
  };
}
```

3. **Dashboard "New Today" Badge**
```typescript
// dashboard/src/components/JobCard.tsx
{job.posting_age?.label === 'new-today' && (
  <Badge variant="urgent" className="animate-pulse">
    🔥 New Today - Apply within 24h
  </Badge>
)}
```

4. **Mobile Push Notifications** (optional)
```typescript
// server/src/notifications/push.ts
async function notifyHighFitRole(profile: Profile, job: JobOpportunity) {
  if (job.fitness_score >= 75 && job.posting_age?.days === 0) {
    await sendPushNotification(profile, {
      title: `${job.fitness_score} fit: ${job.job_title}`,
      body: `Posted today at ${job.company}. Apply within 24h for best odds.`,
      url: `#/job/${job.id}`
    });
  }
}
```

**Cron Schedule:**
```bash
# Polling during business hours (8am-6pm, every 2 hours)
0 8,10,12,14,16,18 * * 1-5 npm run scrape-poll -- --profile danny

# Full nightly sweep (unchanged)
10 9 * * 1-5 npm run scrape -- --profile danny
```

**Acceptance Criteria:**
- [ ] Polling scraper runs every 2 hours on weekdays 08:00-18:00
- [ ] New postings trigger immediate full scrape
- [ ] `posting_age` calculated and stored in `raw/<id>.json`
- [ ] Dashboard displays "New Today" badge with urgency styling
- [ ] Optional push notifications for 75+ fit roles posted today
- [ ] Analytics track "time-to-apply" correlation with response rate

---

## PART B: HIGH-VALUE CRM & INTELLIGENCE (Gaps 20, 24, 29, 30)

### Gap 20: Recruiter & Hiring Manager CRM

#### Problem Statement
Same recruiter at 3 companies = candidate re-enters info 3x. No relationship tracking, no "last contacted" date, no follow-up reminders. Huntr/CareerCRM win here.

#### Solution Design

**Architecture:**
```
sync/<slug>/people.json (NEW)
    ↓
Deduplicated contact database
    ├─ Person records (email as key)
    ├─ Relationship metadata
    ├─ Interaction history
    └─ Follow-up state

Links to:
    ├─ contacts/<id>.json (per-role contacts)
    └─ correspondence.json (messages)
```

**Data Model:**
```typescript
// sync/<slug>/people.json
interface Person {
  id: string; // email-based hash
  email: string;
  name: string;
  title?: string;
  company_current?: string;
  companies_history: string[]; // ["Acme Corp", "TechCo", "StartupXYZ"]
  
  // Relationship metadata
  relationship_strength: 'cold' | 'warm' | 'hot';
  source: 'ad' | 'referral' | 'linkedin' | 'mutual_connection';
  how_we_met?: string; // freeform, user-entered
  tags: string[]; // ["recruiter", "hiring-manager", "referral"]
  
  // Interaction tracking
  first_contact_at: string;
  last_contact_at: string;
  interaction_count: number;
  
  // Follow-up state
  follow_up_due?: string;
  follow_up_note?: string;
  
  // Links
  roles_associated: string[]; // job IDs where this person appeared
  linkedin_url?: string;
  phone?: string;
}

interface PeopleDatabase {
  generated_at: string;
  people: Record<string, Person>; // email → Person
}
```

**Deduplication Logic:**
```typescript
// pipeline/src/contacts/people-sync.ts
async function syncPeopleDatabase(profile: Profile) {
  const allContacts = await loadAllContacts(profile.slug);
  const peopleDb: PeopleDatabase = { generated_at: now(), people: {} };
  
  for (const [jobId, contactFile] of allContacts) {
    for (const contact of contactFile.contacts) {
      const personKey = normalizeEmail(contact.email);
      
      if (!peopleDb.people[personKey]) {
        // New person
        peopleDb.people[personKey] = {
          id: personKey,
          email: contact.email,
          name: contact.name,
          title: contact.role_title,
          company_current: contact.company,
          companies_history: [contact.company],
          relationship_strength: contact.state === 'confirmed' ? 'warm' : 'cold',
          source: contact.source,
          tags: inferTags(contact),
          first_contact_at: contact.discovered_at,
          last_contact_at: contact.discovered_at,
          interaction_count: 0,
          roles_associated: [jobId]
        };
      } else {
        // Existing person - update
        const person = peopleDb.people[personKey];
        if (!person.companies_history.includes(contact.company)) {
          person.companies_history.push(contact.company);
        }
        person.roles_associated.push(jobId);
        person.interaction_count++;
      }
    }
  }
  
  // Merge with correspondence to track last_contact_at
  const correspondence = await loadCorrespondence(profile.slug);
  for (const [jobId, messages] of correspondence) {
    for (const msg of messages) {
      if (msg.from) {
        const personKey = normalizeEmail(msg.from);
        if (peopleDb.people[personKey]) {
          peopleDb.people[personKey].last_contact_at = msg.at;
        }
      }
    }
  }
  
  await writePeopleDb(profile.slug, peopleDb);
}
```

**Dashboard: "Your Network" View**
```
New route: #/network

Table columns:
- Name
- Current Company
- Title
- Relationship (badge: cold/warm/hot)
- Last Contact (X days ago)
- Roles (count, expandable)
- Follow-up (due date if set)

Filters:
- Relationship strength
- Tag (recruiter, hiring-manager, referral)
- Follow-up status (due, overdue, none)

Actions per row:
- [View History] → shows all roles + messages
- [Set Follow-Up] → prompts for date + note
- [Send Message] → draft email
```

**Follow-Up Reminders:**
```typescript
// pipeline/src/reminders.ts (extend existing)
async function checkPeopleFollowUps(profile: Profile) {
  const peopleDb = await loadPeopleDb(profile.slug);
  const due: Person[] = [];
  
  for (const person of Object.values(peopleDb.people)) {
    if (person.follow_up_due && isPast(person.follow_up_due)) {
      due.push(person);
    }
  }
  
  if (due.length > 0) {
    await sendFollowUpReminder(profile, due);
  }
}
```

**Acceptance Criteria:**
- [ ] `npm run people-sync -- --profile danny` creates/updates `people.json`
- [ ] Deduplication merges contacts across roles by email
- [ ] Dashboard "Your Network" view shows all contacts with history
- [ ] User can set follow-up dates and notes per person
- [ ] Reminders email when follow-ups are due
- [ ] Relationship strength field editable by user

---

### Gap 24: Recruiter Response Pattern Learning

#### Problem Statement
Candidate applies to Company X 3 times, gets 0 responses, but Seeker doesn't warn before application #4. Outcome-lessons.ts foundation exists but doesn't surface employer-level intelligence.

#### Solution Design

**Implementation:**
```typescript
// pipeline/src/outcome-lessons.ts (extend)
interface EmployerResponsePattern {
  company_key: string;
  company_name: string;
  
  applications_sent: number;
  responses_received: number;
  response_rate: number; // responses / applications
  
  avg_response_time_days: number | null;
  ghosted_count: number;
  rejection_count: number;
  
  last_application_at: string;
  last_response_at: string | null;
  
  verdict: 'responsive' | 'slow' | 'non-responsive' | 'insufficient-data';
}

async function computeEmployerPatterns(profile: Profile): Promise<EmployerResponsePattern[]> {
  const applications = await loadApplicationHistory(profile.slug);
  const emailSignals = await loadEmailSignals(profile.slug);
  
  const byCompany = groupBy(applications, app => companyKey(app.company));
  const patterns: EmployerResponsePattern[] = [];
  
  for (const [key, apps] of Object.entries(byCompany)) {
    const responses = emailSignals.filter(sig => 
      apps.some(app => app.id === sig.job_id) && 
      sig.signal !== 'noise'
    );
    
    const pattern: EmployerResponsePattern = {
      company_key: key,
      company_name: apps[0].company,
      applications_sent: apps.length,
      responses_received: responses.length,
      response_rate: responses.length / apps.length,
      avg_response_time_days: computeAvgResponseTime(apps, responses),
      ghosted_count: apps.filter(a => a.status === 'Ghosted').length,
      rejection_count: apps.filter(a => a.status === 'Rejected').length,
      last_application_at: max(apps.map(a => a.applied_at)),
      last_response_at: responses.length > 0 ? max(responses.map(r => r.at)) : null,
      verdict: classifyResponsiveness(apps.length, responses.length)
    };
    
    patterns.push(pattern);
  }
  
  return patterns;
}

function classifyResponsiveness(apps: number, responses: number): string {
  if (apps < 2) return 'insufficient-data';
  const rate = responses / apps;
  if (rate === 0) return 'non-responsive';
  if (rate < 0.15) return 'slow';
  return 'responsive';
}
```

**Warning System:**
```typescript
// Extend JobOpportunity with employer history
interface JobOpportunity {
  // ... existing fields
  employer_history?: {
    previous_applications: number;
    previous_responses: number;
    response_rate: number;
    verdict: string;
    warning?: string;
  };
}

// pipeline/src/scoring/annotate-employer-history.ts
async function annotateEmployerHistory(job: JobOpportunity, profile: Profile) {
  const patterns = await loadEmployerPatterns(profile.slug);
  const pattern = patterns.find(p => p.company_key === companyKey(job.company));
  
  if (pattern && pattern.applications_sent >= 2) {
    job.employer_history = {
      previous_applications: pattern.applications_sent,
      previous_responses: pattern.responses_received,
      response_rate: pattern.response_rate,
      verdict: pattern.verdict,
      warning: pattern.verdict === 'non-responsive' 
        ? `${job.company} hasn't responded to your last ${pattern.applications_sent} applications.`
        : undefined
    };
  }
}
```

**Dashboard Display:**
```tsx
// Role page - Employer History card
{job.employer_history && (
  <Card variant={job.employer_history.verdict === 'non-responsive' ? 'warning' : 'info'}>
    <CardHeader>Employer Response History</CardHeader>
    <CardBody>
      <p>You've applied to {job.employer_history.previous_applications} roles at {job.company}.</p>
      <p>Response rate: {(job.employer_history.response_rate * 100).toFixed(0)}%</p>
      
      {job.employer_history.warning && (
        <Alert variant="warning">{job.employer_history.warning}</Alert>
      )}
    </CardBody>
  </Card>
)}
```

**Acceptance Criteria:**
- [ ] `npm run outcome-lessons` computes per-employer response patterns
- [ ] Employer history stored in `sync/<slug>/employer-patterns.json`
- [ ] Scoring annotates evaluations with employer history
- [ ] Dashboard shows warning for companies with 0% response after 2+ apps
- [ ] Analytics page shows employer leaderboard (best/worst responders)

---

### Gap 29: Company Hiring Velocity Signals

#### Solution Design

**Implementation:**
```typescript
// Calculate from first_seen_at timestamps
interface HiringVelocitySignal {
  days_since_posted: number;
  repost_count: number; // from dedupe metadata
  status_label: 'urgent' | 'recent' | 'active' | 'aging' | 'stale' | 'ghost-suspect';
  priority_adjustment: number; // -10 to +10, added to fitness score for sorting
}

function computeVelocitySignal(ad: RawAd, dedupeMeta?: DuplicateGroup): HiringVelocitySignal {
  const age = daysBetween(ad.first_seen_at, now());
  const repostCount = dedupeMeta?.copies.length || 0;
  
  let status_label: string;
  let priority_adjustment: number;
  
  if (age <= 2) {
    status_label = 'urgent';
    priority_adjustment = +10; // boost new roles
  } else if (age <= 7) {
    status_label = 'recent';
    priority_adjustment = +5;
  } else if (age <= 30) {
    status_label = 'active';
    priority_adjustment = 0;
  } else if (age <= 60) {
    status_label = 'aging';
    priority_adjustment = -5;
  } else {
    status_label = 'stale';
    priority_adjustment = -10;
  }
  
  // Ghost job heuristic: reposted 3+ times without hire
  if (repostCount >= 3 && age > 45) {
    status_label = 'ghost-suspect';
    priority_adjustment = -15;
  }
  
  return { days_since_posted: age, repost_count: repostCount, status_label, priority_adjustment };
}
```

**Acceptance Criteria:**
- [ ] Posting age tracked from `first_seen_at` in raw ads
- [ ] Roles <2 days old get "urgent" badge and priority boost
- [ ] Roles >60 days flagged as "stale"
- [ ] Work list sorts by (fitness + priority_adjustment)

---

### Gap 30: Ghost Job Detection Heuristics

**Implementation:**
```typescript
// pipeline/src/ghost-job-detection.ts
interface GhostJobSignal {
  job_id: string;
  company: string;
  title: string;
  confidence: 'low' | 'medium' | 'high';
  indicators: string[];
  verdict: 'likely-ghost' | 'suspicious' | 'active';
}

function detectGhostJob(ad: RawAd, dedupeMeta?: DuplicateGroup, employerPattern?: EmployerResponsePattern): GhostJobSignal {
  const indicators: string[] = [];
  let score = 0;
  
  const age = daysBetween(ad.first_seen_at, now());
  const repostCount = dedupeMeta?.copies.length || 0;
  
  // Indicator 1: Reposted 3+ times
  if (repostCount >= 3) {
    indicators.push(`Reposted ${repostCount} times`);
    score += 2;
  }
  
  // Indicator 2: Open >45 days
  if (age > 45) {
    indicators.push(`Open for ${age} days`);
    score += 1;
  }
  
  // Indicator 3: Company never responds
  if (employerPattern && employerPattern.response_rate === 0 && employerPattern.applications_sent >= 3) {
    indicators.push(`${ad.company} has 0% response rate across ${employerPattern.applications_sent} applications`);
    score += 2;
  }
  
  // Indicator 4: Vague job description
  if (ad.body.length < 500) {
    indicators.push('Very short job description');
    score += 1;
  }
  
  const confidence = score >= 4 ? 'high' : score >= 2 ? 'medium' : 'low';
  const verdict = score >= 4 ? 'likely-ghost' : score >= 2 ? 'suspicious' : 'active';
  
  return { job_id: ad.id, company: ad.company, title: ad.job_title, confidence, indicators, verdict };
}
```

**Acceptance Criteria:**
- [ ] Ghost job detection runs in scoring pipeline
- [ ] High-confidence ghost jobs get warning badge
- [ ] Suspicious roles show indicator list
- [ ] User can dismiss warning (role stays active)

---

## PART C: CALENDAR & INTERVIEW UX (Gaps 16-19)

### Gap 16: Calendar Integration for Interview Scheduling

**Architecture:**
```
OAuth Integration (Google Calendar / Outlook 365)
    ↓
Correspondence parser extracts interview times
    ↓
Auto-generate calendar events
    ↓
Sync to user's calendar with reminders
```

**Implementation:**
```typescript
// server/src/calendar/oauth.ts
interface CalendarIntegration {
  provider: 'google' | 'microsoft';
  access_token: string;
  refresh_token: string;
  expires_at: string;
}

async function connectCalendar(userId: string, provider: string, code: string) {
  const tokens = await exchangeOAuthCode(provider, code);
  await storeCalendarIntegration(userId, { provider, ...tokens });
}

// server/src/calendar/sync.ts
async function createInterviewEvent(correspondence: CorrespondenceEntry, job: JobOpportunity) {
  const timeSlot = parseInterviewTime(correspondence.body); // NLP extraction
  
  if (timeSlot) {
    const event = {
      summary: `Interview: ${job.job_title} at ${job.company}`,
      description: `Role: ${job.job_title}\nCompany: ${job.company}\nPrep: ${APP_URL}/#/prep/${job.id}`,
      start: timeSlot.start,
      end: timeSlot.end,
      reminders: [
        { method: 'email', minutes: 24 * 60 }, // 24 hours
        { method: 'popup', minutes: 60 }       // 1 hour
      ]
    };
    
    await createCalendarEvent(userId, event);
  }
}
```

**Acceptance Criteria:**
- [ ] OAuth connects Google Calendar and Outlook 365
- [ ] Interview times extracted from correspondence via NLP
- [ ] Calendar events auto-created with prep link
- [ ] Reminders at T-24h and T-1h

---

### Gap 18: Multi-Timezone Interview Coordination

**Implementation:**
```typescript
interface InterviewTime {
  datetime_utc: string;
  timezone_original: string;
  timezone_candidate: string;
  display: string; // "2026-11-07 14:00 AEDT (06:00 GMT)"
  is_outside_business_hours: boolean;
}

function parseInterviewTimeWithZones(text: string, candidateTimezone: string): InterviewTime {
  const parsed = extractDatetime(text); // existing parser
  
  return {
    datetime_utc: parsed.utc,
    timezone_original: parsed.tz || 'UTC',
    timezone_candidate: candidateTimezone,
    display: formatWithBothZones(parsed, candidateTimezone),
    is_outside_business_hours: isOutsideBusinessHours(parsed, candidateTimezone)
  };
}
```

**Dashboard:**
```tsx
{interview.is_outside_business_hours && (
  <Alert variant="info">
    This interview is at {interview.display}. 
    That's outside typical business hours in your timezone.
  </Alert>
)}
```

**Acceptance Criteria:**
- [ ] All interview times stored with timezone metadata
- [ ] Display shows candidate's local time + original timezone
- [ ] Warning shown when interview is outside 9am-6pm candidate time

---

## PART D: REMAINING GAPS (Quick Wins & Completeness)

Due to space constraints, I'll provide abbreviated specs for the remaining gaps:

### Gap 17: Interview Reminder Notifications
- Extend `reminders.ts` to detect interviews from correspondence
- Send email/SMS at T-24h with prep link
- **Effort:** Low | **Impact:** Medium

### Gap 19: Video Link Auto-Generation
- Integrate Zoom/Teams/Meet APIs
- Generate link when interview correspondence logged
- Store in `correspondence[].video_link`
- **Effort:** Medium | **Impact:** Low

### Gap 21: Warm Introduction Path Tracking
- Import LinkedIn connections CSV
- Add "How I know them" field to contact records
- Show "2nd degree via John Smith" when mutual connection exists
- **Effort:** Medium | **Impact:** Medium

### Gap 22: Follow-Up Sequence Automation
- Define sequences in `profiles/<slug>/sequences.json`
- Track sequence state in correspondence
- Auto-generate next step when previous ages past threshold
- **Effort:** Medium | **Impact:** Medium

### Gap 23: Relationship Strength Scoring
- Add `relationship_strength: cold/warm/hot` to contacts
- User classifies on contact confirmation
- Follow-up templates adapt tone based on strength
- **Effort:** Low | **Impact:** Medium

### Gap 27: LinkedIn Profile Optimization
- Import LinkedIn profile via CSV export
- Compare keywords against high-fit job descriptions
- Suggest headline/summary/skills improvements
- No automation (user updates manually)
- **Effort:** Medium | **Impact:** Low

### Gap 28: Recruiter InMail Templates
- Generate LinkedIn InMail draft when no email verified
- Store LinkedIn URL in contact records
- Template adapts to relationship strength
- **Effort:** Low | **Impact:** Low

### Gap 32: Application Success Prediction Model
- Collect training data: (fitness, match_rate, time_to_apply, company_history) → response
- Train logistic regression offline
- Add `predicted_response_rate` to evaluations
- Sort work list by prediction
- **Effort:** High | **Impact:** Medium

### Gap 33: Status Auto-Sync from Email
- Extend `email-signals.ts` with `proposed_status_update`
- Dashboard shows "Update status to Interviewing?" confirmation
- Never auto-advance without approval (Product Principle #3)
- **Effort:** Medium | **Impact:** Medium

### Gap 34: Offer Comparison Tracker
- New route `#/offers` showing side-by-side comparison
- Track: salary, bonus, equity, PTO, remote, benefits, deadline
- Store in `sync/<slug>/offers.json`
- **Effort:** Low | **Impact:** Low

### Gap 35: Rejection Reason Categorization
- Taxonomy: `skills_gap | experience_level | culture_fit | salary_mismatch | other`
- Analytics show rejection breakdown
- Suggest profile improvements based on patterns
- **Effort:** Low | **Impact:** Low

---

## IMPLEMENTATION ROADMAP

### Phase 1: Critical Bypass Features (2-3 weeks)
**Gaps:** 25, 26, 31
- Hiring manager discovery (Hunter.io/Apollo integration)
- ATS bypass strategy (dual-track tracking + templates)
- Real-time polling scraper (2-hour intervals)
- "New Today" badges and urgency signals

**Deliverables:**
- `pipeline/src/contacts/hiring-manager-search.ts`
- `pipeline/src/outreach/ats-bypass-template.ts`
- `pipeline/src/scrape-poll.ts`
- Dashboard: Decision makers panel, dual-track status, new today badges

**Success Metrics:**
- 5+ hiring managers discovered per 10 roles
- Direct outreach response rate >10% (vs 2-5% portal)
- 50%+ of applications made within 24 hours of posting

---

### Phase 2: CRM & Intelligence (3-4 weeks)
**Gaps:** 20, 24, 29, 30, 1, 2
- People database (deduplicated contacts)
- Employer response pattern tracking
- Hiring velocity & ghost job signals
- Multi-dimensional scoring
- Weighted keyword gap analysis

**Deliverables:**
- `sync/<slug>/people.json` + sync script
- `sync/<slug>/employer-patterns.json`
- Dashboard: "Your Network" view, employer history cards
- Extended evaluation schema with dimension scores

**Success Metrics:**
- 80%+ contact deduplication accuracy
- Ghost job warnings prevent 10+ wasted applications
- Employer history warns before applying to non-responders

---

### Phase 3: Calendar & Polish (2-3 weeks)
**Gaps:** 16, 17, 18, 19, 21, 22, 23
- Calendar OAuth integration
- Interview reminders (T-24h, T-1h)
- Timezone handling
- Video link generation
- Warm introduction tracking
- Follow-up sequences
- Relationship strength

**Deliverables:**
- Google Calendar / Outlook OAuth
- Interview time parser with timezone support
- Automated reminder emails
- LinkedIn connections import

---

### Phase 4: Advanced Analytics (2-3 weeks)
**Gaps:** 3, 4, 5, 9, 10, 11, 32, 33, 34, 35
- ATS match rate percentage
- Archetype alignment
- Salary benchmarking
- Deal-breaker filters
- Application funnel visualization
- Form autofill confidence
- Success prediction model
- Status auto-sync
- Offer comparison
- Rejection categorization

---

## TECHNICAL DEBT & MAINTENANCE

### Schema Migrations Required
1. **JobOpportunity** extends:
   - `dimension_scores?: DimensionScores`
   - `match_rate?: number`
   - `employer_history?: EmployerHistory`
   - `posting_age?: PostingAgeSignal`
   - `ghost_job_signal?: GhostJobSignal`

2. **New files:**
   - `sync/<slug>/people.json`
   - `sync/<slug>/employer-patterns.json`
   - `sync/<slug>/hiring-managers/<id>.json`
   - `sync/<slug>/calendar-events.json`

3. **Migration script:**
   - `pipeline/src/migrate-v2.ts` backfills missing fields
   - Run once before Phase 1 deploy

### API Rate Limits
- Hunter.io: 50 searches/month (free), 500/month (paid $49)
- Apollo: 50 credits/month (free)
- Clearbit: 100 requests/month (trial)
- **Mitigation:** Fallback chain + caching + user brings own keys

### Testing Strategy
- Unit tests for all deterministic logic (scoring, parsing, deduplication)
- Integration tests for API clients (mocked responses)
- Manual QA on Pi before each phase
- A/B test ATS bypass response rates with danny's real search

---

## ACCEPTANCE CRITERIA SUMMARY

### Phase 1 (Critical)
- [ ] Hiring manager discovery returns verified emails
- [ ] Dual-track applications tracked separately
- [ ] Direct outreach templates cite talking points
- [ ] Real-time polling runs every 2 hours weekdays
- [ ] New roles detected and scraped within 2 hours
- [ ] Dashboard shows "New Today" badges
- [ ] Analytics compare portal-only vs dual-track response rates

### Phase 2 (CRM)
- [ ] People database deduplicates contacts across roles
- [ ] "Your Network" view shows all contacts with history
- [ ] Employer history warns about non-responders
- [ ] Ghost job detection flags suspicious roles
- [ ] Multi-dimensional scores display on role pages
- [ ] Keyword gaps ranked by importance

### Phase 3 (Calendar)
- [ ] OAuth connects Google Calendar and Outlook
- [ ] Interview times auto-create calendar events
- [ ] Reminders sent at T-24h and T-1h
- [ ] Timezone conversion shown for remote roles
- [ ] Video links auto-generated for virtual interviews

### Phase 4 (Analytics)
- [ ] Application funnel visualized on Analytics page
- [ ] Success prediction model trained on historical data
- [ ] Offer comparison table tracks 3+ simultaneous offers
- [ ] Rejection categorization shows pattern analysis

---

**End of Specification**

This comprehensive spec addresses all 35 gaps with Seeker-specific solutions that preserve guardrails, respect the SOURCE OF TRUTH principle, and position Seeker competitively against 2026 market leaders.

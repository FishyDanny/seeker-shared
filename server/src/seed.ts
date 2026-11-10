// Seed script — writes a handful of sample evaluations and matching sample PDFs
// into a profile's sync directory so the dashboard renders end-to-end before the
// scoring pass has ever run. Safe to re-run: it overwrites by id.
//
// The ADS are invented (Northmark, Kelp & Co, and so on are not real employers).
// The EVIDENCE is cited, not made up: every `evidence_block_id` below names a block
// in the worked example at docs/example-profile/USER.md (Sam Okonkwo, who does
// not exist), and every claim is a rephrasing of that block. A profile started
// from that example therefore validates against these fixtures. That distinction
// is the whole point: fake ads are a fixture; experience no block records is the
// failure CLAUDE.md exists to prevent.
//
// If you point this at a profile with blocks of its own, retarget the block ids
// first. Citing a block that profile does not have fails `npm run validate`
// immediately, which is the intended safety net rather than an inconvenience to
// work around.

import { writeFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { buildSimplePdf } from "./pdf.js";
import type { RawJobFile } from "./types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..", "..");
const PROFILE = "danny";
const JOBS_DIR = join(ROOT, "sync", PROFILE, "jobs");
const RESUMES_DIR = join(ROOT, "sync", PROFILE, "resumes");

const now = (offsetDays: number): string =>
  new Date(Date.UTC(2026, 6, 6) - offsetDays * 86400000).toISOString();

const sampleJobs: RawJobFile[] = [
  {
    id: "northmark-reporting-analyst-a1b2c3",
    job_title: "Reporting Analyst",
    company: "Northmark Freight",
    location: "Melbourne VIC (hybrid)",
    salary_range: "$85k - $95k + super",
    url: "https://www.seek.com.au/job/00000001",
    date_found: now(0),
    fitness_score: 71,
    gap_analysis:
      "The ad wants three years of reporting experience and ownership of a Tableau estate. Sam has built 6 Power BI dashboards and rebuilt a daily report as a dbt model, but the paid analysis work is two years and no block mentions Tableau. The tool and the tenure are the real gaps, not the reporting craft.",
    talking_points: [
      {
        pain_point: "Reports are maintained by hand and nobody trusts the numbers.",
        evidence_block_id: "block:work-northbridge-analyst",
        pitch:
          "At Northbridge Logistics I rebuilt the on-time-delivery report from a hand-maintained spreadsheet into a dbt model refreshed hourly, cutting the time to produce it from 3 hours a day to nothing.",
      },
      {
        pain_point: "Data quality problems go unnoticed for months.",
        evidence_block_id: "block:work-northbridge-analyst",
        pitch:
          "I found and corrected a duplicate-join error that had been overstating completed deliveries by 4% for eleven months.",
      },
      {
        pain_point: "Needs someone who can forecast demand, not just report on it.",
        evidence_block_id: "block:study-supply-chain-forecasting",
        pitch:
          "In BUSA30012 Applied Forecasting at the University of Melbourne I built a seasonal ARIMA model of weekly demand and compared it against a naive baseline across 3 years of held-out data.",
      },
    ],
    resume_path: "northmark-reporting-analyst-a1b2c3.pdf",
    status: "New Match",
    source_of_truth_blocks: [
      "block:work-northbridge-analyst",
      "block:study-supply-chain-forecasting",
    ],
    ad_keywords_matched: ["SQL", "Power BI", "dbt", "reporting", "data quality", "forecasting"],
    ad_keywords_missing: ["3+ years reporting", "Tableau", "SAP"],
    score_breakdown: {
      requirement_count: 9,
      matched_count: 6,
      keyword_score: 40,
      metric_score: 31,
      metric_rationale:
        "Blocks cover the reporting requirements well and carry concrete figures, but the ad's tenure and Tableau asks are not met by any block.",
    },
    scraped_at: now(0),
    evaluated_at: now(0),
  },
  {
    id: "kelp-and-co-data-analyst-d4e5f6",
    job_title: "Data Analyst",
    company: "Kelp & Co",
    location: "Remote (AU)",
    salary_range: "$80k - $90k",
    url: "https://www.seek.com.au/job/00000002",
    date_found: now(1),
    fitness_score: 64,
    gap_analysis:
      "Ad asks for e-commerce analytics and experience with a subscription billing stack. Sam's analysis work is in logistics and no block records any e-commerce or subscription data, so the domain is a gap even though the tooling matches.",
    talking_points: [
      {
        pain_point: "Pipelines break silently overnight.",
        evidence_block_id: "block:work-northbridge-analyst",
        pitch:
          "I own the daily operations reporting for a fleet of 120 vehicles at Northbridge Logistics, on SQL, Python, dbt and Airflow.",
      },
      {
        pain_point: "Finance and operations each keep their own version of the numbers.",
        evidence_block_id: "block:work-northbridge-analyst",
        pitch:
          "I built 6 Power BI dashboards that the operations and finance teams use weekly.",
      },
      {
        pain_point: "Expense tracking lives in a shared spreadsheet.",
        evidence_block_id: "block:extracurricular-datasoc-treasurer",
        pitch:
          "As unpaid Treasurer of the Melbourne Data Science Society I managed a budget of $9,000 across 11 events and moved expense tracking onto a reconciled ledger.",
      },
    ],
    resume_path: "kelp-and-co-data-analyst-d4e5f6.pdf",
    status: "New Match",
    source_of_truth_blocks: [
      "block:work-northbridge-analyst",
      "block:extracurricular-datasoc-treasurer",
    ],
    ad_keywords_matched: ["SQL", "Python", "Power BI", "Airflow", "dashboards"],
    ad_keywords_missing: ["e-commerce analytics", "subscription billing", "Recharge"],
    score_breakdown: {
      requirement_count: 8,
      matched_count: 5,
      keyword_score: 38,
      metric_score: 26,
      metric_rationale:
        "The tooling requirements map cleanly onto a current role, but the ad's e-commerce targets have no supporting figure in any block.",
    },
    scraped_at: now(1),
    evaluated_at: now(1),
  },
  {
    id: "bayside-junior-business-analyst-g7h8i9",
    job_title: "Junior Business Analyst",
    company: "Bayside Transport Group",
    location: "Melbourne VIC (on-site)",
    salary_range: "$75k - $82k",
    url: "https://www.seek.com.au/job/00000003",
    date_found: now(2),
    fitness_score: 78,
    gap_analysis:
      "Strong on SQL, reporting and logistics operations. The ad names process mapping in BPMN and stakeholder workshops, neither of which appears in any block — Sam should treat both as things to learn rather than claim.",
    talking_points: [
      {
        pain_point: "Needs someone who already understands fleet operations.",
        evidence_block_id: "block:work-northbridge-analyst",
        pitch:
          "I own the daily operations reporting for a fleet of 120 vehicles, so the delivery and dispatch data this role works with is the data I work with now.",
      },
      {
        pain_point: "The team runs lean and the analyst has to keep a shift running too.",
        evidence_block_id: "block:work-cafe-shift-supervisor",
        pitch:
          "As a part-time Shift Supervisor at Halcyon Coffee I supervised a team of 4 across weekend trade, wrote the rosters and handled cash reconciliation at close.",
      },
      {
        pain_point: "Analysis has to be written up for people who will not read the code.",
        evidence_block_id: "block:study-supply-chain-forecasting",
        pitch:
          "For BUSA30012 Applied Forecasting at the University of Melbourne I wrote the 4,000-word report that set the forecasting model against its baseline.",
      },
    ],
    resume_path: "bayside-junior-business-analyst-g7h8i9.pdf",
    status: "New Match",
    source_of_truth_blocks: [
      "block:work-northbridge-analyst",
      "block:work-cafe-shift-supervisor",
      "block:study-supply-chain-forecasting",
    ],
    ad_keywords_matched: [
      "SQL",
      "reporting",
      "logistics",
      "stakeholder reporting",
      "rostering",
      "written analysis",
    ],
    ad_keywords_missing: ["BPMN process mapping", "stakeholder workshops", "Jira"],
    score_breakdown: {
      requirement_count: 9,
      matched_count: 6,
      keyword_score: 40,
      metric_score: 38,
      metric_rationale:
        "The ad's quantitative asks are about operational scale rather than tenure, and the 120-vehicle reporting work speaks to it directly.",
    },
    scraped_at: now(2),
    evaluated_at: now(2),
  },
];

function resumeLines(job: RawJobFile): string[] {
  const lines: string[] = [];
  lines.push("SAMPLE — seeded fixture, not a real application");
  lines.push(`${job.job_title} at ${job.company}`);
  lines.push("Generated by npm run seed to exercise the dashboard.");
  lines.push("");
  lines.push("PROFESSIONAL SUMMARY");
  lines.push(
    `Every claim below is a rephrasing of a verified Source of Truth block ` +
      `(${job.source_of_truth_blocks.join(", ")}). The job ad itself is invented.`,
  );
  lines.push("");
  lines.push("INTERVIEW TALKING POINTS");
  job.talking_points.forEach((tp, i) => {
    lines.push(`${i + 1}. ${tp.pain_point}`);
    lines.push(`   Evidence: ${tp.evidence_block_id}`);
    lines.push(`   Pitch: ${tp.pitch}`);
    lines.push("");
  });
  lines.push("GAPS (honestly stated)");
  lines.push(job.gap_analysis);
  return lines;
}

/**
 * Refuse to seed over real pipeline output.
 *
 * Seeding is a first-run convenience. Once a profile has scored ads of its own,
 * dropping four invented ones beside them puts fictional employers on the same
 * board as real ones, and the operator has no way to tell which is which.
 */
async function hasRealEvaluations(): Promise<boolean> {
  try {
    const files = (await readdir(JOBS_DIR)).filter((f) => f.endsWith(".json"));
    const seeded = new Set(sampleJobs.map((j) => `${j.id}.json`));
    return files.some((f) => !seeded.has(f));
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  if (await hasRealEvaluations()) {
    console.error(
      `refusing to seed: sync/${PROFILE}/jobs already holds evaluations this script did not write.\n` +
        "Seeding is for an empty profile. Clear the directory first if you really want fixtures.",
    );
    process.exit(1);
  }

  await mkdir(JOBS_DIR, { recursive: true });
  await mkdir(RESUMES_DIR, { recursive: true });

  for (const job of sampleJobs) {
    await writeFile(join(JOBS_DIR, `${job.id}.json`), JSON.stringify(job, null, 2), "utf8");
    // The last sample deliberately gets no PDF, so the dashboard's "Resume
    // pending" state is exercised without needing a fourth fixture for it.
    if (job !== sampleJobs[sampleJobs.length - 1]) {
      await writeFile(join(RESUMES_DIR, job.resume_path), buildSimplePdf(resumeLines(job)));
      console.log(`seeded ${job.id}`);
    } else {
      console.log(`seeded ${job.id} (resume intentionally pending)`);
    }
  }

  console.log(`Done. ${sampleJobs.length} jobs written to ${JOBS_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

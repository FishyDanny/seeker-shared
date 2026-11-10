// Shapes for the pre-evaluation half of the pipeline.
//
// Split out from raw.ts so the dedupe pass can depend on the types without a
// cycle back through the filesystem reader.

export type FilterVerdict = "pass" | "reject" | "unfiltered";

/**
 * One role listed more than once, as recorded in queue.json by the pipeline's
 * dedupe step. Mirrors DuplicateGroup in pipeline/src/types.ts.
 */
export interface DuplicateGroup {
  primary: string;
  copies: string[];
}

/** One place a role was seen. A role listed twice has two of these. */
export interface ScrapedAdSighting {
  id: string;
  source?: string;
  url: string;
  location?: string;
  scraped_at: string;
}

export interface ScrapedAd {
  id: string;
  source?: string;
  job_title: string;
  company: string;
  location?: string;
  salary_range?: string;
  url: string;
  body: string;
  body_chars: number;
  scraped_at: string;
  verdict: FilterVerdict;
  disqualifier?: string;
  filter_reason?: string;
  evaluated: boolean;
  /**
   * Every listing this row stands for, oldest first. Always at least one entry.
   * Present only after the dedupe pass has run.
   */
  sightings?: ScrapedAdSighting[];
  /** Listings folded into this row. Zero for a role seen once. */
  duplicate_count?: number;
}

export interface ScrapeSummary {
  /** Ad files on disk, before duplicates are collapsed. */
  total: number;
  /** Distinct roles — the number of rows the dashboard renders. */
  unique: number;
  /** Ad files folded into another row. */
  duplicates_collapsed: number;
  passed: number;
  rejected: number;
  unfiltered: number;
  evaluated: number;
  /** What ran the pre-filter, e.g. "title rules". Null when it has never run. */
  filter_by: string | null;
  filtered_at: string | null;
  ads: ScrapedAd[];
  /**
   * Set when the rows were left out on purpose (`?counts=1`, what the board
   * polls with). An empty `ads` without it means no ads; with it, nothing
   * about the rows was said.
   */
  rows_omitted?: boolean;
}

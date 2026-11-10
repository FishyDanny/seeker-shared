// Tier 1 — applicant tracking system board APIs.
//
// An ATS publishes its customers' open roles as JSON so aggregators can index
// them. That is a supported interface, not a scrape: no browser, no selectors,
// one request for a whole board, and a response shape the vendor versions.
// Where an employer runs one of these, it is unambiguously the right way in.
//
// Every adapter below was written against a live payload, and the field names
// are the ones that response actually used. That mattered more than it sounds:
// while building this, five of seven guessed company slugs returned 404, and a
// 404 is indistinguishable from an employer with nothing open. An adapter
// written against an imagined schema fails the same silent way.
//
// Verified board responses this was built from:
//   greenhouse       boards-api.greenhouse.io/v1/boards/airbnb/jobs      195 roles
//   lever            api.lever.co/v0/postings/leverdemo                  388 roles
//   ashby            api.ashbyhq.com/posting-api/job-board/linear         24 roles
//   smartrecruiters  api.smartrecruiters.com/v1/companies/Canva/postings 100 roles
//   workday          cba.wd3.myworkdayjobs.com/.../CommBank_Careers      267 roles
//
// Every request below asks the host's robots.txt first (`api-robots.ts`). Since
// 21 October 2026 that refuses SmartRecruiters, whose API host disallows every
// agent but LinkedIn's; its adapter stays so a link to it is still recognised
// and reported by name, rather than vanishing into "no board found".

import { assertApiAllowed } from "./api-robots.js";
import { normaliseText, toText } from "./html-text.js";
import { fetchJson, postJson, REQUEST_DELAY_MS, sleep } from "./http.js";
import type { AtsProvider, ExtractedPosting } from "./types.js";

/** GET an ATS API once its host's robots.txt allows the path. */
async function readJson<T>(url: string): Promise<T> {
  await assertApiAllowed(url);
  return fetchJson<T>(url);
}

/** POST to an ATS search once its host's robots.txt allows the path. */
async function readPostJson<T>(url: string, body: unknown): Promise<T> {
  await assertApiAllowed(url);
  return postJson<T>(url, body);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Read `a.b` where either level may be missing or the wrong type. */
function nested(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

/**
 * An adapter for one ATS.
 *
 * `list` returns everything on the board. `hydrate` is present only for a
 * provider whose list call does not carry the description — SmartRecruiters is
 * the one such case, and its per-posting fetch is why the caller filters by
 * title before hydrating rather than after.
 */
export interface AtsAdapter {
  provider: AtsProvider;
  /** Human name for logs and for the discovery report. */
  label: string;
  /** True when `list` returns postings with an empty body that `hydrate` fills. */
  needsHydration: boolean;
  list(slug: string): Promise<ExtractedPosting[]>;
  hydrate(slug: string, posting: ExtractedPosting): Promise<ExtractedPosting>;
}

// ---------------------------------------------------------------- Greenhouse

interface GreenhouseJob {
  title?: unknown;
  absolute_url?: unknown;
  location?: unknown;
  content?: unknown;
  company_name?: unknown;
  first_published?: unknown;
  updated_at?: unknown;
  application_deadline?: unknown;
}

const greenhouse: AtsAdapter = {
  provider: "greenhouse",
  label: "Greenhouse",
  needsHydration: false,

  async list(slug: string): Promise<ExtractedPosting[]> {
    const payload = await readJson<{ jobs?: unknown }>(
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`,
    );
    return arr(payload.jobs).flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const job = entry as GreenhouseJob;
      const title = str(job.title);
      const url = str(job.absolute_url);
      if (title === "" || url === "") return [];

      // Greenhouse entity-escapes the whole HTML fragment on the way out, so
      // `content` arrives as "&lt;p&gt;...". `toText` runs to a fixed point,
      // which is what unwraps that: the first pass decodes the escaping and the
      // second strips the tags it exposed. A single pass would leave literal
      // "<p>" in the prose.
      const body = toText(str(job.content));
      if (body === "") return [];

      return [
        {
          title,
          company: str(job.company_name) || slug,
          location: str(nested(job.location, "name")) || undefined,
          url,
          body,
          posted_at: str(job.first_published) || str(job.updated_at) || undefined,
          closes_at: str(job.application_deadline) || undefined,
          tier: "ats-api",
        } satisfies ExtractedPosting,
      ];
    });
  },

  async hydrate(_slug: string, posting: ExtractedPosting): Promise<ExtractedPosting> {
    return posting;
  },
};

// --------------------------------------------------------------------- Lever

interface LeverList {
  text?: unknown;
  content?: unknown;
}

/**
 * Lever splits an ad across four fields, and reassembling them in the order the
 * hosted page renders is the difference between a readable ad and a description
 * whose requirements are missing. `lists` in particular holds the bullet blocks
 * — the qualifications — which is exactly what the scoring step matches against.
 */
function leverBody(entry: Record<string, unknown>): string {
  const parts: string[] = [];

  // The "Plain" fields are Lever's rendering of the rich-text ones, not a
  // guarantee. One posting's `descriptionPlain` carries a raw `<img ...>` an
  // employer pasted into the editor, so they go through `toText` as well — which
  // is a no-op on text that really is plain.
  const opening = toText(str(entry.openingPlain));
  if (opening !== "") parts.push(opening);

  const description = toText(str(entry.descriptionPlain)) || toText(str(entry.description));
  if (description !== "" && !parts.includes(description)) parts.push(description);

  for (const block of arr(entry.lists)) {
    if (!isRecord(block)) continue;
    const list = block as LeverList;
    const heading = str(list.text);
    const items = toText(str(list.content));
    if (items === "") continue;
    parts.push(heading === "" ? items : `${heading}\n${items}`);
  }

  const additional = toText(str(entry.additionalPlain)) || toText(str(entry.additional));
  if (additional !== "") parts.push(additional);

  return normaliseText(parts.join("\n\n"));
}

const lever: AtsAdapter = {
  provider: "lever",
  label: "Lever",
  needsHydration: false,

  async list(slug: string): Promise<ExtractedPosting[]> {
    const payload = await readJson<unknown>(
      `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
    );
    return arr(payload).flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const title = str(entry.text);
      const url = str(entry.hostedUrl);
      if (title === "" || url === "") return [];
      const body = leverBody(entry);
      if (body === "") return [];

      // createdAt is milliseconds since the epoch, not an ISO string.
      const created = typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt)
        ? new Date(entry.createdAt).toISOString()
        : "";

      const workplace = str(entry.workplaceType);
      const location = str(nested(entry.categories, "location"));

      return [
        {
          title,
          company: slug,
          location:
            location === ""
              ? undefined
              : workplace === "" || workplace.toLowerCase() === "unspecified"
                ? location
                : `${location} (${workplace})`,
          url,
          body,
          posted_at: created === "" ? undefined : created,
          employment_type: str(nested(entry.categories, "commitment")) || undefined,
          tier: "ats-api",
        } satisfies ExtractedPosting,
      ];
    });
  },

  async hydrate(_slug: string, posting: ExtractedPosting): Promise<ExtractedPosting> {
    return posting;
  },
};

// --------------------------------------------------------------------- Ashby

const ashby: AtsAdapter = {
  provider: "ashby",
  label: "Ashby",
  needsHydration: false,

  async list(slug: string): Promise<ExtractedPosting[]> {
    const payload = await readJson<{ jobs?: unknown }>(
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}` +
        `?includeCompensation=true`,
    );
    return arr(payload.jobs).flatMap((entry) => {
      if (!isRecord(entry)) return [];
      // isListed false means the employer has unpublished it. Ashby still
      // returns it; treating that as an open role would queue a vacancy the
      // operator cannot apply for.
      if (entry.isListed === false) return [];

      const title = str(entry.title);
      const url = str(entry.jobUrl);
      if (title === "" || url === "") return [];
      // As with Lever, "plain" is a rendering rather than a guarantee.
      const body = toText(str(entry.descriptionPlain)) || toText(str(entry.descriptionHtml));
      if (body === "") return [];

      const locations = [
        str(entry.location),
        ...arr(entry.secondaryLocations).map((l) => str(nested(l, "location")) || str(l)),
      ].filter((l) => l !== "");

      // Ashby publishes a rendered pay band only when the employer chose to show
      // one. Read it when present and leave the field unset otherwise; a salary
      // this pipeline invented would be a fabricated number in the corpus.
      const tier = nested(entry.compensation, "compensationTierSummary");

      return [
        {
          title,
          company: slug,
          location: locations.length === 0 ? undefined : [...new Set(locations)].join(" / "),
          salary_range: str(tier) === "" ? undefined : str(tier),
          url,
          body,
          posted_at: str(entry.publishedAt) || undefined,
          employment_type: str(entry.employmentType) || undefined,
          tier: "ats-api",
        } satisfies ExtractedPosting,
      ];
    });
  },

  async hydrate(_slug: string, posting: ExtractedPosting): Promise<ExtractedPosting> {
    return posting;
  },
};

// ----------------------------------------------------------- SmartRecruiters

/** The section order SmartRecruiters' own hosted posting page renders. */
const SR_SECTIONS = [
  "companyDescription",
  "jobDescription",
  "qualifications",
  "additionalInformation",
] as const;

const smartrecruiters: AtsAdapter = {
  provider: "smartrecruiters",
  label: "SmartRecruiters",
  // The postings list carries titles and locations but no description at all;
  // the ad body lives behind a fetch per posting. That is the whole reason the
  // caller title-filters before hydrating: a 400-role board would otherwise be
  // 400 requests to read the handful that are in scope.
  needsHydration: true,

  async list(slug: string): Promise<ExtractedPosting[]> {
    const postings: ExtractedPosting[] = [];
    const limit = 100;

    for (let offset = 0; offset < 1000; offset += limit) {
      const payload = await readJson<{ content?: unknown; totalFound?: unknown }>(
        `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings` +
          `?limit=${limit}&offset=${offset}`,
      );
      const page = arr(payload.content);
      if (page.length === 0) break;

      for (const entry of page) {
        if (!isRecord(entry)) continue;
        const title = str(entry.name);
        const id = str(entry.id);
        if (title === "" || id === "") continue;

        // `fullLocation` is assembled by SmartRecruiters from city, region and
        // country without dropping the blanks, so a posting with no region
        // arrives as "Austin, , United States". Rebuilding from the parts is
        // both tidier and identical where the vendor's own string is well formed.
        const location = [
          str(nested(entry.location, "city")),
          str(nested(entry.location, "region")),
          str(nested(entry.location, "country")).toUpperCase(),
        ]
          .filter((p) => p !== "")
          .join(", ");

        postings.push({
          title,
          company: str(nested(entry.company, "name")) || slug,
          location: location === "" ? undefined : location,
          // The public url carries a title suffix this list response does not
          // supply. The id form redirects to it, and `hydrate` replaces this
          // with the canonical `postingUrl` the detail call returns.
          url: `https://jobs.smartrecruiters.com/${encodeURIComponent(slug)}/${id}`,
          body: "",
          posted_at: str(entry.releasedDate) || undefined,
          employment_type: str(nested(entry.typeOfEmployment, "label")) || undefined,
          tier: "ats-api",
        });
      }

      const total = Number(str(payload.totalFound));
      if (!Number.isFinite(total) || offset + limit >= total) break;
      await sleep(REQUEST_DELAY_MS);
    }

    return postings;
  },

  async hydrate(slug: string, posting: ExtractedPosting): Promise<ExtractedPosting> {
    const id = posting.url.split("/").pop() ?? "";
    if (id === "") return posting;

    const detail = await readJson<Record<string, unknown>>(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings/${id}`,
    );

    const sections = nested(nested(detail, "jobAd"), "sections");
    const body = SR_SECTIONS.map((name) => {
      const section = nested(sections, name);
      const text = toText(str(nested(section, "text")));
      if (text === "") return "";
      const heading = str(nested(section, "title"));
      return heading === "" ? text : `${heading}\n${text}`;
    })
      .filter((part) => part !== "")
      .join("\n\n");

    return {
      ...posting,
      url: str(detail.postingUrl) || posting.url,
      body: normaliseText(body),
    };
  },
};

// ------------------------------------------------------------------- Workday

/**
 * Workday's board is addressed by a tenant and a site, so its slug carries both.
 *
 * `cba.wd3.myworkdayjobs.com/CommBank_Careers` gives the host to call and the
 * site to call it about; the tenant is the host's first label, which is how
 * Workday composes the public address in the first place. Splitting it here
 * rather than adding fields to EmployerSource keeps one shape for every provider.
 */
interface WorkdayBoard {
  host: string;
  tenant: string;
  site: string;
}

function parseWorkdaySlug(slug: string): WorkdayBoard {
  const [host, site] = slug.replace(/^https?:\/\//, "").replace(/\/+$/, "").split("/");
  if (host === undefined || site === undefined || host === "" || site === "") {
    throw new Error(
      `workday slug must be "<tenant-host>/<site>", ` +
        `e.g. cba.wd3.myworkdayjobs.com/CommBank_Careers (got "${slug}")`,
    );
  }
  const tenant = host.split(".")[0] ?? "";
  if (tenant === "") throw new Error(`workday host has no tenant label: "${host}"`);
  return { host, tenant, site };
}

const workdayCxs = (board: WorkdayBoard): string =>
  `https://${board.host}/wday/cxs/${board.tenant}/${board.site}`;

/**
 * True for a `locationsText` that counts places instead of naming one.
 *
 * Workday's list response renders a multi-site posting as "6 Locations". That is
 * a count, and treating it as a location string is how the role this adapter was
 * written for would have been discarded: the 2027 CommBank Graduate Campaign is
 * a six-location posting, so a `sydney|nsw` filter matched on "6 Locations"
 * rejects the very ad the board was added to reach. The places are stated on the
 * detail call, so the honest answer at list time is that the board has not said.
 */
function isLocationCount(text: string): boolean {
  return /^\d+\s+locations?$/i.test(text);
}

interface WorkdayListing {
  title?: unknown;
  externalPath?: unknown;
  locationsText?: unknown;
}

const workday: AtsAdapter = {
  provider: "workday",
  label: "Workday",
  // The search response carries a title, a path and a location count — no
  // description at all. As with SmartRecruiters, the body is one fetch per
  // posting, which is why the caller title-filters before hydrating.
  needsHydration: true,

  async list(slug: string): Promise<ExtractedPosting[]> {
    const board = parseWorkdaySlug(slug);
    const postings: ExtractedPosting[] = [];
    // Workday clamps the page size and silently errors above it: asking for 100
    // returns no jobPostings array at all rather than a truncated one. 20 is what
    // its own careers site requests.
    const limit = 20;
    // Workday reports `total` on the first page and sends `total: 0` on every
    // page after it. Trusting it per-page stops the walk at offset 20 and returns
    // 40 of 267 roles — which is the failure this whole directory is written
    // against, because a board that under-reports looks exactly like a working
    // one. So the count is taken from the first page that states a real one, and
    // a short page is what actually ends the walk.
    let total = 0;

    for (let offset = 0; offset < 2000; offset += limit) {
      const payload = await readPostJson<{ jobPostings?: unknown; total?: unknown }>(
        `${workdayCxs(board)}/jobs`,
        { appliedFacets: {}, limit, offset, searchText: "" },
      );
      const page = arr(payload.jobPostings);
      if (page.length === 0) break;

      const reported = Number(str(payload.total));
      if (Number.isFinite(reported) && reported > total) total = reported;

      for (const entry of page) {
        if (!isRecord(entry)) continue;
        const listing = entry as WorkdayListing;
        const title = str(listing.title);
        const path = str(listing.externalPath);
        if (title === "" || path === "") continue;

        const locationsText = str(listing.locationsText);

        postings.push({
          title,
          company: board.tenant,
          location: locationsText === "" || isLocationCount(locationsText)
            ? undefined
            : locationsText,
          // The public page, which is what a person opens. `hydrate` replaces it
          // with the `externalUrl` the detail call states, where they disagree.
          url: `https://${board.host}/${board.site}${path}`,
          body: "",
          tier: "ats-api",
        });
      }

      // A page shorter than the limit is the end of the board. The count, where
      // one was ever stated, is the second stop so a board that keeps answering
      // cannot spin.
      if (page.length < limit) break;
      if (total > 0 && offset + limit >= total) break;
      await sleep(REQUEST_DELAY_MS);
    }

    return postings;
  },

  async hydrate(slug: string, posting: ExtractedPosting): Promise<ExtractedPosting> {
    const board = parseWorkdaySlug(slug);
    // The detail call takes the same externalPath the list returned, which is
    // recoverable from the url built above by removing the site prefix.
    const path = posting.url.replace(`https://${board.host}/${board.site}`, "");
    if (path === "" || !path.startsWith("/")) return posting;

    const detail = await readJson<{ jobPostingInfo?: unknown }>(
      `${workdayCxs(board)}${path}`,
    );
    const info = detail.jobPostingInfo;
    if (!isRecord(info)) return posting;

    // Every place the posting names, primary first. This is the field the list
    // response was counting, and reading it here is what lets a multi-location
    // role be matched against the operator's location filter at all.
    const locations = [
      str(info.location),
      ...arr(info.additionalLocations).map((l) => str(l)),
    ].filter((l) => l !== "");

    const body = normaliseText(toText(str(info.jobDescription)));

    return {
      ...posting,
      url: str(info.externalUrl) || posting.url,
      location: locations.length === 0 ? posting.location : [...new Set(locations)].join(" / "),
      body,
      // `startDate` is the ISO date the requisition was posted. `postedOn` in the
      // list response is prose — "Posted Yesterday" — and is deliberately unused.
      posted_at: str(info.startDate) || undefined,
      // Workday states a real closing date, which most boards do not. It is the
      // difference between preparing an application and preparing a late one.
      closes_at: str(info.endDate) || undefined,
      employment_type: str(info.timeType) || undefined,
      // `canApply` is the board's own statement that the form is open here. This
      // is the ATS that receives the application, so it is a fact rather than a
      // reading of the page — the same argument employers.ts makes for on-platform.
      direct_apply: info.canApply === true ? true : undefined,
    };
  },
};

const ADAPTERS: Record<AtsProvider, AtsAdapter> = {
  greenhouse,
  lever,
  ashby,
  smartrecruiters,
  workday,
};

export function adapterFor(provider: AtsProvider): AtsAdapter {
  return ADAPTERS[provider];
}

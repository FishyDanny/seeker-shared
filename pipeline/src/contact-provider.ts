// Third-party contact lookups.
//
// The local sources in contact-sources.ts read what the employer published and
// construct the rest. A provider does something Seeker structurally cannot: it
// returns addresses observed in the wild, with the pages they were observed on.
// That is genuinely better evidence than a naming convention, so a provider
// result outranks a constructed one — but it is still somebody else's claim, and
// it is recorded as "provider said so", with their source URLs, rather than
// merged into the addresses the ad itself printed.
//
// Hunter is the only adapter today. The shape here is an interface rather than a
// direct call so a second one is an addition instead of a rewrite, and so the
// default of running no provider at all is a first-class configuration rather
// than an unset key that fails at request time.
//
// The API key is read from the environment (HUNTER_API_KEY), never from
// config/seeker.json — that file is committed and a key is a secret. Same
// arrangement the mail ingestion uses for its mailbox credentials.

import type { ContactCandidate, ContactVerification } from "./types.js";
import { makeCandidate, isValidEmail } from "./contact-sources.js";

const HUNTER_BASE = "https://api.hunter.io/v2";
/** Providers are metered per call, so a lookup that hangs must not retry itself. */
const REQUEST_TIMEOUT_MS = 20_000;

export interface ProviderLookup {
  jobId: string;
  domain: string;
  company: string;
  /** Named people already harvested from the ad, for a targeted finder call. */
  people: { name: string; role_title?: string }[];
  now: string;
}

export interface ProviderResult {
  candidates: ContactCandidate[];
  /** What ran and what came back, for the attempt log. */
  detail: string;
  error?: string;
}

export interface ContactProviderAdapter {
  name: string;
  /** False when the adapter has no credentials, so the caller can say why. */
  configured(): boolean;
  lookup(input: ProviderLookup): Promise<ProviderResult>;
}

/** Hunter's own verification vocabulary, mapped onto Seeker's. */
function mapVerification(status: unknown): ContactVerification {
  switch (status) {
    case "valid":
      return "smtp_accepted";
    case "invalid":
      return "smtp_rejected";
    case "accept_all":
      return "catch_all";
    default:
      // "unknown", "webmail", "disposable" and anything unrecognised all mean
      // the provider did not establish deliverability. Reporting any of them as
      // a pass would put their uncertainty behind Seeker's tick.
      return "unchecked";
  }
}

interface HunterEmail {
  value?: unknown;
  type?: unknown;
  confidence?: unknown;
  first_name?: unknown;
  last_name?: unknown;
  position?: unknown;
  department?: unknown;
  sources?: unknown;
  verification?: unknown;
}

function firstSourceUrl(sources: unknown): string | undefined {
  if (!Array.isArray(sources)) return undefined;
  for (const entry of sources) {
    if (entry && typeof entry === "object") {
      const uri = (entry as Record<string, unknown>).uri;
      if (typeof uri === "string" && uri !== "") return uri;
    }
  }
  return undefined;
}

function fullName(email: HunterEmail): string | undefined {
  const first = typeof email.first_name === "string" ? email.first_name : "";
  const last = typeof email.last_name === "string" ? email.last_name : "";
  const name = `${first} ${last}`.trim();
  return name === "" ? undefined : name;
}

async function getJson(url: string): Promise<{ ok: boolean; body: unknown; status: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as unknown;
    return { ok: res.ok, body, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hunter.io — domain search plus a targeted finder call per named person.
 *
 * Domain search is the useful call: it returns the addresses Hunter has seen at
 * the company, filtered here to the people who would actually be hiring. The
 * finder is only worth a call when the ad already named someone, because then
 * there is a specific question to ask rather than a list to browse.
 */
export class HunterAdapter implements ContactProviderAdapter {
  readonly name = "hunter";

  private readonly key: string;

  constructor(key: string = process.env.HUNTER_API_KEY ?? "") {
    this.key = key.trim();
  }

  configured(): boolean {
    return this.key !== "";
  }

  private url(path: string, params: Record<string, string>): string {
    const url = new URL(`${HUNTER_BASE}/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set("api_key", this.key);
    return url.toString();
  }

  async lookup(input: ProviderLookup): Promise<ProviderResult> {
    if (!this.configured()) {
      return {
        candidates: [],
        detail: "Hunter is selected but HUNTER_API_KEY is not set",
        error: "no_api_key",
      };
    }

    const candidates: ContactCandidate[] = [];
    const notes: string[] = [];

    try {
      const search = await getJson(
        this.url("domain-search", {
          domain: input.domain,
          limit: "20",
          // People who hire. Without this the response is mostly engineers and
          // the operator has to read twenty rows to find the recruiter.
          department: "hr,executive,management",
        }),
      );

      if (!search.ok) {
        const message = errorMessage(search.body) ?? `HTTP ${search.status}`;
        return {
          candidates: [],
          detail: `Hunter domain search for ${input.domain} failed`,
          error: message,
        };
      }

      const data = asRecord(asRecord(search.body)?.data);
      const emails = Array.isArray(data?.emails) ? (data.emails as HunterEmail[]) : [];
      for (const entry of emails) {
        const email = typeof entry.value === "string" ? entry.value.toLowerCase() : "";
        if (!isValidEmail(email)) continue;
        const generic = entry.type === "generic";
        const verification = mapVerification(
          asRecord(entry.verification)?.status ?? undefined,
        );
        const confidence =
          typeof entry.confidence === "number" && Number.isFinite(entry.confidence)
            ? entry.confidence
            : 50;

        candidates.push(
          withVerification(
            makeCandidate({
              jobId: input.jobId,
              email,
              domain: input.domain,
              source: "provider",
              // Hunter's own score, kept as-is rather than rescaled. Rescaling
              // would make the number Seeker's opinion, and it is not.
              confidence,
              name: generic ? undefined : fullName(entry),
              role_title: typeof entry.position === "string" ? entry.position : undefined,
              generic,
              evidence: {
                summary: `Hunter domain search for ${input.domain} (confidence ${confidence})`,
                url: firstSourceUrl(entry.sources),
              },
              now: input.now,
            }),
            verification,
            input.now,
          ),
        );
      }
      notes.push(`domain search returned ${emails.length}`);
    } catch (err: unknown) {
      return {
        candidates: [],
        detail: `Hunter domain search for ${input.domain} failed`,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    // One finder call per person the ad named, and no more. Each is a metered
    // request, and a run over a queue of thirty roles would otherwise burn a
    // month's quota in an afternoon.
    for (const person of input.people.slice(0, 3)) {
      try {
        const found = await getJson(
          this.url("email-finder", { domain: input.domain, full_name: person.name }),
        );
        if (!found.ok) {
          notes.push(`finder for ${person.name}: HTTP ${found.status}`);
          continue;
        }
        const data = asRecord(asRecord(found.body)?.data);
        const email = typeof data?.email === "string" ? data.email.toLowerCase() : "";
        if (!isValidEmail(email)) {
          notes.push(`finder had no address for ${person.name}`);
          continue;
        }
        if (candidates.some((c) => c.email === email)) continue;

        const score = typeof data?.score === "number" ? data.score : 50;
        candidates.push(
          withVerification(
            makeCandidate({
              jobId: input.jobId,
              email,
              domain: input.domain,
              source: "provider",
              confidence: score,
              name: person.name,
              role_title:
                person.role_title ??
                (typeof data?.position === "string" ? data.position : undefined),
              evidence: {
                summary: `Hunter email finder for "${person.name}" at ${input.domain} (score ${score})`,
                url: firstSourceUrl(data?.sources),
              },
              now: input.now,
            }),
            mapVerification(asRecord(data?.verification)?.status ?? undefined),
            input.now,
          ),
        );
      } catch (err: unknown) {
        notes.push(
          `finder for ${person.name} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      candidates,
      detail: `Hunter: ${notes.join("; ")}`,
    };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorMessage(body: unknown): string | null {
  const errors = asRecord(body)?.errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const first = asRecord(errors[0]);
  const details = first?.details;
  return typeof details === "string" ? details : null;
}

/** Attach a verification the provider supplied, dated to the lookup. */
function withVerification(
  candidate: ContactCandidate,
  verification: ContactVerification,
  now: string,
): ContactCandidate {
  if (verification === "unchecked") return candidate;
  return { ...candidate, verification, verified_at: now };
}

/** Resolve the configured provider, or null when none is selected. */
export function resolveProvider(name: string): ContactProviderAdapter | null {
  if (name === "hunter") return new HunterAdapter();
  return null;
}

// The Jobs page's filter language: `fit:>60, found:<1w, location:<20km|remote`.
import { describe, expect, it } from "vitest";
import { matchesQuery, parseRoleQuery, readSpan } from "../src/role-query";
import type { BoardJob } from "../src/types";

const NOW = Date.parse("2026-10-14T12:00:00Z");
const daysAgo = (n: number): string => new Date(NOW - n * 86_400_000).toISOString();

function job(over: Partial<BoardJob>): BoardJob {
  return {
    id: "x",
    job_title: "Graduate Data Analyst",
    company: "Acme Bank",
    url: "https://www.seek.com.au/job/1",
    date_found: daysAgo(3),
    fitness_score: 72,
    resume_path: "x.pdf",
    status: "New Match",
    scored_by: "api-key:gpt-4.1",
    resume_ready: true,
    resume_source: "tailored",
    cover_letter_ready: false,
    location: "St Leonards, Sydney NSW",
    distance_km: 13,
    ...over,
  };
}

const match = (text: string, j: BoardJob): boolean => matchesQuery(j, parseRoleQuery(text), NOW);

describe("role query", () => {
  it("reads Danny's example", () => {
    const q = parseRoleQuery("location:<20km|unspecified|remote, fit:>60, found:<7d");
    expect(q.problems).toEqual([]);
    expect(q.clauses).toHaveLength(3);
    expect(match("location:<20km|unspecified|remote, fit:>60, found:<7d", job({}))).toBe(true);
  });

  it("compares the fit score", () => {
    expect(match("fit:>60", job({ fitness_score: 61 }))).toBe(true);
    expect(match("fit:>60", job({ fitness_score: 60 }))).toBe(false);
    expect(match("fit:>=60", job({ fitness_score: 60 }))).toBe(true);
    expect(match("fit:60-80", job({ fitness_score: 80 }))).toBe(true);
    expect(match("fit:60-80", job({ fitness_score: 81 }))).toBe(false);
  });

  it("reads ages in days, weeks and months", () => {
    expect(readSpan("7d")).toBe(7);
    expect(readSpan("1w")).toBe(7);
    expect(readSpan("2 weeks")).toBe(14);
    expect(readSpan("1m")).toBe(30);
    expect(readSpan("5")).toBe(5);
    expect(readSpan("soon")).toBeNull();
    expect(match("found:<1w", job({ date_found: daysAgo(6) }))).toBe(true);
    expect(match("found:<1w", job({ date_found: daysAgo(8) }))).toBe(false);
    expect(match("found:>1m", job({ date_found: daysAgo(40) }))).toBe(true);
  });

  it("filters location by distance, region, remote and hybrid", () => {
    expect(match("location:<20km", job({ distance_km: 13 }))).toBe(true);
    expect(match("location:<20km", job({ distance_km: 42 }))).toBe(false);
    expect(match("location:<20km", job({ distance_km: undefined, location: "Sydney NSW" }))).toBe(false);
    expect(match("location:unspecified", job({ distance_km: undefined, location: "Sydney NSW" }))).toBe(true);
    expect(match("location:remote", job({ location: "Remote, Australia", distance_km: undefined }))).toBe(true);
    expect(match("location:hybrid", job({ location: "Sydney NSW (Hybrid)" }))).toBe(true);
    expect(match("location:parramatta", job({ location: "Parramatta, Sydney NSW" }))).toBe(true);
    expect(match("location:<20km|remote", job({ distance_km: 42, location: "Remote" }))).toBe(true);
  });

  it("negates a clause with !", () => {
    expect(match("title:!senior", job({ job_title: "Senior Analyst" }))).toBe(false);
    expect(match("title:!senior", job({}))).toBe(true);
  });

  it("matches status by its first letters and boards by key", () => {
    expect(match("status:new", job({}))).toBe(true);
    expect(match("status:applied", job({}))).toBe(false);
    expect(match("board:seek", job({}))).toBe(true);
    expect(match("board:jora", job({}))).toBe(false);
  });

  it("separates a model's score from an estimate", () => {
    expect(match("scored:ai", job({}))).toBe(true);
    expect(match("scored:estimate", job({ scored_by: "deterministic-lexical" }))).toBe(true);
    expect(match("scored:estimate", job({ scored_by: undefined }))).toBe(true);
  });

  it("filters by the closing date recorded", () => {
    const soon = new Date(NOW + 3 * 86_400_000).toISOString();
    expect(match("closes:<1w", job({ deadline: soon }))).toBe(true);
    expect(match("closes:<1w", job({}))).toBe(false);
  });

  it("treats plain words as the search it always was", () => {
    expect(match("acme", job({}))).toBe(true);
    expect(match("acme, fit:>90", job({}))).toBe(false);
    expect(match("st leonards", job({}))).toBe(true);
  });

  it("names a clause it cannot read, and ignores it rather than matching nothing", () => {
    const q = parseRoleQuery("fit:>sixty, colour:blue, found:<1w");
    expect(q.problems).toHaveLength(2);
    expect(q.problems[0]).toMatch(/fit/);
    expect(q.problems[1]).toMatch(/not a filter/);
    expect(matchesQuery(job({}), q, NOW)).toBe(true);
  });
});

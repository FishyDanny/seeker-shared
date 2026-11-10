// How the badge beside a score names the instrument that produced it.
//
// Since 23 October 2026 a step on Danny's Claude subscription may run at an
// effort, and the record names it: `claude-cli:claude-haiku-5-5@medium`. Two
// efforts are two instruments, so the badge says which, and a score with an
// effort on it is still Claude's judgement, never one the dashboard does not
// recognise.
//
//   npx vitest run

import { describe, expect, it } from "vitest";
import { describeScorer } from "../src/components/ScoredByBadge";

describe("describeScorer", () => {
  it("reads a Claude CLI score with an effort as Claude's judgement", () => {
    const haiku = describeScorer("claude-cli:claude-haiku-5-5@medium");
    expect(haiku.label).toBe("Judged by Claude");
    expect(haiku.short).toBe("AI");
  });

  it("names the model and the effort apart", () => {
    const title = describeScorer("claude-cli:claude-haiku-5-5@medium").title;
    expect(title).toContain("claude-haiku-5-5");
    expect(title).toContain("medium effort");
    expect(title).not.toContain("@");
  });

  it("reads a suffix as an effort only when it is one of the five levels", () => {
    for (const level of ["low", "medium", "high", "xhigh", "max"]) {
      expect(describeScorer(`claude-cli:claude-opus-5-5@${level}`).title).toContain(`at ${level} effort`);
    }
    // A model id may carry an @ of its own (a dated release on another cloud):
    // that is part of the name, never an effort.
    const dated = describeScorer("claude-cli:claude-sonnet-4@20250514").title;
    expect(dated).toContain("claude-sonnet-4@20250514");
    expect(dated).not.toContain("effort");
  });

  it("names the model alone when no effort was set", () => {
    const title = describeScorer("claude-cli:claude-sonnet-5-5").title;
    expect(title).toContain("claude-sonnet-5-5");
    expect(title).not.toContain("effort");
  });

  it("keeps the other instruments as they were", () => {
    expect(describeScorer("skill").label).toBe("Judged by Claude");
    expect(describeScorer("api-key:gpt-5.5").label).toBe("Judged");
    expect(describeScorer("deterministic-lexical").label).toBe("Estimated");
    expect(describeScorer(undefined).label).toBe("Not recorded");
  });
});

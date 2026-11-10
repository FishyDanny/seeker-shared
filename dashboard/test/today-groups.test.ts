// Last night's outcomes are grouped into what went out, what was refused for a
// reason worth reading, and what was filtered before anything was touched.
//
// A role held back because the employer was applied to inside the cooldown is a
// filter, not a refusal: nothing was read or attempted, and an agency
// advertising ten roles would otherwise bury the refusals that need a person
// under nine rows that need nobody.
//
//   npx vitest run

import { describe, expect, it } from "vitest";
import { groupOf } from "../src/components/TodayView";
import type { AutopilotOutcome } from "../src/types";

function outcome(code: string): AutopilotOutcome {
  return { job_id: "1", company: "Acme", title: "Analyst", score: 70, board: "seek", outcome: code, reason: "" };
}

describe("groupOf", () => {
  it("files an application sent, or one a dry run would send, as sent", () => {
    expect(groupOf(outcome("submitted"))).toBe("sent");
    expect(groupOf(outcome("would_send"))).toBe("sent");
  });

  it("files a role held for the employer cooldown as filtered", () => {
    expect(groupOf(outcome("skipped_same_employer"))).toBe("filtered");
  });

  it("files a role left to the person, made for him to send himself, as filtered", () => {
    expect(groupOf(outcome("skipped_held_for_person"))).toBe("filtered");
  });

  it("files a role he pasted in himself, which the autopilot never sends, as filtered", () => {
    expect(groupOf(outcome("skipped_pasted"))).toBe("filtered");
  });

  it("files a role past the policy's limit on first-seen age as filtered", () => {
    expect(groupOf(outcome("skipped_old_ad"))).toBe("filtered");
  });

  it("files a role stopped for a sales title as filtered", () => {
    expect(groupOf(outcome("skipped_sales_title"))).toBe("filtered");
  });

  it("files a role he moved past New Match, his own decision, as filtered", () => {
    expect(groupOf(outcome("skipped_status"))).toBe("filtered");
  });

  it("files the other pre-read skips as filtered too", () => {
    for (const code of ["skipped_duplicate", "skipped_stale_ad", "skipped_blocklist", "skipped_score"]) {
      expect(groupOf(outcome(code)), code).toBe("filtered");
    }
  });

  it("leaves a refusal that needs reading as refused", () => {
    expect(groupOf(outcome("skipped_no_form"))).toBe("refused");
    expect(groupOf(outcome("refused_authorisation"))).toBe("refused");
  });
});

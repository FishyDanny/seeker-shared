// The hand-send queue's empty state says why it is empty, from the server's
// own counts, and says nothing when nothing was left out.
//
//   npx vitest run

import { describe, expect, it } from "vitest";
import { queueLeftOutSentence } from "../src/components/HandSendQueue";
import type { HandSendQueueView } from "../src/types";

function view(over: Partial<HandSendQueueView["left_out"]> = {}, handovers: Partial<HandSendQueueView["handovers_left_out"]> = {}): HandSendQueueView {
  return {
    generated_at: "2026-11-09T09:00:00.000Z",
    items: [],
    limit: 5,
    days: 7,
    families: ["software", "data", "insurance", "finance"],
    considered: 40,
    left_out: { not_in_field: 0, not_early_career: 0, older_than_window: 0, closing_passed: 0, skipped: 0, over_limit: 0, ...over },
    handovers_left_out: {
      status_moved: 0,
      same_role_moved: 0,
      already_in_ledger: 0,
      closed: 0,
      seek_quick_apply: 0,
      seek_unknown: 0,
      not_open_to_you: 0,
      being_made_for_you: 0,
      ...handovers,
    },
  };
}

describe("queueLeftOutSentence", () => {
  it("names each reason a role was left out, with its count", () => {
    const text = queueLeftOutSentence(view({ not_in_field: 20, older_than_window: 12, skipped: 1 }, { closed: 3 }));
    expect(text).toBe("Of 40 roles to send yourself: 20 outside your four fields, 12 first seen more than 7 days ago, 1 marked not sending, 3 closed.");
  });

  it("says nothing when nothing was left out", () => {
    expect(queueLeftOutSentence(view())).toBe("");
  });

  it("counts the roles waiting behind the five", () => {
    expect(queueLeftOutSentence(view({ over_limit: 2 }))).toContain("2 waiting behind these");
  });
});

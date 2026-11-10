// A role whose ad closed before the person acted on it leaves All and New for
// Closed by itself; one they gave a status stays where the status puts it.
import { describe, expect, it } from "vitest";
import { STATUS_VIEWS, jobsInView } from "../src/components/StatusTabs";
import type { BoardJob } from "../src/types";

const closed = { checked_at: "2026-10-10T00:00:00Z", reason: 'page says "no longer advertised"' };
const rows: Array<Pick<BoardJob, "status" | "ad_closed"> & { id: string }> = [
  { id: "open-new", status: "New Match" },
  { id: "closed-new", status: "New Match", ad_closed: closed },
  { id: "closed-applied", status: "Applied", ad_closed: closed },
  { id: "rejected", status: "Rejected" },
];
const view = (key: string) => STATUS_VIEWS.find((v) => v.key === key) ?? STATUS_VIEWS[0];
const ids = (key: string) => jobsInView(rows, view(key)).map((r) => r.id);

describe("status views", () => {
  it("files an untouched closed role under Closed", () => {
    expect(ids("all")).toEqual(["open-new", "closed-applied", "rejected"]);
    expect(ids("new")).toEqual(["open-new"]);
    expect(ids("closed")).toEqual(["closed-new", "rejected"]);
  });
  it("leaves a role the person acted on where its status puts it", () => {
    expect(ids("applied")).toEqual(["closed-applied"]);
  });
});

// The early-career controls on #/settings send only what changed, and say
// what is wrong before the server has to.
//
// minScoreOtherLevels, preferEarlyCareer and maxYearsGateBeyondRecord had no
// control on the page; the only way to change them was a hand edit of a file
// holding a consent record. They are edited beside the other limits now.
//
// Only changed fields are sent, and for one of them that is load-bearing: the
// server checks the other-levels bar against the score floor, so re-sending an
// unchanged bar of 65 with a floor just raised to 70 would refuse the whole
// save -- including the floor somebody was trying to raise.
//
//   npx vitest run

import { describe, expect, it } from "vitest";
import { earlyCareerChanges, moveFamily, ROLE_FAMILY_CHOICES, selectionChanges, setFamilyChosen } from "../src/policyDraft";
import type { PolicySettings } from "../src/types";

const saved: PolicySettings = {
  enabled: false,
  consent: null,
  applying: false,
  boards: ["seek"],
  dailyCap: 10,
  maxFormReadsPerRun: 15,
  minScore: 60,
  minScoreOtherLevels: 65,
  preferEarlyCareer: false,
  holdAdsWithInstructions: false,
  onlyFamilies: [],
  skipOtherDisciplines: false,
  skipSalesTitles: false,
  employerCooldownDays: 14,
  maxDaysSinceFirstSeen: 0,
  duplicateCooldownDays: 180,
  employerBlocklist: [],
  maxYearsGateBeyondRecord: 3,
  forcedChoice: "skip",
  betweenApplicationsSeconds: { min: 60, max: 180 },
};

describe("earlyCareerChanges", () => {
  it("sends nothing when nothing changed", () => {
    expect(earlyCareerChanges(saved, { ...saved })).toEqual({ patch: {}, problem: null });
  });

  it("sends each field that changed, and only those", () => {
    const { patch, problem } = earlyCareerChanges(saved, { ...saved, preferEarlyCareer: true, maxYearsGateBeyondRecord: 1 });
    expect(problem).toBeNull();
    expect(patch).toEqual({ preferEarlyCareer: true, maxYearsGateBeyondRecord: 1 });
  });

  it("does not re-send an unchanged other-levels bar when the floor moves", () => {
    const { patch, problem } = earlyCareerChanges(saved, { ...saved, minScore: 70 });
    expect(problem).toBeNull();
    expect(patch).not.toHaveProperty("minScoreOtherLevels");
  });

  it("sends a new bar above the floor", () => {
    expect(earlyCareerChanges(saved, { ...saved, minScoreOtherLevels: 80 })).toEqual({ patch: { minScoreOtherLevels: 80 }, problem: null });
  });

  it("sends null to remove the bar", () => {
    expect(earlyCareerChanges(saved, { ...saved, minScoreOtherLevels: null })).toEqual({ patch: { minScoreOtherLevels: null }, problem: null });
  });

  it("refuses a bar at or under the floor, naming the floor", () => {
    const { problem } = earlyCareerChanges(saved, { ...saved, minScoreOtherLevels: 60 });
    expect(problem).toMatch(/above the minimum score of 60/);
  });

  it("judges the bar against the floor being saved with it", () => {
    expect(earlyCareerChanges(saved, { ...saved, minScore: 50, minScoreOtherLevels: 55 }).problem).toBeNull();
    expect(earlyCareerChanges(saved, { ...saved, minScore: 75, minScoreOtherLevels: 70 }).problem).toMatch(/above the minimum score of 75/);
  });

  it("refuses a bar or a years gate that is not a whole number in range", () => {
    expect(earlyCareerChanges(saved, { ...saved, minScoreOtherLevels: 101 }).problem).not.toBeNull();
    expect(earlyCareerChanges(saved, { ...saved, minScoreOtherLevels: Number.NaN }).problem).not.toBeNull();
    expect(earlyCareerChanges(saved, { ...saved, maxYearsGateBeyondRecord: -1 }).problem).not.toBeNull();
    expect(earlyCareerChanges(saved, { ...saved, maxYearsGateBeyondRecord: 51 }).problem).not.toBeNull();
    expect(earlyCareerChanges(saved, { ...saved, maxYearsGateBeyondRecord: 2.5 }).problem).not.toBeNull();
  });

  it("reads a server that predates the fields as off and unset", () => {
    const old = { ...saved } as Partial<PolicySettings>;
    delete old.minScoreOtherLevels;
    delete old.preferEarlyCareer;
    expect(earlyCareerChanges(old as PolicySettings, old as PolicySettings)).toEqual({ patch: {}, problem: null });
  });
});

// The three fields that choose which roles are sent: the families (in reading
// order), the other-discipline skip and the employer cooldown. Same rule as the
// early-career fields above: only what changed goes to the server.
describe("selectionChanges", () => {
  it("sends nothing when nothing changed", () => {
    expect(selectionChanges(saved, { ...saved })).toEqual({ patch: {}, problem: null });
  });

  it("sends only the employer cooldown when only it changed", () => {
    expect(selectionChanges(saved, { ...saved, employerCooldownDays: 21 })).toEqual({
      patch: { employerCooldownDays: 21 },
      problem: null,
    });
  });

  it("sends the discipline skip when it is switched", () => {
    expect(selectionChanges(saved, { ...saved, skipOtherDisciplines: true })).toEqual({
      patch: { skipOtherDisciplines: true },
      problem: null,
    });
  });

  it("sends the sales skip when it is switched, and nothing when it is not", () => {
    expect(selectionChanges(saved, { ...saved, skipSalesTitles: true })).toEqual({ patch: { skipSalesTitles: true }, problem: null });
    const on = { ...saved, skipSalesTitles: true };
    expect(selectionChanges(on, { ...on, skipSalesTitles: false })).toEqual({ patch: { skipSalesTitles: false }, problem: null });
    expect(selectionChanges(on, on)).toEqual({ patch: {}, problem: null });
  });

  it("sends the families in the order chosen", () => {
    const { patch, problem } = selectionChanges(saved, { ...saved, onlyFamilies: ["insurance", "finance", "software"] });
    expect(problem).toBeNull();
    expect(patch).toEqual({ onlyFamilies: ["insurance", "finance", "software"] });
  });

  it("treats a different order of the same families as a change", () => {
    const base = { ...saved, onlyFamilies: ["finance", "insurance"] };
    expect(selectionChanges(base, { ...base, onlyFamilies: ["insurance", "finance"] }).patch).toEqual({
      onlyFamilies: ["insurance", "finance"],
    });
  });

  it("sends an empty list to clear the choice", () => {
    const base = { ...saved, onlyFamilies: ["finance"] };
    expect(selectionChanges(base, { ...base, onlyFamilies: [] })).toEqual({ patch: { onlyFamilies: [] }, problem: null });
  });

  it("refuses a cooldown that is not a whole number from 0 to 3650", () => {
    expect(selectionChanges(saved, { ...saved, maxDaysSinceFirstSeen: 14 })).toEqual({ patch: { maxDaysSinceFirstSeen: 14 }, problem: null });
    expect(selectionChanges(saved, { ...saved, maxDaysSinceFirstSeen: -1 }).problem).toMatch(/0 to 3650/);
    expect(selectionChanges(saved, { ...saved, maxDaysSinceFirstSeen: 3651 }).problem).not.toBeNull();
    expect(selectionChanges(saved, { ...saved, employerCooldownDays: -1 }).problem).toMatch(/0 to 3650/);
    expect(selectionChanges(saved, { ...saved, employerCooldownDays: 3651 }).problem).not.toBeNull();
    expect(selectionChanges(saved, { ...saved, employerCooldownDays: 2.5 }).problem).not.toBeNull();
    expect(selectionChanges(saved, { ...saved, employerCooldownDays: Number.NaN }).problem).not.toBeNull();
    expect(selectionChanges(saved, { ...saved, employerCooldownDays: 0 })).toEqual({ patch: { employerCooldownDays: 0 }, problem: null });
  });

  it("reads a server that predates the fields as unset", () => {
    const old = { ...saved } as Partial<PolicySettings>;
    delete old.onlyFamilies;
    delete old.skipOtherDisciplines;
    delete old.skipSalesTitles;
    delete old.employerCooldownDays;
    expect(selectionChanges(old as PolicySettings, old as PolicySettings)).toEqual({ patch: {}, problem: null });
  });
});

// The family list is an order as well as a choice: the first is read first. The
// panel builds it with these two moves, so they are held to never losing or
// duplicating an entry and never touching the places they were not asked to.
describe("the family list the panel builds", () => {
  it("adds a family at the end, in the order ticked", () => {
    expect(setFamilyChosen(["insurance"], "finance", true)).toEqual(["insurance", "finance"]);
    expect(setFamilyChosen([], "software", true)).toEqual(["software"]);
  });

  it("does not add a family twice", () => {
    expect(setFamilyChosen(["insurance", "finance"], "insurance", true)).toEqual(["insurance", "finance"]);
  });

  it("takes one out and keeps the order of the rest", () => {
    expect(setFamilyChosen(["insurance", "finance", "data"], "finance", false)).toEqual(["insurance", "data"]);
    expect(setFamilyChosen(["insurance"], "software", false)).toEqual(["insurance"]);
  });

  it("moves a family one place earlier or later", () => {
    expect(moveFamily(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(moveFamily(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
  });

  it("leaves the list as it was at either end, and for a family that is not in it", () => {
    expect(moveFamily(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(moveFamily(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
    expect(moveFamily(["a", "b", "c"], "z", 1)).toEqual(["a", "b", "c"]);
  });

  it("never changes the list it was given", () => {
    const chosen = ["a", "b"];
    setFamilyChosen(chosen, "c", true);
    moveFamily(chosen, "b", -1);
    expect(chosen).toEqual(["a", "b"]);
  });

  it("offers each family once, with a name a person can read", () => {
    const ids = ROLE_FAMILY_CHOICES.map((f) => f.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ROLE_FAMILY_CHOICES.every((f) => f.label.trim() !== "" && f.detail.trim() !== "")).toBe(true);
  });
});

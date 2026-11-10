// How the Scraped ads tab names where an ad came from, and which addresses it
// links to.
//
// A pasted ad (an ad he put in himself, from a link or pasted text) is named as
// his own rather than as an "Unknown board". One pasted without a link of its
// own is filed under `pasted:<hash>`, which opens nowhere, so it gets a label
// and no anchor.
//
//   npx vitest run

import { describe, expect, it } from "vitest";
import { isWebLink, sourceLabel } from "../src/components/ScrapedAds";

describe("sourceLabel", () => {
  it("names a pasted ad as the person's own", () => {
    expect(sourceLabel("pasted")).toBe("Pasted by you");
  });

  it("does not call a pasted ad an unknown board", () => {
    expect(sourceLabel("pasted")).not.toBe(sourceLabel(undefined));
    expect(sourceLabel("pasted")).not.toBe(sourceLabel("something-new"));
  });

  it("keeps the names of the boards it already knew", () => {
    expect(sourceLabel("seek")).toBe("SEEK");
    expect(sourceLabel("jora")).toBe("Jora");
    expect(sourceLabel("workforce")).toBe("Workforce Australia");
    expect(sourceLabel("workable")).toBe("Workable");
    expect(sourceLabel("employer")).toBe("Employer board");
    expect(sourceLabel("unsw-connect")).toBe("UNSW Connect");
    expect(sourceLabel("employment-hero")).toBe("Employment Hero");
  });

  it("still says unknown for a source nobody named", () => {
    expect(sourceLabel(undefined)).toBe("Unknown board");
    expect(sourceLabel("something-new")).toBe("Unknown board");
  });
});

describe("isWebLink", () => {
  it("accepts a page that opens", () => {
    expect(isWebLink("https://careers.example/jobs/1")).toBe(true);
    expect(isWebLink("http://careers.example/jobs/1")).toBe(true);
  });

  it("refuses the address of a paste with no link of its own", () => {
    expect(isWebLink("pasted:ab12cd34")).toBe(false);
  });

  it("refuses anything that is not a web page", () => {
    expect(isWebLink("")).toBe(false);
    expect(isWebLink("mailto:jobs@example.com")).toBe(false);
    expect(isWebLink("javascript:alert(1)")).toBe(false);
  });
});

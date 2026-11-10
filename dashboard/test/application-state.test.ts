// What the "Make my application" panel and the paste-an-ad form say, and when.
//
// Everything here is the page's own logic, kept out of the components so it can
// be tested without a browser: which step a run is at, the one sentence the
// panel opens with, what each refusal means to a person, and which button (if
// any) is offered. The server's shapes are in server/src/application-pack.ts.
//
//   npx vitest run test/application-state.test.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPLICATION_STEPS,
  blockerMessage,
  blockerTone,
  budgetLine,
  buttonFor,
  canHavePack,
  checkPastedAd,
  employerNoteLine,
  extraBlockerMessage,
  firstFieldWithProblem,
  messageTone,
  orderedPackFiles,
  pasteProblem,
  stateMessage,
  stepProgress,
  startProblem,
  webLink,
  webOrMailLink,
} from "../src/application-state";
import type { ApplicationState, PackView, RequestFailure } from "../src/types";

const base: ApplicationState = {
  eligible: true,
  blocker: null,
  running: false,
  step: null,
  finished_at: null,
  ok: null,
  reason: null,
  pack: null,
  pack_problem: null,
  budget: { spent_usd: 0.4234, ceiling_usd: 5, remaining_usd: 4.5766, prices_note: null },
  same_employer: [],
};

const pack: PackView = {
  id: "recordpoint-abc",
  company: "RecordPoint",
  role: "Graduate Software Engineer",
  made_at: "2026-10-22T01:00:00.000Z",
  made_by: "api-key:gpt-5.5",
  research_digest: "d1",
  apply_url: "https://example.com/apply",
  files: [],
};

function failure(status: number, code: string, detail = "", id: string | null = null): RequestFailure {
  return { status, code, detail, id };
}

describe("the steps of a run", () => {
  it("lists the seven the script prints, in order", () => {
    expect([...APPLICATION_STEPS]).toEqual(["score", "research", "resume", "letter", "answers", "render", "pack"]);
  });

  it("places a step by its position and names it in words", () => {
    expect(stepProgress("letter")).toEqual({ index: 3, total: 7, label: "Writing the letter" });
    expect(stepProgress("score").index).toBe(0);
    expect(stepProgress("pack").index).toBe(6);
  });

  it("places no step before the first line has printed, and invents none for a name it does not know", () => {
    expect(stepProgress(null).index).toBe(0);
    expect(stepProgress(null).total).toBe(7);
    expect(stepProgress("something-new")).toEqual(stepProgress(null));
  });

  it("names only the step the server reports, in the one sentence, and no other", () => {
    for (const step of APPLICATION_STEPS) {
      const others = APPLICATION_STEPS.filter((other) => other !== step).map((other) => stepProgress(other).label);
      const message = stateMessage({ ...base, running: true, step });
      for (const label of others) expect(message, `${step} says ${label}`).not.toContain(label);
    }
    expect(stateMessage({ ...base, running: true, step: "something-new" })).toBe("Working on it…");
  });

  it("claims no earlier step done and no place in a list: make-application skips score for a role already scored and letter for an edited one", () => {
    const panel = readFileSync(join(__dirname, "..", "src", "components", "MakeApplicationPanel.tsx"), "utf8");
    const state = readFileSync(join(__dirname, "..", "src", "application-state.ts"), "utf8");
    expect(panel).not.toMatch(/stepLines|StepMark|progress\.total|\(done\)|STEP_WORD/);
    expect(state).not.toMatch(/export function stepLines|"done"/);
  });
});

describe("the sentence the panel opens with", () => {
  it("names the employer while it researches, and says so without one", () => {
    expect(stateMessage({ ...base, running: true, step: "research" }, "RecordPoint")).toBe("Researching RecordPoint…");
    expect(stateMessage({ ...base, running: true, step: "research" })).toBe("Researching the employer…");
  });

  it("says each step in words and starts with Starting before any step has printed", () => {
    expect(stateMessage({ ...base, running: true, step: "letter" })).toBe("Writing the letter…");
    expect(stateMessage({ ...base, running: true, step: null })).toMatch(/^Starting/);
  });

  it("says a finished application is ready and what to do with it", () => {
    expect(stateMessage({ ...base, ok: true, pack })).toBe("Ready. Check it, send it, then press I sent it.");
  });

  it("says why nothing can be made, in the server's own words, when it cannot", () => {
    const message = stateMessage({
      ...base,
      eligible: false,
      blocker: { code: "below_threshold", detail: "Seeker writes a tailored resume for roles scoring 60 or more; this one scored 45." },
    });
    expect(message).toMatch(/scored 45/);
  });

  it("never shows a raw error as the reason a run stopped", () => {
    const message = stateMessage({ ...base, ok: false, reason: "TypeError: x is undefined" });
    expect(message).not.toMatch(/TypeError|undefined/);
    expect(message).toMatch(/stopped/);
  });

  it("never shows a stack frame, a file location or a system error code either", () => {
    for (const reason of [
      "at runAiScoring (C:\\app\\pipeline\\src\\ai-score.ts:2563:10)",
      "failed in ai-score.ts:2563",
      "ENOENT: no such file or directory",
      "ECONNRESET",
      "[object Object]",
      "{\"error\":\"x\"}",
      "RangeError: Invalid array length",
      "Error: the model did not answer",
    ]) {
      const message = stateMessage({ ...base, ok: false, reason });
      expect(message, reason).not.toMatch(/ai-score|ENOENT|ECONNRESET|object Object|error":|RangeError|Error:|did not answer|Invalid array/);
    }
  });

  it("passes the script's own plain reason through", () => {
    const message = stateMessage({ ...base, ok: false, reason: "the day's limit has no room for the score step" });
    expect(message).toMatch(/the day's limit has no room for the score step/);
  });

  it("says a failed run left the earlier application in place", () => {
    expect(stateMessage({ ...base, ok: false, reason: null, pack })).toMatch(/earlier/);
  });

  it("puts a run that is going ahead of a refusal or a pack", () => {
    const message = stateMessage({ ...base, running: true, step: "resume", pack, blocker: { code: "budget_spent", detail: "x" } }, "Acme");
    expect(message).toBe("Writing the resume…");
  });

  it("says a role already sent is sent, even with the pack still on file", () => {
    const message = stateMessage({
      ...base,
      eligible: false,
      pack,
      blocker: { code: "already_sent", detail: "The submission ledger already records an application for this role, recorded on 2026-10-20, so Seeker will not make another." },
    });
    expect(message).toMatch(/already records/);
    expect(message).not.toMatch(/^Ready/);
  });

  it("says a pack that cannot be read can be made again", () => {
    const message = stateMessage({ ...base, pack_problem: "The application made for this role could not be read. Make it again to replace it." });
    expect(message).toMatch(/could not be read/);
  });

  it("says what making it will do when there is nothing to report yet", () => {
    expect(stateMessage(base)).toMatch(/research/i);
  });
});

describe("what each refusal means to a person", () => {
  const codes = [
    "no_provider_key",
    "restricted",
    "below_threshold",
    "no_evidence",
    "below_letter_threshold",
    "budget_spent",
    "budget_unreadable",
    "scoring_left_to_session",
    "already_sent",
    "ledger_unreadable",
  ];

  // What the page adds to the server's sentence for each code. Echoing the detail back does not satisfy any
  // of these: a code that is not in this table, or whose wording moves, fails here.
  const DETAIL = "The server's sentence.";
  const EXPECTED: Record<string, string> = {
    no_provider_key: `${DETAIL} An AI provider key can be added on the AI page.`,
    restricted: `${DETAIL} Look for a role that is open to you.`,
    below_threshold: `${DETAIL} You can still attach one of your own resume variants in Documents below.`,
    no_evidence: `${DETAIL} It needs a fresh score that cites your record before an application can be made.`,
    below_letter_threshold: `${DETAIL} No letter is written below that score, so there is nothing to make here. You can still attach one of your own resume variants in Documents below.`,
    budget_unreadable: `${DETAIL} Tell whoever looks after this install; the server log names the problem.`,
    ledger_unreadable: `${DETAIL} Tell whoever looks after this install.`,
  };
  // The server's own sentence is the whole answer for these: it already says what is wrong and what happens next.
  const SERVER_SENTENCE_ONLY = ["budget_spent", "already_sent"];

  it("gives every code its own wording, which is not the server's sentence handed back", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(codes.filter((c) => !SERVER_SENTENCE_ONLY.includes(c) && c !== "scoring_left_to_session").sort());
    for (const [code, expected] of Object.entries(EXPECTED)) {
      const text = blockerMessage({ code, detail: DETAIL });
      expect(text, code).toBe(expected);
      expect(text, code).not.toBe(DETAIL);
      expect(text, code).not.toContain(code);
    }
  });

  it("gives the codes whose server sentence is complete exactly that sentence, and nothing about the code", () => {
    for (const code of SERVER_SENTENCE_ONLY) expect(blockerMessage({ code, detail: DETAIL }), code).toBe(DETAIL);
  });

  it("keeps the page's wording whatever the server's sentence says, and never two codes' wording the same", () => {
    const tails = new Set<string>();
    for (const [code, expected] of Object.entries(EXPECTED)) {
      const tail = expected.slice(DETAIL.length + 1);
      expect(blockerMessage({ code, detail: "A different sentence." }), code).toBe(`A different sentence. ${tail}`);
      tails.add(tail);
    }
    expect(tails.size).toBe(Object.keys(EXPECTED).length);
  });

  it("keeps what is specific to the role: the score, the ad's own sentence", () => {
    expect(blockerMessage({ code: "below_threshold", detail: "this one scored 45." })).toMatch(/scored 45/);
    expect(blockerMessage({ code: "restricted", detail: "The ad reserves this role (\"Indigenous applicants only\")." })).toMatch(/Indigenous applicants only/);
  });

  it("says what to do next, not only what is wrong", () => {
    expect(blockerMessage({ code: "no_provider_key", detail: "needs a key." })).toMatch(/AI page/);
    expect(blockerMessage({ code: "no_evidence", detail: "cites nothing." })).toMatch(/score/i);
  });

  it("says a role waiting for scoring is waiting, and that nothing has gone wrong", () => {
    const text = blockerMessage({ code: "scoring_left_to_session", detail: "the server's words" });
    expect(text).toMatch(/has no score from a model yet/);
    expect(text).not.toMatch(/not been scored/);
    expect(text).toMatch(/Claude Code session/);
    expect(text).toMatch(/nothing has gone wrong/i);
    expect(text).not.toMatch(/fail|error|refus/i);
  });

  it("falls back to the server's sentence for a code it does not know, and to a plain line without one", () => {
    expect(blockerMessage({ code: "something_new", detail: "A new rule says no." })).toBe("A new rule says no.");
    expect(blockerMessage({ code: "something_new", detail: "" })).toMatch(/cannot make an application/);
  });

  it("draws a wait as neutral and a limit or a rule as a warning", () => {
    expect(blockerTone("scoring_left_to_session")).toBe("neutral");
    expect(blockerTone("already_sent")).toBe("neutral");
    expect(blockerTone("budget_spent")).toBe("warning");
    expect(blockerTone("restricted")).toBe("warning");
    expect(blockerTone("something_new")).toBe("warning");
  });
});

describe("the one button", () => {
  it("is Make my application when nothing is made and nothing stops it", () => {
    expect(buttonFor(base)).toEqual({ label: "Make my application", disabled: false });
  });

  it("is Make it again when an application is made, or one is on file that cannot be read", () => {
    expect(buttonFor({ ...base, pack })?.label).toBe("Make it again");
    expect(buttonFor({ ...base, pack_problem: "could not be read" })?.label).toBe("Make it again");
  });

  it("is drawn disabled, with the reason beside it, when a limit or a rule stops it", () => {
    const blocked = { ...base, eligible: false, blocker: { code: "budget_spent", detail: "x" } };
    expect(buttonFor(blocked)).toEqual({ label: "Make my application", disabled: true });
    expect(buttonFor({ ...blocked, pack })).toEqual({ label: "Make it again", disabled: true });
  });

  it("is not drawn while a run is going", () => {
    expect(buttonFor({ ...base, running: true, step: "resume" })).toBeNull();
  });

  it("is not drawn for a role already sent or when the ledger cannot be read: neither is a pack to replace", () => {
    expect(buttonFor({ ...base, eligible: false, pack, blocker: { code: "already_sent", detail: "x" } })).toBeNull();
    expect(buttonFor({ ...base, eligible: false, blocker: { code: "ledger_unreadable", detail: "x" } })).toBeNull();
  });
});

describe("whether the old letter button should step aside", () => {
  it("steps aside where a pack can be made, is being made, or is on file", () => {
    expect(canHavePack(base)).toBe(true);
    expect(canHavePack({ ...base, eligible: false, running: true })).toBe(true);
    expect(canHavePack({ ...base, eligible: false, pack })).toBe(true);
    expect(canHavePack({ ...base, eligible: false, pack_problem: "x" })).toBe(true);
  });

  it("steps aside while the only thing in the way is a wait: the day's limit, a score to come, a ledger to read", () => {
    for (const code of ["budget_spent", "budget_unreadable", "scoring_left_to_session", "ledger_unreadable"]) {
      expect(canHavePack({ ...base, eligible: false, blocker: { code, detail: "x" } }), code).toBe(true);
    }
  });

  it("stays where no pack can come: no key, a reserved role, a score too low, a role already sent", () => {
    for (const code of ["no_provider_key", "restricted", "below_threshold", "below_letter_threshold", "no_evidence", "already_sent"]) {
      expect(canHavePack({ ...base, eligible: false, blocker: { code, detail: "x" } }), code).toBe(false);
    }
  });
});

describe("the figures and the notes", () => {
  it("says what has been spent today against the day's limit", () => {
    expect(budgetLine(base.budget)).toBe("Today: $0.42 of $5.00 spent on research and writing on this server, by everyone on it, $4.58 left.");
  });

  it("says a figure that could not be read could not be read, and never a zero", () => {
    expect(budgetLine(null)).toMatch(/could not be read/);
    expect(budgetLine(null)).not.toMatch(/\$0/);
  });

  it("says a tiny spend is a tiny spend rather than free", () => {
    expect(budgetLine({ spent_usd: 0.004, ceiling_usd: 5, remaining_usd: 4.996, prices_note: null })).toMatch(/under \$0\.01 of \$5\.00/);
    expect(budgetLine({ spent_usd: 0, ceiling_usd: 5, remaining_usd: 5, prices_note: null })).toMatch(/\$0\.00 of \$5\.00/);
  });

  it("writes an earlier application at the same employer with its day", () => {
    expect(employerNoteLine({ what: "Sent: Analyst through seek.", when: "2026-10-15" })).toBe("Sent: Analyst through seek. (15 October 2026)");
    expect(employerNoteLine({ what: "Your submission ledger could not be read.", when: "" })).toBe("Your submission ledger could not be read.");
  });
});

describe("links", () => {
  it("draws a link only for a web address or a mail address", () => {
    expect(webOrMailLink("https://example.com/apply")).toBe("https://example.com/apply");
    expect(webOrMailLink("http://example.com")).toBe("http://example.com");
    expect(webOrMailLink("mailto:jobs@example.com")).toBe("mailto:jobs@example.com");
  });

  it("draws none for an empty address, a pasted ad's stand-in address, or anything that is not one", () => {
    for (const value of ["", "   ", "pasted:1a2b3c4d", "javascript:alert(1)", "ftp://x/y", "https://a b", null, undefined]) {
      expect(webOrMailLink(value), String(value)).toBeNull();
    }
  });
});

describe("a web address for the ad itself", () => {
  it("is a web address and nothing else: a mail address is not an ad's page", () => {
    expect(webLink("https://example.com/jobs/1")).toBe("https://example.com/jobs/1");
    expect(webLink("mailto:jobs@example.com")).toBeNull();
    expect(webLink("pasted:1a2b3c4d")).toBeNull();
    expect(webLink("")).toBeNull();
  });
});

describe("a refusal the opening sentence does not already give", () => {
  const stopped = { code: "budget_spent", detail: "Today's limit for research and writing ($5.00) has been used ($5.01 spent). It starts again tomorrow." };

  it("is given beside the button when an application is on file and something now stops making it again", () => {
    const text = extraBlockerMessage({ ...base, eligible: false, pack, blocker: stopped });
    expect(text).toMatch(/starts again tomorrow/);
  });

  it("is given after a failed run too, since the run's own reason is not about the limit", () => {
    expect(extraBlockerMessage({ ...base, eligible: false, ok: false, reason: null, blocker: stopped })).toMatch(/starts again tomorrow/);
  });

  it("is given beside a pack that cannot be read", () => {
    expect(extraBlockerMessage({ ...base, eligible: false, pack_problem: "x", blocker: stopped })).toMatch(/starts again tomorrow/);
  });

  it("is not repeated when the opening sentence already is the refusal", () => {
    expect(extraBlockerMessage({ ...base, eligible: false, blocker: stopped })).toBeNull();
    expect(extraBlockerMessage({ ...base, eligible: false, pack, blocker: { code: "already_sent", detail: "Recorded." } })).toBeNull();
  });

  it("is none while a run is going, or when nothing stops it", () => {
    expect(extraBlockerMessage({ ...base, running: true, step: "letter", eligible: false, blocker: stopped })).toBeNull();
    expect(extraBlockerMessage({ ...base, pack })).toBeNull();
  });
});

describe("how the opening sentence is drawn", () => {
  it("is plain text when there is nothing to report, and while a run is going", () => {
    expect(messageTone(base)).toBeNull();
    expect(messageTone({ ...base, running: true, step: "letter" })).toBeNull();
  });

  it("is a danger only for a run that stopped, and says so even with an older application on file", () => {
    expect(messageTone({ ...base, ok: false, reason: null })).toBe("danger");
    expect(messageTone({ ...base, ok: false, pack })).toBe("danger");
  });

  it("is calm for a finished application, a wait and a role already sent; a warning for a rule or a pack that cannot be read", () => {
    expect(messageTone({ ...base, pack })).toBe("neutral");
    expect(messageTone({ ...base, eligible: false, blocker: { code: "scoring_left_to_session", detail: "x" } })).toBe("neutral");
    expect(messageTone({ ...base, eligible: false, pack, blocker: { code: "already_sent", detail: "x" } })).toBe("neutral");
    expect(messageTone({ ...base, eligible: false, blocker: { code: "restricted", detail: "x" } })).toBe("warning");
    expect(messageTone({ ...base, pack_problem: "x" })).toBe("warning");
  });
});

describe("a pack's files", () => {
  it("puts the documents first, then the rest, each in words", () => {
    const files = orderedPackFiles([
      { name: "JD.txt", kind: "jd", bytes: 2000 },
      { name: "Research notes.md", kind: "notes", bytes: 4000 },
      { name: "Sam.txt", kind: "resume-txt", bytes: 3000 },
      { name: "Sam-Cover-Letter.pdf", kind: "letter-pdf", bytes: 51200 },
      { name: "Sam.pdf", kind: "resume-pdf", bytes: 61000 },
      { name: "Application answers.md", kind: "answers", bytes: 900 },
      { name: "Sam-Cover-Letter.json", kind: "letter-json", bytes: 1200 },
    ]);
    expect(files.map((f) => f.label)).toEqual([
      "Resume (PDF)",
      "Cover letter (PDF)",
      "Form answers",
      "Research notes",
      "The ad",
      "Resume (text)",
      "Cover letter (data file)",
    ]);
    expect(files[0]?.name).toBe("Sam.pdf");
    expect(files[1]?.size).toBe("50 KB");
  });

  it("keeps a file of a kind it does not know, last, under its own name", () => {
    const files = orderedPackFiles([{ name: "Extra.bin", kind: "mystery" as never, bytes: 10 }]);
    expect(files).toHaveLength(1);
    expect(files[0]?.label).toBe("Extra.bin");
  });
});

describe("a refused request to make an application", () => {
  it("says a run already going is going", () => {
    expect(startProblem(failure(409, "already_running"))).toMatch(/already being made/);
  });

  it("says an application already made needs Make it again", () => {
    expect(startProblem(failure(409, "pack_exists"))).toMatch(/Make it again/);
  });

  it("says something else is using the AI, whether this server knows it or another process holds the lock", () => {
    expect(startProblem(failure(409, "model_busy", "Something that uses the AI is already running for you (score)."))).toMatch(/already running/);
    expect(startProblem(failure(503, "model_busy"))).toMatch(/Try again in a few minutes/);
  });

  it("words a refusal on its merits like the panel's own", () => {
    expect(startProblem(failure(422, "below_threshold", "this one scored 45."))).toMatch(/scored 45/);
  });

  it("shows no code and no status for something it has no sentence for", () => {
    const text = startProblem(failure(500, "failed_to_start_application"));
    expect(text).not.toMatch(/failed_to_start|500/);
    expect(text).toMatch(/Try again/);
  });
});

describe("checking an ad before it is sent", () => {
  const longText = "Graduate Software Engineer. ".repeat(12);

  it("takes a link on its own", () => {
    const result = checkPastedAd("link", { url: "  https://careers.example.com/jobs/123  ", title: "", company: "", text: "" });
    expect(result).toEqual({ ok: true, ad: { url: "https://careers.example.com/jobs/123" } });
  });

  it("asks for the link, and for a web address with no spaces in it", () => {
    const none = checkPastedAd("link", { url: "  ", title: "", company: "", text: "" });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.errors.url).toMatch(/Paste the link/);
    for (const url of ["careers.example.com/jobs", "https://a b.example.com", "mailto:x@y.com", `https://example.com/${"a".repeat(2100)}`]) {
      const result = checkPastedAd("link", { url, title: "", company: "", text: "" });
      expect(result.ok, url).toBe(false);
      if (!result.ok) expect(result.errors.url, url).toMatch(/web address|too long/);
    }
  });

  it("sends only the link in link mode, whatever else was typed", () => {
    const result = checkPastedAd("link", { url: "https://a.example.com/x", title: "Old title", company: "Old co", text: longText });
    expect(result).toEqual({ ok: true, ad: { url: "https://a.example.com/x" } });
  });

  it("takes a title, a company and the text, and a link if there is one", () => {
    const result = checkPastedAd("text", { url: "https://a.example.com/x", title: " Analyst ", company: " Acme ", text: ` ${longText} ` });
    expect(result).toEqual({ ok: true, ad: { url: "https://a.example.com/x", title: "Analyst", company: "Acme", text: longText.trim() } });
    const noLink = checkPastedAd("text", { url: "", title: "Analyst", company: "Acme", text: longText });
    expect(noLink.ok && "url" in noLink.ad).toBe(false);
  });

  it("names each missing field beside it", () => {
    const result = checkPastedAd("text", { url: "", title: "", company: "", text: "" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.title).toMatch(/job title/);
      expect(result.errors.company).toMatch(/company/);
      expect(result.errors.text).toMatch(/Paste the ad/);
      expect(result.errors.url).toBeUndefined();
    }
  });

  it("says text that is too short is not a whole ad, and too long is not either", () => {
    const short = checkPastedAd("text", { url: "", title: "A", company: "B", text: "Graduate role, apply now." });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.errors.text).toMatch(/too short/);
    const huge = checkPastedAd("text", { url: "", title: "A", company: "B", text: "x".repeat(70 * 1024) });
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.errors.text).toMatch(/too long/);
  });

  it("holds a title and a company to 200 characters, and an optional link to a web address", () => {
    const result = checkPastedAd("text", { url: "not a link", title: "t".repeat(201), company: "c".repeat(201), text: longText });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.title).toMatch(/200/);
      expect(result.errors.company).toMatch(/200/);
      expect(result.errors.url).toMatch(/web address/);
    }
  });
});

describe("a pasted ad the server did not take, or took and then refused", () => {
  it("shows the ingest's own sentence beside the link in link mode, and beside the text in text mode", () => {
    const refused = failure(422, "ad_not_taken", "That page would not load. You can paste the ad text instead.");
    expect(pasteProblem(refused, "link")).toEqual({ field: "url", message: "That page would not load. You can paste the ad text instead.", id: null });
    expect(pasteProblem(refused, "text").field).toBe("text");
  });

  it("shows no raw output beside the field: a crash's text is replaced by a sentence for the mode (final review D, M7)", () => {
    for (const raw of [
      "Error: ENOENT: no such file or directory, open 'C:\\Users\\example\\AppData\\Local\\Temp\\seeker-paste-ab12\\ad.json'",
      "TypeError: Cannot read properties of undefined (reading 'body')",
      "at main (file:///app/pipeline/src/ingest-url.ts:402:9)",
      "{\"error\":\"x\"}",
    ]) {
      const link = pasteProblem(failure(422, "ad_not_taken", raw), "link");
      expect(link.message, raw).toBe("Seeker could not read that page. Paste the ad's text instead.");
      const text = pasteProblem(failure(422, "ad_not_taken", raw), "text");
      expect(text.message, raw).toBe("Seeker could not take that ad in.");
    }
  });

  it("says one ad at a time", () => {
    const problem = pasteProblem(failure(409, "paste_in_progress"), "link");
    expect(problem.field).toBeNull();
    expect(problem.message).toMatch(/already being read/);
  });

  it("keeps the role's id when the ad was taken before the refusal, so its page can still be opened", () => {
    const problem = pasteProblem(failure(422, "restricted", "The ad reserves this role (\"Indigenous only\").", "acme-1"), "text");
    expect(problem.id).toBe("acme-1");
    expect(problem.message).toMatch(/was taken in/);
    expect(problem.message).toMatch(/Indigenous only/);
  });

  it("says an application already made for the ad is already made", () => {
    const problem = pasteProblem(failure(409, "pack_exists", "An application has already been made for this role.", "acme-1"), "link");
    expect(problem.id).toBe("acme-1");
    expect(problem.message).toMatch(/already/);
  });

  it("says an application already going for the ad is going, and keeps the role to follow it", () => {
    const problem = pasteProblem(failure(409, "already_running", "This application is already being made.", "acme-1"), "text");
    expect(problem.id).toBe("acme-1");
    expect(problem.message).toMatch(/already being made/);
    expect(problem.message).not.toMatch(/could not be started/);
  });

  it("shows the server's sentence for a rate limit and a too-large body, beside the text", () => {
    expect(pasteProblem(failure(429, "too_many_ads", "That is a lot of ads at once. Try again in 6 minute(s)."), "link").message).toMatch(/Try again in 6/);
    const large = pasteProblem(failure(413, "too_large", "Send at most 64 KB: a job ad is shorter than that."), "text");
    expect(large.field).toBe("text");
    expect(large.message).toMatch(/64 KB/);
  });

  it("words a refusal before the ad is taken like the panel's own", () => {
    const problem = pasteProblem(failure(422, "budget_spent", "Today's limit for research and writing ($5.00) has been used ($5.01 spent). It starts again tomorrow."), "link");
    expect(problem.id).toBeNull();
    expect(problem.message).toMatch(/starts again tomorrow/);
    expect(problem.message).not.toMatch(/was taken in/);
  });
});

describe("which field a problem is put beside first", () => {
  it("is the link in link mode", () => {
    expect(firstFieldWithProblem("link", { url: "x" })).toBe("url");
    expect(firstFieldWithProblem("link", {})).toBeNull();
  });

  it("follows the form's own order in text mode: the optional link is the last field, not the first", () => {
    expect(firstFieldWithProblem("text", { url: "x", title: "x" })).toBe("title");
    expect(firstFieldWithProblem("text", { url: "x", text: "x", company: "x" })).toBe("company");
    expect(firstFieldWithProblem("text", { url: "x", text: "x" })).toBe("text");
    expect(firstFieldWithProblem("text", { url: "x" })).toBe("url");
  });

  it("ignores a field that has nothing to say, and a field the mode does not draw", () => {
    expect(firstFieldWithProblem("text", { title: undefined, company: "x" })).toBe("company");
    expect(firstFieldWithProblem("link", { title: "x", text: "x" })).toBeNull();
  });
});

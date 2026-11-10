// The calls behind "Make my application" keep what a refusal says.
//
// `parseJson` throws the server's sentence and drops the rest. For these calls
// the status and code say which refusal it was, and a refusal that comes after a
// pasted ad was taken in carries the new role's id: lose it and a restricted ad
// disappears with only a sentence about it, and no way to open the role.
//
//   npx vitest run test/application-api.test.ts

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationRequestError,
  applicationFileUrl,
  fetchApplicationState,
  makeApplication,
  makeApplicationFromAd,
  setUnauthorisedHandler,
} from "../src/api";

function respond(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorisedHandler(() => undefined);
});

const state = {
  eligible: true,
  blocker: null,
  running: true,
  step: "research",
  finished_at: null,
  ok: null,
  reason: null,
  pack: null,
  pack_problem: null,
  budget: null,
  same_employer: [],
};

async function failure(call: () => Promise<unknown>): Promise<ApplicationRequestError> {
  try {
    await call();
  } catch (err) {
    if (err instanceof ApplicationRequestError) return err;
    throw err;
  }
  throw new Error("the call did not fail");
}

describe("where a file is downloaded from", () => {
  it("encodes the role, the name and the profile, so a space or a slash cannot change the address", () => {
    expect(applicationFileUrl("danny", "acme-1", "Research notes.md")).toBe("/api/jobs/acme-1/application/files/Research%20notes.md?profile=danny");
    expect(applicationFileUrl("danny", "a/b", "../x")).toBe("/api/jobs/a%2Fb/application/files/..%2Fx?profile=danny");
  });
});

describe("making an application", () => {
  it("sends nothing but an empty object, or again:true to replace one", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: String(init.body) });
        return respond(202, state);
      }),
    );
    await makeApplication("danny", "acme-1");
    await makeApplication("danny", "acme-1", true);
    expect(calls.map((c) => c.body)).toEqual(["{}", '{"again":true}']);
    expect(calls[0]?.url).toBe("/api/jobs/acme-1/application?profile=danny");
  });

  it("keeps the status, the code and the sentence of a refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(422, { error: "below_threshold", detail: "this one scored 45." })));
    const err = await failure(() => makeApplication("danny", "acme-1"));
    expect(err.status).toBe(422);
    expect(err.code).toBe("below_threshold");
    expect(err.detail).toBe("this one scored 45.");
    expect(err.id).toBeNull();
    expect(err.message).toBe("this one scored 45.");
  });

  it("reads a role that is not there as a 404 the page can recognise", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(404, { error: "job_not_found", id: "nope" })));
    const err = await failure(() => fetchApplicationState("danny", "nope"));
    expect(err.status).toBe(404);
    expect(err.code).toBe("job_not_found");
  });

  it("still answers sign-in on a lost session", async () => {
    const handler = vi.fn();
    setUnauthorisedHandler(handler);
    vi.stubGlobal("fetch", vi.fn(async () => respond(401, { error: "unauthorised" })));
    const err = await failure(() => fetchApplicationState("danny", "acme-1"));
    expect(err.status).toBe(401);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("throws, and never hands back null as a state, for an answer that is OK but is not JSON", async () => {
    for (const body of ["<html>proxy page</html>", ""]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
      const err = await failure(() => fetchApplicationState("danny", "acme-1"));
      expect(err.status).toBe(200);
      expect(err.code).toBe("unreadable_response");
      const again = await failure(() => makeApplication("danny", "acme-1"));
      expect(again.code).toBe("unreadable_response");
      const pasted = await failure(() => makeApplicationFromAd("danny", { url: "https://example.com/x" }));
      expect(pasted.code).toBe("unreadable_response");
    }
    vi.stubGlobal("fetch", vi.fn(async () => respond(200, null)));
    expect((await failure(() => fetchApplicationState("danny", "acme-1"))).code).toBe("unreadable_response");
  });

  it("makes a code of its own when the server's body is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 })));
    const err = await failure(() => fetchApplicationState("danny", "acme-1"));
    expect(err.status).toBe(502);
    expect(err.code).toBe("request_failed_502");
    expect(err.detail).toBe("");
  });
});

describe("a pasted ad", () => {
  it("reads a run started (202) and an ad waiting for a score (200) as the two successes they are", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(202, { id: "acme-1", started: true, state })));
    const started = await makeApplicationFromAd("danny", { url: "https://example.com/jobs/1" });
    expect(started).toEqual({ id: "acme-1", started: true, waiting: null, detail: null, state });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => respond(200, { id: "acme-2", started: false, waiting: "scoring_left_to_session", detail: "waits", state })),
    );
    const waiting = await makeApplicationFromAd("danny", { title: "A", company: "B", text: "x" });
    expect(waiting.started).toBe(false);
    expect(waiting.waiting).toBe("scoring_left_to_session");
    expect(waiting.id).toBe("acme-2");
  });

  it("sends what it was given to the route for ads", async () => {
    let seen = { url: "", body: "" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        seen = { url, body: String(init.body) };
        return respond(202, { id: "acme-1", started: true, state });
      }),
    );
    await makeApplicationFromAd("danny", { url: "https://example.com/jobs/1" });
    expect(seen.url).toBe("/api/applications/from-ad?profile=danny");
    expect(JSON.parse(seen.body)).toEqual({ url: "https://example.com/jobs/1" });
  });

  it("keeps the new role's id when a refusal comes after the ad was taken in", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(422, { error: "restricted", detail: "The ad reserves this role.", id: "acme-1" })));
    const err = await failure(() => makeApplicationFromAd("danny", { url: "https://example.com/jobs/1" }));
    expect(err.status).toBe(422);
    expect(err.code).toBe("restricted");
    expect(err.id).toBe("acme-1");
  });

  it("keeps a second paste's 409 and a rate limit's 429 as what they are", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(409, { error: "paste_in_progress", detail: "An ad is already being taken for you." })));
    expect((await failure(() => makeApplicationFromAd("danny", { url: "https://example.com/x" }))).code).toBe("paste_in_progress");
    vi.stubGlobal("fetch", vi.fn(async () => respond(429, { error: "too_many_ads", detail: "That is a lot of ads at once." }, { "retry-after": "360" })));
    expect((await failure(() => makeApplicationFromAd("danny", { url: "https://example.com/x" }))).status).toBe(429);
  });
});

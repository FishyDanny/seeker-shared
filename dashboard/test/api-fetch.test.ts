// A storage outage used to look like being signed out.
//
// `apiFetch` sent every 401 AND every 503 to the sign-in handler, because the
// only 503 it knew was `setup_required`. The server also answers 503 for
// `storage_unavailable` and `ledger_unavailable`, so a disk that could not be
// read drew the sign-in screen -- the one place the message "the server cannot
// read its data" would never be looked for. Only a lost session and a
// first-run install go to sign-in now; every other 503 stays where it can be
// shown as what it is.
//
//   npx vitest run

import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, setUnauthorisedHandler } from "../src/api";

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorisedHandler(() => undefined);
});

describe("apiFetch and the sign-in handler", () => {
  it("a 401 goes to sign-in", async () => {
    const handler = vi.fn();
    setUnauthorisedHandler(handler);
    vi.stubGlobal("fetch", vi.fn(async () => respond(401, { error: "unauthorised" })));
    await apiFetch("/api/jobs");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("a 503 setup_required goes to sign-in, because the first-run page lives there", async () => {
    const handler = vi.fn();
    setUnauthorisedHandler(handler);
    vi.stubGlobal("fetch", vi.fn(async () => respond(503, { error: "setup_required" })));
    await apiFetch("/api/jobs");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("a 503 storage_unavailable does NOT go to sign-in", async () => {
    const handler = vi.fn();
    setUnauthorisedHandler(handler);
    vi.stubGlobal("fetch", vi.fn(async () => respond(503, { error: "storage_unavailable", detail: "sync/ is not mounted" })));
    const res = await apiFetch("/api/jobs");
    expect(handler).not.toHaveBeenCalled();
    // And the body is still readable by the caller: peeking must not consume it.
    expect(((await res.json()) as { error: string }).error).toBe("storage_unavailable");
  });

  it("a 200 touches nothing", async () => {
    const handler = vi.fn();
    setUnauthorisedHandler(handler);
    vi.stubGlobal("fetch", vi.fn(async () => respond(200, { ok: true })));
    await apiFetch("/api/jobs");
    expect(handler).not.toHaveBeenCalled();
  });
});

// What the launchpad's PDF card says, on each kind of host.
//
// Re-review of fix wave A, N6 (22 October 2026): the card said on every host
// that letters are written from research before Seeker applies. That is true
// only where the server has an AI provider key: prepare and "Make my
// application" both need one. Elsewhere it promised work nothing would do.

import { describe, expect, it } from "vitest";
import { cliSignInNote, pdfCardBody } from "../src/launchpad-copy";

const ai = (over: Partial<Parameters<typeof pdfCardBody>[0]>): Parameters<typeof pdfCardBody>[0] => ({
  in_force: "api-key",
  model: "gpt-4.1",
  server_can_judge: true,
  prepares_documents: true,
  ...over,
});

describe("the PDF card", () => {
  it("on a host with a provider key, says letters come from research and Make my application", () => {
    const text = pdfCardBody(ai({}));
    expect(text).toMatch(/research on the employer/);
    expect(text).toMatch(/Make my application/);
  });

  it("on a profile Claude answers for through the CLI, research and writing included, says the same", () => {
    expect(pdfCardBody(ai({ in_force: "claude-cli", model: null, prepares_documents: true }))).toMatch(/research on the employer/);
  });

  it("on a host whose session judges but which holds a key, says the same: prepare still runs on the key", () => {
    expect(pdfCardBody(ai({ in_force: "claude-code", server_can_judge: false, prepares_documents: true }))).toMatch(/research on the employer/);
  });

  it("on a host with only the built-in model, promises no research and no application", () => {
    const text = pdfCardBody(ai({ in_force: "local-router", prepares_documents: false }));
    expect(text).not.toMatch(/research on the employer|Make my application/);
    expect(text).toMatch(/own page/);
  });

  it("on a host whose letters are written by a person's own Claude, says so", () => {
    const text = pdfCardBody(ai({ in_force: "claude-code", server_can_judge: false, prepares_documents: false }));
    expect(text).not.toMatch(/research on the employer|Make my application/);
    expect(text).toMatch(/your own Claude/);
  });

  it("on a host with no AI at all, says it writes no letters", () => {
    const text = pdfCardBody(ai({ in_force: "none", server_can_judge: false, prepares_documents: false, model: null }));
    expect(text).not.toMatch(/research on the employer|Make my application/);
    expect(text).toMatch(/writes no letters/);
  });

  it("an older server that does not say whether it prepares is unknown: no research promised, and no AI denied", () => {
    // Final review A re-review, N8 (22 October 2026): absent was read as "no
    // AI connected", which is false on a server holding a key that predates
    // the field.
    const text = pdfCardBody({ in_force: "api-key", model: "gpt-4.1", server_can_judge: true });
    expect(text).not.toMatch(/research on the employer|Make my application/);
    expect(text).not.toMatch(/no AI connected|writes no letters/);
    expect(text).toMatch(/cannot tell/);
  });

  it("an unknown field does not unsay what in_force already says", () => {
    expect(pdfCardBody({ in_force: "none", model: null, server_can_judge: false })).toMatch(/no AI connected/);
    expect(pdfCardBody({ in_force: "claude-code", model: null, server_can_judge: false })).toMatch(/your own Claude/);
    expect(pdfCardBody({ in_force: "local-router", model: "auto/best-fast", server_can_judge: true })).toMatch(/own page/);
  });
});

// Re-review Minor 2 (23 October 2026): Claude through the CLI set up for a
// profile on a server with no sign-in for it is not answering, and the
// launchpad says so and names what answers instead.
describe("the CLI with no sign-in", () => {
  it("is said, with what answers instead", () => {
    const text = cliSignInNote(ai({ in_force: "api-key", claude_cli_unsigned: true }));
    expect(text).toMatch(/no sign-in/);
    expect(text).toMatch(/CLAUDE_CODE_OAUTH_TOKEN/);
    expect(text).toMatch(/shared AI.*instead/);
  });

  it("names the built-in model, or nothing, where that is what answers", () => {
    expect(cliSignInNote(ai({ in_force: "local-router", claude_cli_unsigned: true }))).toMatch(/built-in model.*instead/);
    expect(cliSignInNote(ai({ in_force: "none", claude_cli_unsigned: true, server_can_judge: false }))).toMatch(/keyword estimates/);
  });

  it("is not said where the CLI is signed in, or not set up, or the server is older", () => {
    expect(cliSignInNote(ai({ in_force: "claude-cli", claude_cli_unsigned: false }))).toBeNull();
    expect(cliSignInNote(ai({ in_force: "api-key" }))).toBeNull();
  });
});

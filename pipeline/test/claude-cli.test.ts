// The claude-cli transport: how the official `claude` CLI is spawned, what is
// read back from it, and what is recorded.
//
// Danny's Claude subscription answers through the unmodified CLI on his own
// machine (docs/claude-cli-route.md). What is held here:
//
// - the CLI is spawned with no shell, every argument its own argv entry, and
//   the prompt on stdin and never on the command line;
// - a JSON call has no tools; a research call has WebSearch and nothing else,
//   never WebFetch (it would fetch from inside this host's network); both deny
//   the tools that reach the network or the disk by name, and both are bounded
//   in turns;
// - it runs in a directory outside the repository, so no CLAUDE.md of this
//   repository is read into a judgement, with only the variables on its
//   allowlist (none of this install's secrets, no key, endpoint, proxy or
//   cloud switch), and neither updating itself nor reporting home;
// - the answer comes back as `askJson` returns any other, named
//   `claude-cli:<model>` for the model that answered, else the alias; its
//   JSON object is read out of prose or a fence, and the CLI's own JSON is
//   read past a notice printed before it;
// - every call is recorded in ai-usage.jsonl as `claude-cli` at no cost, with
//   the CLI's own token counts, and the daily ceiling counts it as nothing;
// - the ceiling is not asked for a call that costs nothing;
// - Claude's usage-limit answer is its own problem, read from the CLI's own
//   signals and never from the model's words (an echo of an ad saying "usage
//   limit reached" is that role's unreadable answer); a CLI that is not signed
//   in or not installed is another; a refusal, a 5xx or an exit it does not
//   explain is that role's failure; three calls in a row it did not answer
//   stop the run; a timeout kills the child; and no failure repeats the token;
// - a hostile or huge answer is read in bounded time, without a throw, and
//   costs that role at most.
//
// Nothing here runs a real CLI or reaches the network: spawn is replaced
// (helpers/fake-claude.ts).

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, isAbsolute } from "node:path";
import { fakeClaude, cliResult, type FakeReply, type FakeCall } from "./helpers/fake-claude.js";

process.env.TZ = "Australia/Sydney";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const root = await mkdtemp(join(tmpdir(), "seeker-claude-cli-"));
process.env.SEEKER_ROOT = root;
// Values that are not credentials: the test checks where they go, and that
// none of them comes back in a failure.
const FAKE_TOKEN = "sk-ant-oat01-test-not-a-real-token";
process.env.CLAUDE_CODE_OAUTH_TOKEN = FAKE_TOKEN;
process.env.ANTHROPIC_API_KEY = "sk-ant-api03-test-not-real";
process.env.ANTHROPIC_BASE_URL = "http://router.test/anthropic";
process.env.ANTHROPIC_AUTH_TOKEN = "test-auth-not-real";
// What the child must never see: this install's own secrets, a proxy that
// could read the traffic, and the switches that send the subscription to
// another cloud or another model.
const PARENT_ONLY: Record<string, string> = {
  SEEKER_SERVICE_TOKEN: "test-service-not-real",
  SEEKER_BACKUP_PASSPHRASE: "test-passphrase-not-real",
  OPENAI_API_KEY: "test-openai-not-real",
  HTTPS_PROXY: "http://proxy.test:3128",
  HTTP_PROXY: "http://proxy.test:3128",
  CLAUDE_CODE_USE_BEDROCK: "1",
  CLAUDE_CODE_USE_VERTEX: "1",
  ANTHROPIC_MODEL: "claude-test",
};
for (const [name, value] of Object.entries(PARENT_ONLY)) process.env[name] = value;
process.env.LANG = "en_AU.UTF-8";
delete process.env.SEEKER_CLAUDE_BIN;

const { useClaudeCliSpawn, resetClaudeCliBreaker, claudeCliRole, CLAUDE_CLI_DIR, CHILD_ENV_NAMES } = await import("../src/ai/claude-cli.js");
const { askJson, describeFailure, extractJsonObject, instrumentName, withAttemptGate } = await import("../src/ai/client.js");
const { setUsageContext } = await import("../src/ai/usage.js");
const { lineCostUsd, spentOn } = await import("../src/spend.js");
const { BUILT_IN_PRICES } = await import("../src/ai/prices.js");
const { REPO_ROOT } = await import("../src/paths.js");
type ModelRoute = import("../src/model-route.js").ModelRoute;
type UsageLine = import("../src/ai/usage.js").UsageLine;
type Asked = import("../src/ai/client.js").AskResult<unknown>;

const SONNET: ModelRoute = { url: "", apiKey: "", model: "sonnet", kind: "claude-cli" };

let reply: (call: FakeCall) => FakeReply = () => ({ stdout: cliResult({ result: '{"ok": true}' }) });
const fake = fakeClaude((call) => reply(call));
useClaudeCliSpawn(fake.spawn);
setUsageContext({ profile: "danny", step: "score" });

async function usageLines(): Promise<UsageLine[]> {
  try {
    return (await readFile(join(root, "sync", "danny", "ai-usage.jsonl"), "utf8"))
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as UsageLine);
  } catch {
    return [];
  }
}

function under(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

try {
  console.log("");
  console.log("A JSON call");
  reply = () => ({ stdout: cliResult({ result: '```json\n{"fitness_score": 64}\n```' }) });
  const answered = await askJson<{ fitness_score: number }>(SONNET, { system: "You score advertisements.", user: "THE ADVERTISEMENT\nGraduate Engineer at Acme" });
  const call = fake.calls[fake.calls.length - 1];
  check("the CLI was asked once", fake.calls.length === 1, String(fake.calls.length));
  check("it answers as any route does, parsed", answered.ok && answered.value.fitness_score === 64, JSON.stringify(answered));
  check("and names its instrument claude-cli:<model>", answered.ok && answered.instrument === "claude-cli:sonnet", answered.ok ? answered.instrument : "");
  check("the command is claude", call?.command === "claude", call?.command);
  check("no shell", call !== undefined && call.options.shell !== true && call.options.shell !== "/bin/sh", String(call?.options.shell));
  check("print mode", call?.args[0] === "-p", call?.args.join(" | "));
  check("one JSON result", call?.flag("--output-format") === "json");
  check("the model alias, as its own entry", call?.flag("--model") === "sonnet");
  check("a bounded number of turns", Number(call?.flag("--max-turns")) >= 1 && Number(call?.flag("--max-turns")) <= 3, call?.flag("--max-turns"));
  check("the system prompt as its own entry", (call?.flag("--system-prompt") ?? "").startsWith("You score advertisements."), call?.flag("--system-prompt"));
  check("no tools at all", call?.has("--tools") === true && call.flag("--tools") === "", JSON.stringify(call?.flag("--tools")));
  check("and none allowed", call?.has("--allowedTools") === false && call.has("--permission-prompts") === false);
  const deniedJson = (call?.flag("--disallowedTools") ?? "").split(",");
  check(
    "and the tools that reach the network or the disk are denied by name as well",
    ["WebFetch", "Bash", "Read", "Edit", "Write"].every((t) => deniedJson.includes(t)),
    call?.flag("--disallowedTools"),
  );
  check("no argv entry names WebFetch except to deny it", (call?.args ?? []).every((a, i, all) => !a.includes("WebFetch") || all[i - 1] === "--disallowedTools"), call?.args.join(" | "));
  check("no settings, hooks or MCP servers from this host", call?.has("--restricted") === true && call.has("--strict-mcp-config"));
  check("no session kept on disk", call?.has("--no-session-persistence") === true);
  check("the prompt went in on stdin", call?.stdin.includes("Graduate Engineer at Acme") === true, call?.stdin.slice(0, 80));
  check("and is nowhere on the command line", !(call?.args.some((a) => a.includes("Graduate Engineer at Acme")) ?? true));
  const cwd = String(call?.options.cwd ?? "");
  check("it runs in a directory of its own", cwd !== "" && resolve(cwd) === resolve(CLAUDE_CLI_DIR), cwd);
  check("outside the repository, so no CLAUDE.md of it is read", cwd !== "" && !under(cwd, REPO_ROOT) && !under(cwd, root), cwd);
  const env = (call?.options.env ?? {}) as NodeJS.ProcessEnv;
  check("an API key in the environment is not handed to it, so the plan answers and no key is billed", env.ANTHROPIC_API_KEY === undefined);
  check("nor another endpoint to send it to", env.ANTHROPIC_BASE_URL === undefined && env.ANTHROPIC_AUTH_TOKEN === undefined);
  check("the subscription's token reaches it untouched", env.CLAUDE_CODE_OAUTH_TOKEN === FAKE_TOKEN);
  check("none of this install's own secrets, proxies or cloud switches", Object.keys(PARENT_ONLY).every((name) => env[name] === undefined), Object.keys(env).join(", "));
  const allowed = new Set(CHILD_ENV_NAMES.map((n) => n.toUpperCase()));
  const strays = Object.keys(env).filter((name) => !allowed.has(name.toUpperCase()));
  check("only the names on the allowlist, nothing else", strays.length === 0, strays.join(", "));
  check("no SEEKER_ or ANTHROPIC_ variable of any kind", !Object.keys(env).some((n) => /^(SEEKER_|ANTHROPIC_)/i.test(n)), Object.keys(env).join(", "));
  check("the basics it needs to run", Object.keys(env).some((n) => n.toUpperCase() === "PATH"), Object.keys(env).join(", "));
  check("the language, passed through", env.LANG === "en_AU.UTF-8");
  check("no self-update, and no traffic it does not need", env.DISABLE_AUTOUPDATER === "1" && env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === "1");

  console.log("");
  console.log("What is recorded");
  const lines = await usageLines();
  const line = lines[lines.length - 1];
  check("one line for the call", lines.length === 1, JSON.stringify(lines));
  check("filed as claude-cli, under the model asked for", line?.route === "claude-cli" && line.model === "sonnet", JSON.stringify(line));
  check("at no cost", line?.cost_usd === 0, JSON.stringify(line));
  check("with the CLI's own counts: every input token, cached or not", line?.prompt_tokens === 1210 && line.completion_tokens === 300, JSON.stringify(line));
  check("under the step in force", line?.step === "score");
  check("and no reservation: nothing was reserved against the ceiling", line?.reserved_usd === undefined && line.call === undefined);
  const asResearch: UsageLine = { ...(line as UsageLine), step: "research", prompt_tokens: 900_000, completion_tokens: 900_000, web_search_calls: 4 };
  check("the ceiling prices it at nothing, searches included", lineCostUsd(asResearch, BUILT_IN_PRICES) === 0);
  check("so a day of it spends nothing", spentOn([asResearch, { ...asResearch, step: "write" }], asResearch.at) === 0);

  console.log("");
  console.log("The ceiling is not asked for a free call");
  let asked = 0;
  reply = () => ({ stdout: cliResult({ result: '{"ok": true}' }) });
  const gated = await withAttemptGate(
    async () => {
      asked += 1;
      return { ok: false, problem: "over_budget", detail: "the test's ceiling is spent" };
    },
    () => askJson<{ ok: boolean }>(SONNET, { system: "s", user: "u" }),
  );
  check("a spent ceiling does not stop it", gated.ok, JSON.stringify(gated));
  check("because the gate is never asked", asked === 0, String(asked));

  console.log("");
  console.log("A research call");
  const { askClaudeCli } = await import("../src/ai/claude-cli.js");
  reply = () => ({
    stdout: cliResult({
      result: '{"facts": []}',
      usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 7, server_tool_use: { web_search_requests: 3, web_fetch_requests: 2 } },
      num_turns: 6,
    }),
  });
  setUsageContext({ profile: "danny", step: "research" });
  const searched = await askClaudeCli(SONNET, { system: "You find out what an employer is doing.", prompt: "Employer: Acme", tools: "research" });
  const rcall = fake.calls[fake.calls.length - 1];
  check("it answers", searched.ok, JSON.stringify(searched));
  // WebFetch would fetch from inside this host's network, where a prompt in a
  // page could point it at the router, the dashboard or the LAN. WebSearch runs
  // on Anthropic's side; every page is read by Seeker's own guarded fetch.
  check("WebSearch, and no other tool", rcall?.flag("--tools") === "WebSearch", rcall?.flag("--tools"));
  check("allowed without a prompt nobody can answer", rcall?.flag("--allowedTools") === "WebSearch" && rcall.flag("--permission-prompts") === "none", rcall?.args.join(" | "));
  const deniedResearch = (rcall?.flag("--disallowedTools") ?? "").split(",");
  check("WebFetch is denied by name", deniedResearch.includes("WebFetch") && ["Bash", "Read", "Edit", "Write"].every((t) => deniedResearch.includes(t)), rcall?.flag("--disallowedTools"));
  check("and never allowed anywhere", (rcall?.args ?? []).every((a, i, all) => !a.includes("WebFetch") || all[i - 1] === "--disallowedTools"), rcall?.args.join(" | "));
  check("more turns than a JSON call, and still bounded", Number(rcall?.flag("--max-turns")) > 3 && Number(rcall?.flag("--max-turns")) <= 30, rcall?.flag("--max-turns"));
  const rline = (await usageLines()).pop();
  check("its searches are recorded, at no cost", rline?.web_search_calls === 3 && rline.cost_usd === 0 && rline.step === "research", JSON.stringify(rline));

  console.log("");
  console.log("Claude's usage limit");
  const limits: Array<{ said: string; status?: number }> = [
    { said: "Claude AI usage limit reached|1761234567" },
    { said: "You've hit your session limit · resets 3pm (Australia/Sydney)" },
    { said: "5-hour limit reached ∙ resets 2am" },
    { said: "API Error: 429", status: 429 },
  ];
  for (const { said, status } of limits) {
    reply = () => ({ stdout: cliResult({ result: said, is_error: true, api_error_status: status ?? null }), code: 1 });
    const limited = await askJson(SONNET, { system: "s", user: "u" });
    check(`read as the limit: "${said}"`, !limited.ok && limited.problem === "usage_limit", JSON.stringify(limited));
  }
  reply = () => ({ stdout: cliResult({ result: "Claude AI usage limit reached|1761234567", is_error: true }), code: 1 });
  const limited = await askJson(SONNET, { system: "s", user: "u" });
  check("and said as the limit, in one line", !limited.ok && /usage limit/i.test(describeFailure(limited)) && !describeFailure(limited).includes("\n"), !limited.ok ? describeFailure(limited) : "");

  console.log("");
  console.log("The other ways it fails");
  reply = () => ({ stdout: cliResult({ result: "Failed to authenticate: OAuth session expired and could not be refreshed", is_error: true }), code: 1 });
  const signedOut = await askJson(SONNET, { system: "s", user: "u" });
  check("not signed in is the CLI failing, not the limit", !signedOut.ok && signedOut.problem === "cli_failed", JSON.stringify(signedOut));
  check("and says how to sign it in", !signedOut.ok && /CLAUDE_CODE_OAUTH_TOKEN/.test(signedOut.detail) && /setup-token/.test(signedOut.detail), !signedOut.ok ? signedOut.detail : "");

  // Failures that belong to one role: that role waits and the run goes on.
  // Only not signed in, not installed and the limit stop a run.
  resetClaudeCliBreaker();
  reply = () => ({ stdout: "not json at all", stderr: "something broke\nat line 2", code: 3 });
  const crashed = await askJson(SONNET, { system: "s", user: "u" });
  check("an exit it does not explain is that role's failure, naming the exit and what it said", !crashed.ok && crashed.problem === "provider_error" && /3/.test(crashed.detail) && /something broke/.test(crashed.detail), JSON.stringify(crashed));
  resetClaudeCliBreaker();
  reply = () => ({ stdout: cliResult({ result: "API Error: 400 invalid_request_error", is_error: true, api_error_status: 400 }), code: 1 });
  const refused = await askJson(SONNET, { system: "s", user: "u" });
  check("a 400 is that role's refusal: recorded against that role, and the run goes on", !refused.ok && refused.problem === "request_refused" && /400/.test(refused.detail), JSON.stringify(refused));
  resetClaudeCliBreaker();
  reply = () => ({ stdout: cliResult({ result: "Prompt is too long", is_error: true }), code: 1 });
  const tooLong = await askJson(SONNET, { system: "s", user: "u" });
  check("an oversized prompt is that role's refusal too", !tooLong.ok && tooLong.problem === "request_refused", JSON.stringify(tooLong));

  // A transient error on Anthropic's side is the provider not answering, as a
  // 5xx is on the key's route: that role waits and the run goes on. Stopping
  // the night as a fault for one overloaded answer is the wrong shape.
  for (const { said, status } of [
    { said: "API Error: 529 Overloaded", status: 529 },
    { said: "API Error: 500 Internal server error", status: 500 },
    { said: "Overloaded", status: null },
  ]) {
    resetClaudeCliBreaker();
    reply = () => ({ stdout: cliResult({ result: said, is_error: true, api_error_status: status }), code: 1 });
    const busy = await askJson(SONNET, { system: "s", user: "u" });
    check(`"${said}" is the provider not answering: the role waits, the run goes on`, !busy.ok && busy.problem === "provider_error", JSON.stringify(busy));
  }

  reply = () => ({ startError: "ENOENT" });
  const missing = await askJson(SONNET, { system: "s", user: "u" });
  check("a CLI that is not installed says so", !missing.ok && missing.problem === "cli_failed" && /not installed/i.test(missing.detail), JSON.stringify(missing));

  reply = () => ({ stdout: cliResult({ result: "Here is what I found, and it is not JSON." }) });
  const prose = await askJson(SONNET, { system: "s", user: "u" });
  check("an answer that is not JSON is unparseable, as on any route", !prose.ok && prose.problem === "unparseable", JSON.stringify(prose));

  reply = () => ({ stdout: cliResult({ result: "", subtype: "error_max_turns", is_error: true, num_turns: 2 }), code: 1 });
  const turns = await askJson(SONNET, { system: "s", user: "u" });
  check("running out of turns is a truncated answer", !turns.ok && turns.problem === "truncated", JSON.stringify(turns));

  resetClaudeCliBreaker();
  reply = () => ({ hang: true });
  const before = fake.calls.length;
  const slow = await askJson(SONNET, { system: "s", user: "u", timeoutMs: 50 });
  check("a CLI that does not answer in time is stopped", fake.calls[before]?.killed === true, String(fake.calls[before]?.killed));
  check("and the role waits, as for a provider that did not answer", !slow.ok && slow.problem === "request_failed", JSON.stringify(slow));

  reply = () => ({ stdout: cliResult({ result: `token ${FAKE_TOKEN} rejected`, is_error: true }), stderr: `using ${FAKE_TOKEN}`, code: 1 });
  const leaky = await askJson(SONNET, { system: "s", user: "u" });
  check("no failure repeats the token", !leaky.ok && !leaky.detail.includes(FAKE_TOKEN) && !describeFailure(leaky).includes(FAKE_TOKEN), !leaky.ok ? leaky.detail : "");

  console.log("");
  console.log("The limit, however it is shaped");
  resetClaudeCliBreaker();
  // Exit 0, not an error, and the model wrote nothing: the CLI's own notice in
  // the place an answer goes, as earlier CLIs printed the limit.
  const NO_MODEL_USAGE = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
  reply = () => ({ stdout: cliResult({ result: "Claude AI usage limit reached|1761234567", usage: NO_MODEL_USAGE }), code: 0 });
  const quietLimit = await askJson(SONNET, { system: "s", user: "u" });
  check("printed as a success, exit 0, with nothing written by the model: still the limit", !quietLimit.ok && quietLimit.problem === "usage_limit", JSON.stringify(quietLimit));
  reply = () => ({ stdout: cliResult({ result: "Claude AI usage limit reached|1761234567", subtype: "error_during_execution" }), code: 0 });
  const errorSubtype = await askJson(SONNET, { system: "s", user: "u" });
  check("printed with an error subtype, exit 0: the limit", !errorSubtype.ok && errorSubtype.problem === "usage_limit", JSON.stringify(errorSubtype));

  // Security finding A (23 October 2026): the model's own words are never the
  // limit. An advertisement or an employer's page can say "usage limit
  // reached", and a model that repeats it must not stop the night.
  reply = () => ({ stdout: cliResult({ result: "Claude AI usage limit reached|1761234567" }), code: 0 });
  const echoed = await askJson(SONNET, { system: "s", user: "u" });
  check("the same words written by the model, exit 0: not the limit, that role's unreadable answer", !echoed.ok && echoed.problem === "unparseable", JSON.stringify(echoed));
  reply = () => ({ stdout: cliResult({ result: "The page says: usage limit reached on the free tier." }), code: 0 });
  const quoted = await askJson(SONNET, { system: "s", user: "u" });
  check("a page's words repeated by the model: not the limit either", !quoted.ok && quoted.problem === "unparseable", JSON.stringify(quoted));
  const { askClaudeCli: askOnce } = await import("../src/ai/claude-cli.js");
  reply = () => ({ stdout: cliResult({ result: "5-hour limit reached" }), code: 0 });
  const raw = await askOnce(SONNET, { system: "s", prompt: "u", tools: "research" });
  check("research the model answered in those words is an answer, for its caller to judge", raw.ok && raw.text === "5-hour limit reached", JSON.stringify(raw));
  reply = () => ({ stdout: "Claude AI usage limit reached|1761234567\n", code: 0 });
  const bareLimit = await askJson(SONNET, { system: "s", user: "u" });
  check("printed as plain text, not JSON, exit 0: the limit", !bareLimit.ok && bareLimit.problem === "usage_limit", JSON.stringify(bareLimit));
  reply = () => ({ stdout: "5-hour limit reached \u2219 resets 2am\n", code: 1 });
  const bareFailed = await askJson(SONNET, { system: "s", user: "u" });
  check("printed as plain text, exit 1: the limit", !bareFailed.ok && bareFailed.problem === "usage_limit", JSON.stringify(bareFailed));
  reply = () => ({ stdout: cliResult({ result: '{"gap_analysis": "The ad asks about the usage limit of the API, which nothing recorded shows.", "fitness_score": 41}' }) });
  const mentions = await askJson<{ fitness_score: number }>(SONNET, { system: "s", user: "u" });
  check("an answer that only mentions a usage limit is an answer", mentions.ok && mentions.value.fitness_score === 41, JSON.stringify(mentions));

  console.log("");
  console.log("A notice before the CLI's JSON");
  reply = () => ({ stdout: `A new version of Claude Code is available. Run claude update.\n${cliResult({ result: '{"ok": true}' })}\n` });
  const noticed = await askJson<{ ok: boolean }>(SONNET, { system: "s", user: "u" });
  check("the last JSON object on stdout is the one read", noticed.ok && noticed.value.ok === true, JSON.stringify(noticed));

  console.log("");
  console.log("Prose around the JSON");
  const fenced = 'Based on my searches, here is the JSON:\n\n```json\n{"facts": [{"url": "https://acme.example/a", "quote": "a } inside a string"}]}\n```\n\nLet me know if you need more.';
  reply = () => ({ stdout: cliResult({ result: fenced }) });
  const fromFence = await askJson<{ facts: Array<{ quote: string }> }>(SONNET, { system: "s", user: "u" });
  check("a fenced block anywhere in the answer is taken", fromFence.ok && fromFence.value.facts[0]?.quote === "a } inside a string", JSON.stringify(fromFence));
  const bare = 'Here are the notes you asked for.\n{"summary": "A {nested} brace in a string", "lead_with": ["block:a"], "inner": {"x": 1}}\nThat is all.';
  reply = () => ({ stdout: cliResult({ result: bare }) });
  const fromProse = await askJson<{ summary: string; inner: { x: number } }>(SONNET, { system: "s", user: "u" });
  check("prose then a bare object: the outermost balanced object is taken", fromProse.ok && fromProse.value.inner.x === 1 && fromProse.value.summary === "A {nested} brace in a string", JSON.stringify(fromProse));
  check("the extractor takes nothing from text with no object", extractJsonObject("no braces here") === null && extractJsonObject("an { unbalanced one") === null);
  check("and nothing changes inside the object it takes", extractJsonObject('x {"a": "b c"} y') === '{"a": "b c"}');
  check("a brace in the prose before the object does not hide it", extractJsonObject('I found {3 items: {"facts": []}') === '{"facts": []}');

  // Re-review Important 1 (23 October 2026): two objects are two answers, and
  // reading either is a guess. The reviewer's "revise" with a truth problem,
  // then an example of what an approval would look like, must not be read as
  // the approval, which would send a resume the reviewer had just flagged.
  const twoAnswers =
    '{"verdict": "revise", "problems": [{"document": "resume", "kind": "truth", "quote": "Led a team of 12 engineers", "why": "No block records a team."}], "note": "Remove the team claim."}\n' +
    'For reference, once that line is removed the reply would be: {"verdict": "approve", "note": "fine"}';
  reply = () => ({ stdout: cliResult({ result: twoAnswers }) });
  const ambiguous = await askJson<{ verdict: string }>(SONNET, { system: "s", user: "u" });
  check("a revise followed by an example approve is no verdict: that role's unreadable answer", !ambiguous.ok && ambiguous.problem === "unparseable", JSON.stringify(ambiguous));
  check("so is any answer holding two objects", extractJsonObject('{"fitness_score": 41} or, if you prefer, {"fitness_score": 88}') === null);
  check("a closed span that does not parse is not searched inside", extractJsonObject('Example {not json {"verdict": "approve"} here} done') === null);
  check("one object between sentences is still read", extractJsonObject('Here it is: {"verdict": "revise"} Thanks.') === '{"verdict": "revise"}');

  // 26 October 2026: Ferrero's review on the CLI was "no verdict", and the
  // record kept only "holds no JSON object" and the answer's first 160
  // characters, so which of the ways an answer can hold none was never known.
  // An unreadable answer now says why. What is accepted is unchanged.
  console.log("");
  console.log("An unreadable answer says why");
  const whyOf = async (answer: string): Promise<string> => {
    reply = () => ({ stdout: cliResult({ result: answer }) });
    const read = await askJson<{ verdict: string }>(SONNET, { system: "s", user: "u" });
    return read.ok ? "read" : describeFailure(read);
  };
  const lineBreak = await whyOf('{\n  "verdict": "revise",\n  "note": "The letter leaves out the grades.\nAdd them."\n}');
  check(
    "a line break inside a string: not valid JSON, with the parser's reason and the text around it, the break shown",
    /holds no JSON object/.test(lineBreak) && /is not valid JSON \(/.test(lineBreak) && lineBreak.includes("grades.\\nAdd them"),
    lineBreak,
  );
  const innerQuote = await whyOf('{"verdict": "revise", "note": "The letter leaves out the "D" grades."}');
  check("an unescaped quote inside a string: not valid JSON, and the stray quote shown", /is not valid JSON/.test(innerQuote) && innerQuote.includes('\\"D\\"'), innerQuote);
  const cutOff = await whyOf('{\n  "verdict": "revise",\n  "note": "The resume follows the page plan and every claim traces to the rec');
  check("an answer cut off: the brace at character 0 is never closed, and the answer's end is shown", /\{ at character 0 is never closed/.test(cutOff) && /cut off/.test(cutOff) && cutOff.includes("traces to the rec"), cutOff);
  const cutOffWithProblems = await whyOf(
    '{"verdict": "revise", "problems": [{"document": "letter", "kind": "weak", "quote": "a", "why": "b"}, {"document": "resume", "kind": "weak", "quote": "c", "why": "d"}], "plan": {"letter": "Paragraph one',
  );
  check(
    "cut off after two problems: two objects inside a brace never closed, said as both",
    /two complete objects/.test(cutOffWithProblems) && /never closed/.test(cutOffWithProblems),
    cutOffWithProblems,
  );
  const twoWhy = await whyOf(twoAnswers);
  check("two answers: two complete objects, with where each starts", /two complete objects, at characters 0 and \d+/.test(twoWhy), twoWhy);
  check("no brace at all says so", /there is no \{ in it/.test(await whyOf("I could not review these documents.")));
  check("and every reason still begins the answer as it was written", /it begins: \{\n {2}"verdict": "revise"/.test(cutOff), cutOff);
  check(
    "a well-formed answer is still read exactly as before",
    (await whyOf('Here is my review:\n{"verdict": "approve", "note": "fine"}')) === "read" && extractJsonObject('{"a": "b"} x') === '{"a": "b"}',
  );

  // Security finding B (23 October 2026): the answer is the model's, and an
  // advertisement can steer it. However it is shaped, reading it costs that
  // role at most, in bounded time, and never throws into the run.
  console.log("");
  console.log("A hostile or huge answer costs that role, never the run");
  const timed = (work: () => string | null): { value: string | null; ms: number; threw: string | null } => {
    const started = Date.now();
    try {
      return { value: work(), ms: Date.now() - started, threw: null };
    } catch (err: unknown) {
      return { value: null, ms: Date.now() - started, threw: String(err).slice(0, 120) };
    }
  };
  const deep = timed(() => extractJsonObject("{".repeat(100_000)));
  check("a hundred thousand unclosed braces: nothing, and no throw", deep.threw === null && deep.value === null, deep.threw ?? `${String(deep.ms)} ms`);
  const ladder = timed(() => extractJsonObject("{x".repeat(100_000)));
  check("an unclosed brace before every other character: nothing, no throw, and quickly", ladder.threw === null && ladder.value === null && ladder.ms < 3000, ladder.threw ?? `${String(ladder.ms)} ms`);
  const closing = timed(() => extractJsonObject(`${"{x".repeat(50_000)}${"}".repeat(50_000)}`));
  check("fifty thousand nested spans that never parse: nothing, no throw, and quickly", closing.threw === null && closing.value === null && closing.ms < 3000, closing.threw ?? `${String(closing.ms)} ms`);
  check("an answer over the length cap is not searched", extractJsonObject(`{"ok": true}${" ".repeat(200_000)}`) === null);
  check("past the cap on spans examined, nothing", extractJsonObject('{"a": 1} x '.repeat(5_000)) === null);
  check("under both caps, the one object is still found", extractJsonObject(`${"{x} ".repeat(500)}{"ok": true} done`) === '{"ok": true}');
  reply = () => ({ stdout: cliResult({ result: "{".repeat(100_000) }) });
  let hostile: string;
  try {
    const answered = await askJson(SONNET, { system: "s", user: "u" });
    hostile = answered.ok ? "ok" : answered.problem;
  } catch (err: unknown) {
    hostile = `threw: ${String(err).slice(0, 120)}`;
  }
  check("through askJson it is that role's unreadable answer", hostile === "unparseable", hostile);

  console.log("");
  console.log("The model that answered");
  const HAIKU: ModelRoute = { url: "", apiKey: "", model: "haiku", kind: "claude-cli" };
  check("before any answer, the alias", instrumentName(HAIKU) === "claude-cli:haiku");
  reply = () => ({
    stdout: JSON.stringify({
      ...(JSON.parse(cliResult({ result: '{"ok": true}' })) as Record<string, unknown>),
      modelUsage: { "claude-haiku-4-5-20251001": { inputTokens: 900, outputTokens: 280 }, "claude-3-5-haiku-20241022": { inputTokens: 40, outputTokens: 3 } },
    }),
  });
  setUsageContext({ profile: "danny", step: "score" });
  const named = await askJson<{ ok: boolean }>(HAIKU, { system: "s", user: "u" });
  check("the instrument is the model that wrote the answer", named.ok && named.instrument === "claude-cli:claude-haiku-4-5-20251001", named.ok ? named.instrument : JSON.stringify(named));
  check("and so is the usage line", (await usageLines()).pop()?.model === "claude-haiku-4-5-20251001");
  check("instrumentName names it from then on, for written_by and the reviewer", instrumentName(HAIKU) === "claude-cli:claude-haiku-4-5-20251001");
  check("another alias it has not seen answer is still the alias", instrumentName({ ...HAIKU, model: "opus" }) === "claude-cli:opus");

  console.log("");
  console.log("Three in a row that did not answer stop the run");
  resetClaudeCliBreaker();
  reply = () => ({ stdout: cliResult({ result: "Overloaded", is_error: true, api_error_status: 529 }), code: 1 });
  const first = await askJson(SONNET, { system: "s", user: "u" });
  const second = await askJson(SONNET, { system: "s", user: "u" });
  check("the first two are each that role waiting", !first.ok && first.problem === "provider_error" && !second.ok && second.problem === "provider_error");
  reply = () => ({ stdout: cliResult({ result: '{"ok": true}' }) });
  const between = await askJson(SONNET, { system: "s", user: "u" });
  check("an answer in between starts the count again", between.ok);
  reply = () => ({ stdout: cliResult({ result: "Overloaded", is_error: true, api_error_status: 529 }), code: 1 });
  await askJson(SONNET, { system: "s", user: "u" });
  await askJson(SONNET, { system: "s", user: "u" });
  reply = () => ({ hang: true });
  const third = await askJson(SONNET, { system: "s", user: "u", timeoutMs: 30 });
  check("the third in a row, a timeout counted with them, stops the run", !third.ok && third.problem === "claude_unavailable", JSON.stringify(third));
  check("in one line that says so", !third.ok && /3 times in a row/.test(describeFailure(third)) && !describeFailure(third).includes("\n"), !third.ok ? describeFailure(third) : "");
  const spawned = fake.calls.length;
  reply = () => ({ stdout: cliResult({ result: '{"ok": true}' }) });
  const afterIt = await askJson(SONNET, { system: "s", user: "u" });
  check("after it, nothing more is asked of Claude in this run", !afterIt.ok && afterIt.problem === "claude_unavailable" && fake.calls.length === spawned, `${String(fake.calls.length - spawned)} more`);

  resetClaudeCliBreaker();
  reply = () => ({ hang: true });
  const timeouts: Asked[] = [];
  for (let i = 0; i < 3; i++) timeouts.push(await askJson(SONNET, { system: "s", user: "u", timeoutMs: 30 }));
  check(
    "three timeouts in a row: the first two are each that role waiting, the third stops the run",
    timeouts.map((t) => (t.ok ? "ok" : t.problem)).join() === "request_failed,request_failed,claude_unavailable",
    timeouts.map((t) => (t.ok ? "ok" : t.problem)).join(),
  );
  resetClaudeCliBreaker();
  const mixed: Asked[] = [];
  mixed.push(await askJson(SONNET, { system: "s", user: "u", timeoutMs: 30 }));
  mixed.push(await askJson(SONNET, { system: "s", user: "u", timeoutMs: 30 }));
  reply = () => ({ stdout: cliResult({ result: "Prompt is too long", is_error: true, api_error_status: 400 }), code: 1 });
  mixed.push(await askJson(SONNET, { system: "s", user: "u" }));
  reply = () => ({ hang: true });
  mixed.push(await askJson(SONNET, { system: "s", user: "u", timeoutMs: 30 }));
  check(
    "a refusal in between is an answer, so the count starts again",
    mixed.map((t) => (t.ok ? "ok" : t.problem)).join() === "request_failed,request_failed,request_refused,request_failed",
    mixed.map((t) => (t.ok ? "ok" : t.problem)).join(),
  );

  // Round 2 ruling (23 October 2026): three exits the CLI did not explain, and
  // nothing else, are the CLI crashing on this host, a fault; any timeout, 5xx
  // or "Overloaded" among them makes it an outage on Anthropic's side.
  resetClaudeCliBreaker();
  reply = () => ({ stdout: "", stderr: "Error: Cannot find module './cli.js'", code: 3 });
  const crashes: Asked[] = [];
  for (let i = 0; i < 3; i++) crashes.push(await askJson(SONNET, { system: "s", user: "u" }));
  check(
    "three crashes in a row: the first two wait, the third is the CLI failing on this host",
    crashes.map((t) => (t.ok ? "ok" : t.problem)).join() === "provider_error,provider_error,cli_failed",
    crashes.map((t) => (t.ok ? "ok" : t.problem)).join(),
  );
  const crashed3 = crashes[2];
  check(
    "in one line that names the exit code",
    crashed3 !== undefined && !crashed3.ok && /3 times in a row/.test(describeFailure(crashed3)) && /exited 3/.test(describeFailure(crashed3)) && !describeFailure(crashed3).includes("\n"),
    crashed3 !== undefined && !crashed3.ok ? describeFailure(crashed3) : "",
  );
  const spawnedAfterCrash = fake.calls.length;
  const afterCrash = await askJson(SONNET, { system: "s", user: "u" });
  check("and nothing more is asked of the CLI in this run", !afterCrash.ok && afterCrash.problem === "cli_failed" && fake.calls.length === spawnedAfterCrash);
  resetClaudeCliBreaker();
  const withOutage: Asked[] = [];
  withOutage.push(await askJson(SONNET, { system: "s", user: "u" }));
  reply = () => ({ hang: true });
  withOutage.push(await askJson(SONNET, { system: "s", user: "u", timeoutMs: 30 }));
  reply = () => ({ stdout: "", stderr: "Error: Cannot find module './cli.js'", code: 3 });
  withOutage.push(await askJson(SONNET, { system: "s", user: "u" }));
  check(
    "a timeout among them makes it an outage: the clean stop",
    withOutage.map((t) => (t.ok ? "ok" : t.problem)).join() === "provider_error,request_failed,claude_unavailable",
    withOutage.map((t) => (t.ok ? "ok" : t.problem)).join(),
  );

  // Re-review Important 2 (23 October 2026): one refusal is that role's, but a
  // refusal on every call (an alias that resolves to a retired model, a
  // parameter the API no longer takes) is this host's, and must fail the run
  // rather than read as a night with nothing to send.
  resetClaudeCliBreaker();
  reply = () => ({ stdout: cliResult({ result: "API Error: 404 not_found_error: model: claude-opus-0", is_error: true, api_error_status: 404 }), code: 1 });
  const refusals: Asked[] = [];
  for (let i = 0; i < 3; i++) refusals.push(await askJson(SONNET, { system: "s", user: "u" }));
  check(
    "with no role named each call is its own role: three refusals, and the third fails the run",
    refusals.map((t) => (t.ok ? "ok" : t.problem)).join() === "request_refused,request_refused,cli_failed",
    refusals.map((t) => (t.ok ? "ok" : t.problem)).join(),
  );
  const refused3 = refusals[2];
  check(
    "in one line that names the status",
    refused3 !== undefined && !refused3.ok && /3 roles in a row/.test(describeFailure(refused3)) && /404/.test(describeFailure(refused3)) && !describeFailure(refused3).includes("\n"),
    refused3 !== undefined && !refused3.ok ? describeFailure(refused3) : "",
  );
  const spawnedAfterRefusals = fake.calls.length;
  const afterRefusals = await askJson(SONNET, { system: "s", user: "u" });
  check("and nothing more is asked of the CLI in this run", !afterRefusals.ok && afterRefusals.problem === "cli_failed" && fake.calls.length === spawnedAfterRefusals);
  resetClaudeCliBreaker();
  const interrupted: Asked[] = [];
  interrupted.push(await askJson(SONNET, { system: "s", user: "u" }));
  interrupted.push(await askJson(SONNET, { system: "s", user: "u" }));
  reply = () => ({ stdout: cliResult({ result: '{"ok": true}' }) });
  interrupted.push(await askJson(SONNET, { system: "s", user: "u" }));
  reply = () => ({ stdout: cliResult({ result: "API Error: 404 not_found_error: model: claude-opus-0", is_error: true, api_error_status: 404 }), code: 1 });
  interrupted.push(await askJson(SONNET, { system: "s", user: "u" }));
  check(
    "with no role named, an answer between refusals is a role that ends clean",
    interrupted.map((t) => (t.ok ? "ok" : t.problem)).join() === "request_refused,request_refused,ok,request_refused",
    interrupted.map((t) => (t.ok ? "ok" : t.problem)).join(),
  );

  // Re-review 3 Minor 1, the coordinator's ruling (23 October 2026): refusals
  // are counted per role. A role whose earlier calls were answered still ends
  // in a refusal, and only a role that ends without one starts the count again.
  const ok = (): FakeReply => ({ stdout: cliResult({ result: '{"ok": true}' }) });
  const refuse = (): FakeReply => ({ stdout: cliResult({ result: "API Error: 404 not_found_error: model: claude-opus-0", is_error: true, api_error_status: 404 }), code: 1 });
  /** Each role's calls, in order: "ok" answered, "no" refused. The last outcome of each role. */
  async function roles(plan: Array<[string, Array<"ok" | "no">]>): Promise<string> {
    const ends: string[] = [];
    for (const [id, calls] of plan) {
      claudeCliRole(id);
      let last = "none";
      for (const c of calls) {
        reply = c === "ok" ? ok : refuse;
        const t = await askJson(SONNET, { system: "s", user: "u" });
        last = t.ok ? "ok" : t.problem;
      }
      ends.push(last);
    }
    return ends.join();
  }
  resetClaudeCliBreaker();
  const spawnedBeforeRoles = fake.calls.length;
  const answeredFirst = await roles([
    ["a", ["ok", "ok", "no"]],
    ["b", ["ok", "ok", "no"]],
    ["c", ["ok", "ok", "no"]],
  ]);
  check("three roles in a row refused after answered calls: the third fails the run", answeredFirst === "request_refused,request_refused,cli_failed", answeredFirst);
  check("every call of the three roles was asked", fake.calls.length - spawnedBeforeRoles === 9, String(fake.calls.length - spawnedBeforeRoles));
  resetClaudeCliBreaker();
  reply = refuse;
  claudeCliRole("a");
  await askJson(SONNET, { system: "s", user: "u" });
  claudeCliRole("b");
  await askJson(SONNET, { system: "s", user: "u" });
  claudeCliRole("c");
  const thirdRole = await askJson(SONNET, { system: "s", user: "u" });
  check(
    "in one line that names the status",
    !thirdRole.ok && /3 roles in a row/.test(describeFailure(thirdRole)) && /404/.test(describeFailure(thirdRole)) && !describeFailure(thirdRole).includes("\n"),
    !thirdRole.ok ? describeFailure(thirdRole) : "",
  );
  resetClaudeCliBreaker();
  const cleanBetween = await roles([
    ["a", ["no"]],
    ["b", ["ok", "no"]],
    ["c", ["ok", "ok"]],
    ["d", ["ok", "no"]],
  ]);
  check("a role that ends without a refusal starts the count again", cleanBetween === "request_refused,request_refused,ok,request_refused", cleanBetween);
  resetClaudeCliBreaker();
  const twiceInOne = await roles([
    ["a", ["no", "no"]],
    ["a", ["no"]],
    ["b", ["no"]],
  ]);
  check("refusals in one role, the role named again included, count once", twiceInOne === "request_refused,request_refused,request_refused", twiceInOne);
  resetClaudeCliBreaker();
  const askedNothing = await roles([
    ["a", ["no"]],
    ["b", []],
    ["c", ["no"]],
    ["d", ["no"]],
  ]);
  check("a role that asked nothing neither counts nor starts the count again", askedNothing === "request_refused,none,request_refused,cli_failed", askedNothing);
  resetClaudeCliBreaker();
  const timedOutBetween: string[] = [];
  claudeCliRole("a");
  reply = refuse;
  const first404 = await askJson(SONNET, { system: "s", user: "u" });
  timedOutBetween.push(first404.ok ? "ok" : first404.problem);
  claudeCliRole("b");
  reply = () => ({ hang: true });
  const hung = await askJson(SONNET, { system: "s", user: "u", timeoutMs: 30 });
  timedOutBetween.push(hung.ok ? "ok" : hung.problem);
  for (const id of ["c", "d"]) {
    claudeCliRole(id);
    reply = refuse;
    const t = await askJson(SONNET, { system: "s", user: "u" });
    timedOutBetween.push(t.ok ? "ok" : t.problem);
  }
  check("a role that ended unanswered, not refused, starts the count again", timedOutBetween.join() === "request_refused,request_failed,request_refused,request_refused", timedOutBetween.join());
  resetClaudeCliBreaker();
  reply = () => ({ stdout: cliResult({ result: "API Error: 429 rate_limit_error", is_error: true, api_error_status: 429 }), code: 1 });
  const throttled = await askJson(SONNET, { system: "s", user: "u" });
  check("a 429 is still the limit, not a refusal", !throttled.ok && throttled.problem === "usage_limit", JSON.stringify(throttled));
  resetClaudeCliBreaker();
} finally {
  useClaudeCliSpawn(null);
}

await rm(root, { recursive: true, force: true });
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

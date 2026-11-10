// Which model endpoint the two key-using steps talk to, and what it costs.
//
// ## The problem this solves
//
// Two steps take an API key: reading the mailbox for replies, and transcribing a
// resume into draft entries. Both refuse without one, and refusing is correct —
// but on a fresh install nobody has a key, so both are simply unavailable until
// somebody goes and buys one. For a person handed a link, "add an API key" is a
// wall in the middle of setting up.
//
// This install has a local model router already running beside it. Pointing at
// that when there is no key makes both steps work out of the box, and costs
// nothing per run.
//
// ## Absent means what the host already did
//
// A key still wins wherever one is set. An install that configured OpenAI keeps
// using OpenAI, with the same model, at the same endpoint — nothing about it
// changes. The fallback is reached only when the alternative was *refusing*, so
// it can only ever turn a refusal into an attempt.
//
// And the fallback itself is opt-in per host: with no `SEEKER_FALLBACK_AI_URL`
// there is no fallback and the refusal stands, exactly as before. A machine that
// has never heard of the router must not start sending somebody's resume to an
// address that happens to resolve.
//
// ## The router is not as clever as the paid models, and that shapes the work
//
// It routes to whatever small model is free or fast. So every prompt that may
// land there has to be a form to fill in rather than a question to think about:
// fixed fields, a fixed shape, values quoted from the input. That is what these
// two steps already ask for — `draft-blocks` wants labelled lines copied out of
// a resume, `email-scan` wants a classification from a fixed list — which is why
// they are the two that can be routed this way at all.
//
// **Nothing that writes prose about somebody may be routed here, and nothing may
// be added that does.** Scoring, resumes and cover letters go through the skill
// or an explicit key, and CLAUDE.md records why there is deliberately no
// deterministic cover letter. A cheaper model is not the exception to that; it
// is the case the rule was written for.
//
// ## A third kind, since 23 October 2026: Danny's Claude subscription
//
// `claude-cli` is the official `claude` CLI on this host, signed in with his
// plan (`ai/claude-cli.ts`). It has no URL and no key here: the CLI holds its
// own sign-in. `claudeCliRoute` is the one place it is resolved, and the
// allowlist (`claudeCliProfiles`) is checked there, so no caller can reach the
// subscription for a profile that is not his.

import { CONFIG, claudeCliSettingFor, type ClaudeCliEffort, type ClaudeCliSetting, type ClaudeCliStep, type SeekerConfig } from "./config.js";

/** Where to send a chat completion, and as whom. */
export interface ModelRoute {
  url: string;
  /** Empty when the endpoint needs no credential, which the local router and the CLI do. */
  apiKey: string;
  /** The model to ask for. The router's names are not OpenAI's, and the CLI's are its aliases. */
  model: string;
  /**
   * The CLI's `--effort`, on a `claude-cli` route whose step sets one; absent
   * everywhere else, and then nothing passes `--effort`. Part of the
   * instrument: `claude-cli:<model>@<effort>` (ai/claude-cli.ts).
   */
  effort?: ClaudeCliEffort;
  /** Which kind this is, for logs, for the record and for the dashboard. */
  kind: "api-key" | "local-router" | "claude-cli";
}

/**
 * What the router is asked for: `judge` for scoring, letters and anything the
 * judgement fallback hands it, `default` for everything else (the mail).
 */
export type RouterPurpose = "default" | "judge";

/** The router alias to ask for, treating an empty variable as unset. */
function readModel(purpose: RouterPurpose = "default"): string {
  const named = (process.env.SEEKER_FALLBACK_AI_MODEL ?? "").trim();
  const fallback = named === "" ? "auto/best-fast" : named;
  if (purpose === "default") return fallback;
  // Judgement asks for its own model where one is named (the Pi's omniroute
  // combo `seeker-judge`, 23 October 2026): labelling a thousand messages a day
  // wants the free and fast, and a score or a letter wants the strongest the
  // router can reach. Empty means the default, by the rule above.
  const judge = (process.env.SEEKER_ROUTER_JUDGE_MODEL ?? "").trim();
  return judge === "" ? fallback : judge;
}

/**
 * The route for one job, or null when there is neither a key nor a router.
 *
 * @param defaultModel what to ask a real provider for, so each caller keeps the
 *   model it was tuned against rather than having one imposed here.
 * @param purpose which router model to ask for when it is the router that answers.
 */
export function modelRoute(defaultModel: string, purpose: RouterPurpose = "default"): ModelRoute | null {
  const key = (process.env.OPENAI_API_KEY ?? "").trim();
  if (key !== "") {
    return {
      url: "https://api.openai.com/v1/chat/completions",
      apiKey: key,
      // SEEKER_OPENAI_MODEL chooses a stronger model than the caller's default;
      // Danny moved resume writing to gpt-4.1 on 29 September 2026. Empty counts
      // as unset, the lesson SEEKER_FALLBACK_AI_MODEL taught.
      model: (process.env.SEEKER_OPENAI_MODEL ?? "").trim() || defaultModel,
      kind: "api-key",
    };
  }
  return routerRoute(purpose);
}

/**
 * The router alone, whether or not a key is set, or null when this host names
 * none. For the judgement fallback when config says the router answers it
 * (`judgementFallbackTo`): there the key being set is not a reason to use it.
 */
export function routerRoute(purpose: RouterPurpose = "default"): ModelRoute | null {
  const base = (process.env.SEEKER_FALLBACK_AI_URL ?? "").trim().replace(/\/+$/, "");
  if (base === "") return null;

  return {
    url: `${base}/chat/completions`,
    apiKey: "",
    // Asked for by capability rather than by name. The router publishes over a
    // thousand model ids and which ones exist changes underneath; an alias it
    // resolves itself cannot go stale the way a pinned name would.
    //
    // Empty counts as absent, and `??` does not do that -- it defaults only on
    // undefined, so a variable declared and left blank sailed through as `""`.
    // Compose writes exactly that: `SEEKER_FALLBACK_AI_MODEL: ${SEEKER_FALLBACK_AI_MODEL:-}`
    // puts an empty string into the environment on any host whose .env does not
    // set it, which is every host. The request then carried `"model": ""` and
    // the router answered `400 Missing model` -- so the fallback that exists to
    // turn a refusal into an attempt had never once completed a call, and the
    // AI page said "the built-in model is doing the work" the whole time.
    model: readModel(purpose),
    kind: "local-router",
  };
}

/**
 * Danny's Claude subscription for one step of one profile, or null.
 *
 * Null for a profile not in `claudeCliProfiles` (absent or empty is nobody),
 * and for a step `claudeCli` names no model for (a rewrite or an answer with
 * none of its own takes write's: `claudeCliSettingFor`). This is the only
 * resolver of the route, so the allowlist is checked where the route is made
 * and nowhere downstream has to remember it. The subscription is his: using it
 * for a friend's profile on this install is what the terms forbid and what he
 * said must never happen.
 */
export function claudeCliRoute(
  slug: string,
  step: ClaudeCliStep,
  config: Pick<SeekerConfig, "claudeCliProfiles" | "claudeCli"> = CONFIG,
): ModelRoute | null {
  const setting = claudeCliSettingFor(config.claudeCli, step);
  return setting === undefined ? null : claudeCliRouteWith(slug, setting, config);
}

/**
 * The CLI with a model and an effort the caller names, for a listed profile
 * only, or null. For the measurement that compares instruments before one is
 * set for a step (`--compare-score` in ai-score.ts): it asks models no step is
 * set to, and the allowlist still decides whose roles may reach the
 * subscription. Nothing else makes a route from a setting.
 */
export function claudeCliRouteWith(
  slug: string,
  setting: ClaudeCliSetting,
  config: Pick<SeekerConfig, "claudeCliProfiles"> = CONFIG,
): ModelRoute | null {
  if (!config.claudeCliProfiles.includes(slug)) return null;
  return { url: "", apiKey: "", model: setting.model, ...(setting.effort === null ? {} : { effort: setting.effort }), kind: "claude-cli" };
}

/**
 * The route a profile's documents are written through when this host prepares
 * them just in time, or null when it cannot.
 *
 * Preparing needs two things: research (an employer read on the web) and
 * writing. Each comes from the CLI where it is configured for the profile, and
 * otherwise from a provider key, which has the web search. The router has
 * neither a search nor the standing to write prose about somebody, so a host
 * with only the router never prepares. One definition for every reader of
 * "does this host prepare" (`preparesJustInTime` in research/fresh.ts): the
 * prepare step, the autopilot's freshness gate, validate and the button. If
 * two of them disagreed, prepare would write documents the autopilot then
 * refused, or the autopilot would send documents prepare would have replaced.
 */
export function preparingRoute(slug: string): ModelRoute | null {
  const provider = modelRoute("gpt-4o-mini");
  const key = provider !== null && provider.kind === "api-key" ? provider : null;
  const research = claudeCliRoute(slug, "research") ?? key;
  const write = claudeCliRoute(slug, "write") ?? key;
  return research === null || write === null ? null : write;
}

/**
 * What to tell somebody when there is no route at all.
 *
 * Names both ways out, because they are genuinely different decisions: one costs
 * money and works anywhere, the other is free and only exists if whoever runs
 * the install has set it up.
 */
export const NO_ROUTE_DETAIL =
  "There is no AI connected, so this step cannot run. Connect Claude on the AI page, " +
  "or ask whoever runs this installation to add a key or point it at their own model.";

// Where judgement comes from, and how to give Seeker some.
//
// Scoring a job against somebody's experience, and writing a letter about it,
// are the two things in this system that need a model. Everything else is
// deterministic. So this is not an advanced settings page — it is one of the
// three things a new account has to do, and it was previously spread across a
// card on Setup, a card on Settings, and a markdown file in `docs/`.
//
// ## Three routes, on three tabs, and one of them is in force
//
// **Your own Claude, over MCP.** Nothing is billed per run and no key is stored
// here: their subscription does the work, in their own client, and Seeker is a
// set of tools it can call. This is the one that costs them nothing and the one
// that is harder to set up, which is why the configuration is generated for them
// with their own address and token already in it rather than described.
//
// **An API key.** The machine can then do it unattended, which is the only way
// a nightly run scores anything without somebody sitting there.
//
// **The built-in router.** Neither of the above, which is where somebody who
// has configured nothing actually stands. It is a smaller model, said plainly
// on the tab rather than discovered later from thinner letters -- but the
// comparison for that person is not Claude, it is nothing at all.
//
// The tab strip shows which one is **in force**, which the server answers and
// this page never works out for itself. Three tabs that look equally available
// on an install where only one works is the same defect as a Register link on
// an install that refuses signups, and `in_force` is the field that prevents
// it. Selecting a tab reads its settings; it does not switch anything.
//
// ## The token is shown once
//
// Minting returns the secret exactly once, and this page says so before the
// button rather than after. `POST /api/auth/tokens` is the only time it ever
// exists outside a hash — the same posture the reset codes take, and for the
// same reason.

import { useCallback, useEffect, useState } from "react";
import { confirmDialog } from "../ui/dialog";
import ResumeUploadPanel from "./ResumeUploadPanel";
import {
  clearApiKey,
  createAccessToken,
  fetchSettings,
  saveApiKey,
  deleteAccessToken,
  fetchTokens,
  type AccessToken,
} from "../api";
import type { Judgement, KeyStatus, ModelAccess } from "../types";

/** The three tabs, in the order somebody should consider them. */
const TABS: Array<{ id: ModelAccess; label: string; blurb: string }> = [
  {
    id: "claude-code",
    label: "Your Claude",
    blurb: "Best results. Your own subscription, nothing billed per run.",
  },
  {
    id: "api-key",
    label: "API key",
    blurb: "Everything, unattended. You pay the provider directly.",
  },
  {
    id: "local-router",
    label: "Built in",
    blurb: "Nothing to set up. A smaller model, so letters are plainer.",
  },
];

/**
 * What is actually answering, in words rather than a mode name. Claude through
 * the CLI set up for this profile with no sign-in on the server is not
 * answering: that is said first, then what answers instead (re-review Minor 2,
 * 23 October 2026).
 */
function inForceLine(j: Judgement): { text: string; tone: "ok" | "warn" } {
  const answering = answeringLine(j);
  if (j.claude_cli?.scores === true && !j.claude_cli.signed_in) {
    return {
      text:
        "Claude through the CLI is set up for this profile, but this server has no sign-in for it, so it is not answering. " +
        "Until the token from `claude setup-token` is in the server's .env as CLAUDE_CODE_OAUTH_TOKEN, this is what answers instead: " +
        answering.text,
      tone: "warn",
    };
  }
  return answering;
}

function answeringLine(j: Judgement): { text: string; tone: "ok" | "warn" } {
  switch (j.in_force) {
    case "claude-code":
      return { text: "Your own Claude is doing the work.", tone: "ok" };
    case "claude-cli":
      return {
        text:
          "Your Claude subscription is doing the work for this profile, through the official Claude CLI on the Seeker server: scoring, and the research, letters and review where it is set to. Nothing is billed per run.",
        tone: "ok",
      };
    case "api-key":
      return {
        text:
          "An API key on this machine is doing the work: scoring, tailored resumes, cover letters and reading your replies, overnight, without anybody here.",
        tone: "ok",
      };
    case "local-router":
      return {
        text:
          "The built-in model is doing the work. It scores your jobs and writes your letters, but it is a smaller model: it picks sentences out of your own record rather than writing new ones, so letters are plainer. Connect your own Claude for better ones.",
        tone: "ok",
      };
    default:
      // Said as a state rather than left blank. An empty board and a board
      // nothing has scored look identical, and this is the sentence that tells
      // them apart before somebody waits a week for the difference.
      return {
        text: "Nothing is scoring your jobs yet. Pick one of these three and the board starts filling in.",
        tone: "warn",
      };
  }
}

function Card({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {subtitle !== undefined && (
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-500">{subtitle}</p>
      )}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Copyable({ label, value }: { label: string; value: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-semibold text-slate-700">{label}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="text-xs font-medium text-brand-700 hover:underline"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="mt-1 overflow-x-auto rounded-md bg-slate-900 px-3 py-2 text-xs leading-relaxed text-slate-100">
        {value}
      </pre>
    </div>
  );
}

export interface AiViewProps {
  profile: string;
  /**
   * Whether this account administers the installation.
   *
   * The key is one per host, shared by everybody on it, so only an
   * administrator sets it. Hiding the card is presentation; the server refuses
   * the write either way.
   */
  isAdmin: boolean;
}

export default function AiView({ profile, isAdmin }: AiViewProps): JSX.Element {
  const [tokens, setTokens] = useState<AccessToken[] | null>(null);
  const [minted, setMinted] = useState<{ token: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<KeyStatus | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [judgement, setJudgement] = useState<Judgement | null>(null);
  // Null until the server answers, then the route actually in force. Chosen
  // rather than defaulting to the first tab, because the tab somebody lands on
  // should be the one describing what is happening to them right now.
  const [tab, setTab] = useState<ModelAccess | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setTokens(await fetchTokens());
      // Read for everybody, not only administrators. This endpoint reports
      // presence and a fingerprint and never the key itself, and whether one
      // exists decides whether the resume panel below can offer to draft --
      // which is not an administrator question.
      const settings = await fetchSettings(profile);
      setKeyStatus(settings.key);
      setJudgement(settings.judgement);
      // Only on the first load. Re-selecting on every refresh would move the
      // tab out from under somebody halfway through reading another one.
      // The subscription through the CLI is "Your Claude", the tab about it.
      setTab((current) =>
        current ??
        (settings.judgement.in_force === "none" || settings.judgement.in_force === "claude-cli"
          ? "claude-code"
          : settings.judgement.in_force),
      );
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  // The address this dashboard is actually being served from, rather than one
  // written into a config file. Somebody reading this page over Tailscale and
  // somebody reading it over the public hostname need different values, and the
  // browser already knows which of them is here.
  const base = `${window.location.protocol}//${window.location.host}`;
  const secret = minted?.token ?? "PASTE_YOUR_TOKEN_HERE";

  // A URL and a header, rather than a path to a file on somebody's disk.
  //
  // The old form named an absolute path to a downloaded .mjs: four things to
  // get right, and a file in Downloads that gets tidied away six weeks later,
  // taking the integration with it. The server speaks the protocol directly
  // now -- see mcp-http.ts.
  const mcpUrl = `${base}/api/mcp`;

  const claudeConfig = JSON.stringify(
    { mcpServers: { seeker: { type: "http", url: mcpUrl, headers: { "x-api-key": secret } } } },
    null,
    2,
  );

  // What to paste once it is connected. Every rule Seeker enforces is in the
  // tool descriptions the model reads for itself, so this only has to point it
  // at the first one -- and it is one paste rather than a page of steps.
  const kickoff = [
    "You are connected to Seeker, my job-search assistant, over MCP.",
    "",
    "Start with seeker_profiles, then seeker_setup_status to see what my record is still",
    "missing. Read seeker_source_of_truth in full before writing anything: every claim you",
    "make has to trace to a block in it, and anything it does not say is a gap rather than",
    "something to fill in.",
    "",
    "If my record is thin, read seeker_uploads and draft entries from my documents with",
    "seeker_append_blocks. Show me the exact text first, and leave [PLACEHOLDER] wherever a",
    "document does not say, rather than estimating.",
    "",
    "Once it is complete, run my search with seeker_run_sequence, score what comes back with",
    "seeker_write_evaluations, and write letters for the ones that clear the threshold. A 422",
    "is the guardrails refusing a batch on its merits: read the reason and tell me, do not try",
    "to repair it.",
  ].join(String.fromCharCode(10));

  const cliCommand = `claude mcp add --transport http seeker ${mcpUrl} \\\n  --header "x-api-key: ${secret}"`;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">AI</h1>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-slate-600">
          Two things here need a model: scoring a job against your experience, and writing a cover
          letter about it. Everything else Seeker does is ordinary code. Three ways to supply it,
          and you only need one.
        </p>
      </div>

      {/* What is answering right now, above the tabs.

          Selecting a tab reads about a route; it does not switch to one. So the
          line has to be here rather than inside a tab, or somebody reading the
          Claude tab on an install with no Claude connected would have nothing
          telling them their board is empty for that reason. */}
      {judgement !== null &&
        (() => {
          const line = inForceLine(judgement);
          return (
            <p
              className={
                line.tone === "ok"
                  ? "rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
                  : "rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              }
            >
              {line.text}
            </p>
          );
        })()}

      {/* The strip. Each tab says what it costs and what it is good for, so the
          choice can be made from the strip rather than by opening all three. */}
      <div className="grid gap-2 sm:grid-cols-3">
        {TABS.map((t) => {
          const active = tab === t.id;
          const live = judgement?.in_force === t.id || (t.id === "claude-code" && judgement?.in_force === "claude-cli");
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-pressed={active}
              className={
                active
                  ? "rounded-xl border-2 border-brand-500 bg-white p-3 text-left shadow-sm"
                  : "rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-slate-300 hover:bg-slate-50"
              }
            >
              <span className="flex items-center gap-2">
                <span className="text-sm font-semibold text-slate-900">{t.label}</span>
                {/* Marked on the tab as well as in the line above, so the two
                    cannot disagree and so the strip is readable on its own. */}
                {live && (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                    in use
                  </span>
                )}
              </span>
              <span className="mt-1 block text-xs leading-snug text-slate-500">{t.blurb}</span>
            </button>
          );
        })}
      </div>

      {problem !== null && (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </p>
      )}

      {/* ------------------------------------------------------------- MCP */}
      {tab === "claude-code" && (
      <Card
        title="Use your own Claude"
        subtitle="Your subscription does the work, in your own Claude app or Claude Code. Nothing is billed per run and no key is stored here."
      >
        <ol className="space-y-4 text-sm leading-relaxed text-slate-700">
          <li>
            <strong className="font-semibold">1. Make a token.</strong> It is yours alone, it
            reaches only your profile, and it cannot change your password or make another token.
            {/* Said before the button, not after. It is the only time the value
                exists outside a hash. */}
            <p className="mt-1 text-xs text-slate-500">
              It is shown once, here, and never again. If you lose it, make another and revoke this
              one.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setProblem(null);
                  createAccessToken("AI connector")
                    .then((t) => {
                      setMinted({ token: t.token, id: t.id });
                      void load();
                    })
                    .catch((err: unknown) =>
                      setProblem(err instanceof Error ? err.message : "could not make a token"),
                    )
                    .finally(() => setBusy(false));
                }}
                className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                Make a token
              </button>
              {(tokens?.length ?? 0) > 0 && (
                <span className="text-xs text-slate-500">
                  {tokens?.length} already exist{tokens?.length === 1 ? "s" : ""}.
                </span>
              )}
            </div>
            {minted !== null && (
              <div className="mt-3">
                <Copyable label="Your token — copy it now" value={minted.token} />
              </div>
            )}
          </li>

          <li>
            <strong className="font-semibold">2. Connect it.</strong> Paste one of these. The
            address and your token are already in them, and there is nothing to download.
            <div className="mt-2 space-y-3">
              <Copyable label="Claude Code" value={cliCommand} />
              <Copyable label="Claude Desktop — claude_desktop_config.json" value={claudeConfig} />
            </div>
            {minted === null && (
              <p className="mt-2 text-xs text-amber-800">
                Make a token above and these will fill in with it.
              </p>
            )}
            {/* Kept and demoted rather than removed. It is the only way in
                when this address is not reachable from the machine running
                Claude, and people already have it configured. */}
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-slate-500 hover:text-slate-600">
                Or run it as a file, the older way
              </summary>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                For a machine that cannot reach this address.{" "}
                <a href="/api/mcp/download" download className="text-brand-700 hover:underline">
                  seeker-mcp.mjs
                </a>{" "}
                and{" "}
                <a href="/docs/mcp.md" target="_blank" rel="noreferrer" className="text-brand-700 hover:underline">
                  the guide
                </a>
                .
              </p>
            </details>
          </li>

          <li>
            <strong className="font-semibold">3. Paste this to start.</strong> It says what it
            is connected to and how to treat your record. The rules it has to follow are in the
            tools themselves, so this only has to point it at the first one.
            <div className="mt-2">
              <Copyable label="Send this as your first message" value={kickoff} />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              It cannot apply for anything. Sending an application needs your authorisation against
              a specific plan, in this dashboard, and no tool call can reach it.
            </p>
          </li>
        </ol>

        {(tokens?.length ?? 0) > 0 && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <span className="text-xs font-semibold text-slate-700">
              Your tokens
            </span>
            <ul className="mt-2 space-y-1">
              {(tokens ?? []).map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate text-slate-700">
                    {t.name || "unnamed"}{" "}
                    <span className="text-xs text-slate-500">
                      · made {new Date(t.created_at).toLocaleDateString()}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (!(await confirmDialog({ title: "Revoke this token?", body: "Anything using it stops working.", confirmLabel: "Revoke token", destructive: true }))) {
                        return;
                      }
                      setBusy(true);
                      deleteAccessToken(t.id)
                        .then(() => load())
                        .catch((err: unknown) =>
                          setProblem(err instanceof Error ? err.message : "could not revoke"),
                        )
                        .finally(() => setBusy(false));
                    }}
                    className="shrink-0 text-xs font-medium text-slate-500 hover:text-rose-700"
                  >
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
      )}

      {/* ------------------------------------------------------ built in */}
      {tab === "local-router" && (
        <Card
          title="The built-in model"
          subtitle="Already running here. Nothing to install, no key to obtain, and nothing to configure."
        >
          {judgement?.router.configured === true ? (
            <>
              <p className="text-sm leading-relaxed text-slate-700">
                This install runs its own model, and it is what Seeker falls back to when you have
                not connected anything else. There is no setup: it is already available to you.
              </p>
              {/* The honest comparison, stated where the choice is made.

                  CLAUDE.md refuses to let a resume overstate somebody; a page
                  that let them believe this writes as well as Claude is the
                  same failure aimed at the operator instead of an employer. */}
              <p className="mt-3 text-sm leading-relaxed text-slate-700">
                It is a <strong>smaller model than Claude</strong>, so it is used differently. It
                scores your jobs by reading the ad against your record, the same question Claude
                answers. For a cover letter it is never asked to write a sentence: it picks which
                of your own recorded sentences goes in each part of a letter, and anything it does
                not copy exactly is thrown away. That makes the letters plainer and makes it
                impossible for them to say something you did not.
              </p>
              <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-slate-500">Answering at</dt>
                  <dd className="mt-0.5 break-all font-mono text-xs text-slate-700">
                    {judgement.router.url}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Model</dt>
                  <dd className="mt-0.5 font-mono text-xs text-slate-700">
                    {judgement.router.model}
                  </dd>
                </div>
              </dl>
              <p className="mt-3 text-xs text-slate-500">
                Shown so you can see which machine is answering. It is on the same network as this
                site and nothing you write is sent to a company.
              </p>
            </>
          ) : (
            /* Absent means absent, and says which host is missing it rather
               than offering a button that cannot work. */
            <p className="text-sm leading-relaxed text-slate-700">
              This install does not run one. Whoever set this up would need to point it at a
              model on their own network; until then, use one of the other two tabs.
            </p>
          )}
        </Card>
      )}

      {/* --------------------------------------------------------- uploads */}
      {/* The same panel the Profile page shows. One component rather than two,
          because it belongs to both questions and a copy would drift.

          Outside the tabs deliberately: the documents somebody uploads are the
          input to every route, so hiding them behind one would make them look
          like a feature of that route. */}
      <ResumeUploadPanel profile={profile} canDraft={keyStatus?.present === true} />

      {/* ------------------------------------------------------------- key */}
      {tab === "api-key" && !isAdmin && (
        <Card
          title="An API key for this machine"
          subtitle="One key covers everybody here, so only whoever runs this install can set it."
        >
          {/* Explained rather than hidden. An empty tab reads as a broken page,
              and "you cannot do this" is a different message from "there is
              nothing here". */}
          <p className="text-sm leading-relaxed text-slate-700">
            {judgement?.key.present === true
              ? "A key is set on this machine, so overnight runs score your jobs, write your resumes and letters, and sort your replies on their own. You do not need to do anything."
              : judgement?.router.configured === true
                ? "No key is set, so the built-in model is doing the work instead. That works and costs nothing; a key would make the writing better. Ask whoever runs this install if you want one."
                : "No key is set and this install runs no model of its own, so nothing is scoring your jobs. Connect your own Claude on the first tab, or ask whoever runs this install for a key."}
          </p>
        </Card>
      )}
      {tab === "api-key" && isAdmin && (
        <Card
          title="Or use an API key"
          subtitle="One key for this whole machine, so it can score and write on its own overnight. Only administrators see this."
        >
          {keyStatus?.present ? (
            <p className="text-sm text-slate-700">
              A key is set ({keyStatus.fingerprint}), read from{" "}
              {keyStatus.source === "environment" ? (
                <>
                  the <strong>environment</strong>. A key typed here would have no effect while
                  that variable is set — the real environment wins over the file, deliberately.
                </>
              ) : (
                <>
                  the <code>.env</code> file.
                </>
              )}
            </p>
          ) : (
            <p className="text-sm text-slate-600">
              No key set. With one, this machine scores jobs, writes tailored resumes and cover
              letters and reads your replies on its own overnight.
            </p>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            <input
              type="password"
              value={keyInput}
              disabled={busy}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="sk-…"
              autoComplete="off"
              className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
            <button
              type="button"
              disabled={busy || keyInput.trim() === ""}
              onClick={() => {
                setBusy(true);
                setProblem(null);
                saveApiKey(keyInput.trim())
                  .then((s) => {
                    setKeyStatus(s);
                    setKeyInput("");
                  })
                  .catch((err: unknown) =>
                    setProblem(err instanceof Error ? err.message : "could not save the key"),
                  )
                  .finally(() => setBusy(false));
              }}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              Save
            </button>
            {keyStatus?.present && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  clearApiKey()
                    .then(setKeyStatus)
                    .catch((err: unknown) =>
                      setProblem(err instanceof Error ? err.message : "could not clear the key"),
                    )
                    .finally(() => setBusy(false));
                }}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Remove
              </button>
            )}
          </div>
          {/* The same rule the settings page states, said here because this is
              now where somebody types one. */}
          <p className="mt-2 text-xs text-slate-500">
            Stored in the gitignored <code>.env</code> at the repository root. Nothing ever returns
            it — this page can say a key is present and show a fingerprint, and that is all it can
            do.
          </p>
        </Card>
      )}
    </div>
  );
}

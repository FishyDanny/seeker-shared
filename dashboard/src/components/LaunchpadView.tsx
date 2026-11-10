// The launchpad: one page with a button for each part of the job search, and
// one for all of it.
//
// ## Where each button runs, and why it differs
//
// Finding jobs and applying need a real browser, so inside the desktop app they
// run on the person's own computer, through the bridge the app gives this page
// (desktop-bridge.ts). Scoring and writing need the AI and the record, so they
// always run on the server, on the model this installation pays for. That
// split is the one docs/desktop.md already draws: the app gathers and applies,
// the server judges and writes.
//
// In an ordinary browser there is no computer to run on, so Find jobs runs on
// the server and Apply is not offered -- the server never applies for anybody
// (CLAUDE.md, step 8), and a button that pretended otherwise would be a button
// that sent nothing. The page says so and links to the app.
//
// ## What it will not do
//
// - **It never turns applying on.** That is on Settings, behind an agreement
//   and a typed phrase. Here Apply is disabled with the reason when it is off,
//   using the consent-aware answer rather than the raw switch.
// - **It says which AI will answer before anybody spends it.** On an install
//   with no AI of its own, Score produces keyword estimates, and that is said
//   beside the button rather than discovered afterwards.
// - **It says where letters come from, on this host.** The PDF button renders
//   what is written and writes no letter. Where a letter comes from depends on
//   what the server holds (launchpad-copy.ts): with a provider key, from
//   research just before Seeker applies, or from Make my application; with
//   only the built-in model, from a job's own page; otherwise from nowhere on
//   the server.
// - **It shows what each run printed**, including the zeroes. "0 written" and
//   "the board changed its markup" end the same way and only the output tells
//   them apart.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchLaunchpad,
  runPipelineSequence,
  type LaunchpadState,
  type StepRun,
} from "../api";
import { desktopBridge, desktopCanRun, type DesktopRunEvent } from "../desktop-bridge";
import { hrefFor } from "../router";
import { Badge, Button, Card } from "../ui";
import { cliSignInNote, pdfCardBody } from "../launchpad-copy";
import HandoverPanel from "./HandoverPanel";
import NetworkPanel from "./NetworkPanel";
import PasteAdForm from "./PasteAdForm";
import ProfileInfoBanner from "./ProfileInfoBanner";

export interface LaunchpadViewProps {
  profile: string;
}

/** The server sequences this page starts, and what each button is called. */
const SERVER_SEQUENCES = ["gather", "score_found", "tailor", "everything", "after_gathering"] as const;

type ActionId = "find" | "score" | "tailor" | "apply" | "workflow";

interface ActionCard {
  id: ActionId;
  title: string;
  /** What it does, in one sentence. */
  body: string;
  /** Where it runs, said plainly. */
  where: string;
}

function describeAi(state: LaunchpadState): { tone: "success" | "warning"; text: string } {
  // Set up for this profile with no sign-in on the server: said first, with
  // what answers instead.
  const unsigned = cliSignInNote(state.ai);
  if (unsigned !== null) return { tone: "warning", text: unsigned };
  const model = state.ai.model === null ? "" : ` (${state.ai.model})`;
  switch (state.ai.in_force) {
    case "api-key":
      return {
        tone: "success",
        text: `Scoring, and the letters written just before Seeker applies, use the shared AI on the Seeker server${model}. You don't need your own.`,
      };
    case "local-router":
      return {
        tone: "success",
        text: `Scoring uses the model the Seeker server runs itself${model}, and a job's own page can write its letter with it. It is free and plainer than a paid one.`,
      };
    case "claude-cli":
      return {
        tone: "success",
        text: "Scoring uses your Claude subscription, through the official Claude CLI on the Seeker server, and so do the research and letters where it is set to write them. Nothing is billed per run.",
      };
    case "claude-code":
      return {
        tone: "warning",
        text:
          "This server is set to use a person's own Claude, so its buttons cannot score on their own. " +
          "Score here gives keyword estimates only. Ask whoever runs Seeker to switch it on.",
      };
    default:
      return {
        tone: "warning",
        text:
          "The Seeker server has no AI connected. Score gives keyword estimates only until whoever runs Seeker adds one.",
      };
  }
}

function money(usd: number): string {
  return usd < 0.01 && usd > 0 ? "under 1c" : `$${usd.toFixed(2)}`;
}

export default function LaunchpadView({ profile }: LaunchpadViewProps): JSX.Element {
  const bridge = desktopBridge();
  const inApp = desktopCanRun(bridge);
  // Inside the app, but one too old for the launchpad's buttons.
  const oldApp = bridge !== null && !inApp;

  const [state, setState] = useState<LaunchpadState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState<ActionId | null>(null);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopLog, setDesktopLog] = useState<DesktopRunEvent[]>([]);
  const logEnd = useRef<HTMLDivElement | null>(null);

  const load = useCallback((): Promise<void> => {
    return fetchLaunchpad(profile)
      .then((s) => {
        setState(s);
        setLoadError(null);
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : "could not read the launchpad"));
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  const serverRuns: StepRun[] = (state?.runs ?? []).filter((r) =>
    (SERVER_SEQUENCES as readonly string[]).includes(r.step),
  );
  const serverRunning = serverRuns.some((r) => r.running);

  // Poll while the server is working, and stop when it is not. A page left open
  // overnight must not ask the Pi for this every three seconds for nothing.
  useEffect(() => {
    if (!serverRunning) return;
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, [serverRunning, load]);

  // Progress from the app, when this page is inside it.
  useEffect(() => {
    if (!inApp || bridge === null) return;
    bridge.onRunEvent?.((event) => {
      setDesktopLog((cur) => [...cur.slice(-300), event]);
      // The app starts server work itself during the workflow; reading the
      // state on each of its steps is what makes that visible here.
      if (event.kind !== "log") void load();
    });
    void bridge.runState?.().then((s) => setDesktopBusy(s.running));
    return () => bridge.offRunEvents?.();
    // The bridge object is stable for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inApp, load]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "nearest" });
  }, [desktopLog.length]);

  async function startServer(action: ActionId, sequence: string): Promise<void> {
    setProblem(null);
    setStarting(action);
    try {
      await runPipelineSequence(profile, sequence);
      await load();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "could not start that");
    } finally {
      setStarting(null);
    }
  }

  async function startDesktop(action: ActionId, call: () => Promise<{ ok: boolean; detail?: string }>): Promise<void> {
    setProblem(null);
    setStarting(action);
    setDesktopBusy(true);
    setDesktopLog([]);
    try {
      const result = await call();
      if (!result.ok && result.detail !== undefined && result.detail !== "cancelled") setProblem(result.detail);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "the app could not start that");
    } finally {
      setStarting(null);
      setDesktopBusy(false);
      void load();
    }
  }

  if (loadError !== null && state === null) {
    return (
      <Card>
        <p className="text-sm text-red-700">Couldn’t load the launchpad: {loadError}</p>
      </Card>
    );
  }
  if (state === null) {
    return <div className="p-12 text-center text-slate-500">Loading the launchpad…</div>;
  }

  const ai = describeAi(state);
  const canJudge = state.ai.server_can_judge;
  const busy = serverRunning || desktopBusy || starting !== null;

  const cards: ActionCard[] = [
    {
      id: "find",
      title: "Find jobs",
      body: "Searches SEEK, Jora, Workforce Australia and employers’ own job pages for roles that match what you are looking for.",
      where: inApp ? "Runs on this computer." : "Runs on the Seeker server.",
    },
    {
      id: "score",
      title: "Score them",
      body: "Reads each job ad against your profile and gives it a fit score out of 100, with what you have and what you are missing.",
      where: canJudge ? "Runs on the Seeker server’s AI." : "Keyword estimates only on this server.",
    },
    {
      id: "tailor",
      title: "Make the PDFs",
      body: pdfCardBody(state.ai),
      where: "Runs on the Seeker server.",
    },
    {
      id: "apply",
      title: "Apply",
      body: `Sends applications for SEEK roles scoring ${String(state.apply.min_score)} or more, up to ${String(state.apply.daily_cap)} a day, and never to the same job twice.`,
      where: inApp ? "Runs on this computer, and asks first." : "Needs the Seeker app on your computer.",
    },
    {
      id: "workflow",
      title: "Complete workflow",
      body: inApp
        ? "All of the above in order: find, score, make the PDFs, then apply within your limits."
        : "Find, score and make the PDFs, in order. Applying needs the app.",
      where: inApp ? "Searching and applying here, AI on the server." : "Runs on the Seeker server.",
    },
  ];

  function disabledReason(id: ActionId): string | null {
    if (busy) return "Something is already running.";
    if (id === "apply") {
      if (!inApp) return null; // Drawn as a download link instead.
      if (!state?.apply.applying) {
        return state?.apply.enabled && !state.apply.consented
          ? "Applying is switched on but not agreed to yet. Finish it in Settings."
          : "Applying is switched off. Turn it on in Settings first.";
      }
    }
    return null;
  }

  function press(id: ActionId): void {
    if (inApp && bridge !== null) {
      if (id === "find" && bridge.runSearch) void startDesktop(id, bridge.runSearch);
      else if (id === "apply" && bridge.applyNow) void startDesktop(id, bridge.applyNow);
      else if (id === "workflow" && bridge.runWorkflow) void startDesktop(id, bridge.runWorkflow);
      else if (id === "score") void startServer(id, "score_found");
      else if (id === "tailor") void startServer(id, "tailor");
      return;
    }
    if (id === "find") void startServer(id, "gather");
    else if (id === "score") void startServer(id, "score_found");
    else if (id === "tailor") void startServer(id, "tailor");
    else if (id === "workflow") void startServer(id, "everything");
  }

  const latestServer = [...serverRuns].sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  const usage = state.usage.this_month;

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Launchpad</h1>
        <p className="mt-1 text-sm text-slate-500">
          Start the AI job search. Each button runs one part; Complete workflow runs them all.
        </p>
      </header>

      <ProfileInfoBanner profile={profile} />

      <div
        className={`rounded-lg border px-4 py-3 text-sm ${
          ai.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"
        }`}
      >
        {ai.text}
      </div>

      {!inApp && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
          {oldApp ? (
            <>
              <strong className="font-semibold">This copy of the Seeker app is too old for these buttons.</strong>{" "}
              Download the new one so searching and applying run on this computer.{" "}
            </>
          ) : (
            <>
              <strong className="font-semibold">You are using Seeker in a web browser.</strong> Searching
              runs on the Seeker server from here, and applying needs the Seeker app on your own
              computer.{" "}
            </>
          )}
          <a href={hrefFor({ name: "download", profile })} className="font-medium text-brand-700 underline">
            Get the app
          </a>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card) => {
          const reason = disabledReason(card.id);
          const applyOffApp = card.id === "apply" && !inApp;
          return (
            <Card key={card.id} className={`flex flex-col gap-3 ${card.id === "workflow" ? "border-brand-200 bg-brand-50" : ""}`}>
              <div>
                <h2 className="text-base font-semibold text-slate-900">{card.title}</h2>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">{card.body}</p>
              </div>
              <p className="text-xs text-slate-500">{card.where}</p>
              <div className="mt-auto">
                {applyOffApp ? (
                  <a
                    href={hrefFor({ name: "download", profile })}
                    className="inline-flex items-center justify-center rounded border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
                  >
                    Get the app to apply
                  </a>
                ) : (
                  <Button
                    variant={card.id === "workflow" ? "primary" : "secondary"}
                    busy={starting === card.id}
                    disabled={reason !== null}
                    onClick={() => press(card.id)}
                  >
                    {card.id === "workflow" ? "Run everything" : `Run: ${card.title}`}
                  </Button>
                )}
                {reason !== null && !busy && <p className="mt-2 text-xs text-amber-800">{reason}</p>}
                {card.id === "apply" && reason !== null && !busy && (
                  <a href={hrefFor({ name: "settings", profile })} className="mt-1 inline-block text-xs font-medium text-brand-700 underline">
                    Open Settings
                  </a>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {problem !== null && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{problem}</div>
      )}

      {(desktopLog.length > 0 || desktopBusy) && (
        <Card>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">On this computer</h2>
            {desktopBusy ? <Badge tone="info">Running</Badge> : <Badge tone="neutral">Finished</Badge>}
          </div>
          <div className="mt-3 max-h-72 overflow-y-auto rounded bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-700">
            {desktopLog.map((event, i) => (
              <div
                key={`${String(i)}-${event.text.slice(0, 16)}`}
                className={
                  event.kind === "done"
                    ? event.ok === false
                      ? "font-semibold text-red-700"
                      : "font-semibold text-emerald-700"
                    : event.kind === "step"
                      ? "font-semibold text-slate-900"
                      : ""
                }
              >
                {event.text}
              </div>
            ))}
            <div ref={logEnd} />
          </div>
        </Card>
      )}

      {latestServer !== undefined && (
        <Card>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">
              On the Seeker server: {state.sequences.find((s) => s.id === latestServer.step)?.label ?? latestServer.step}
            </h2>
            {latestServer.running ? (
              <Badge tone="info">Running</Badge>
            ) : latestServer.ok ? (
              <Badge tone="success">Finished</Badge>
            ) : (
              <Badge tone="danger">Stopped with a problem</Badge>
            )}
          </div>
          <pre className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-700">
            {latestServer.output.trim() === "" ? "Starting…" : latestServer.output.trim()}
          </pre>
          {!latestServer.running && (
            <a href={hrefFor({ name: "board", tab: "roles", profile })} className="mt-2 inline-block text-sm font-medium text-brand-700 underline">
              See your jobs
            </a>
          )}
        </Card>
      )}

      <PasteAdForm profile={profile} />

      <HandoverPanel profile={profile} />

      <NetworkPanel profile={profile} />

      <Card>
        <h2 className="text-sm font-semibold text-slate-900">Your use of the shared AI this month</h2>
        <p className="mt-1 text-sm text-slate-600">
          {usage.calls === 0
            ? "Nothing yet."
            : `${String(usage.calls)} request${usage.calls === 1 ? "" : "s"}, about ${money(usage.estimated_usd)}` +
              (usage.unpriced_calls > 0 ? `, plus ${String(usage.unpriced_calls)} that could not be priced` : "") +
              "."}
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Recorded against your profile so it can be settled up later. Dollar figures are an estimate from published
          prices; the token counts are what the provider reported.
        </p>
      </Card>
    </div>
  );
}

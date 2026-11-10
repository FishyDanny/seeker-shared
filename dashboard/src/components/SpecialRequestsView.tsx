// Special requests: searches SEEK, Jora and the job boards do not cover, such
// as AI companies' own career pages. The person types what they want here; it
// waits as pending until a Claude session does the search, and then the roles
// it found are listed under it. docs/special-requests.md has the design.
//
// Every role is joined from its evaluation by the server on each load, so a
// score, resume or status changed since the search shows as it is now, and a
// role whose evaluation has gone is shown as gone rather than left out.

import { useCallback, useEffect, useState } from "react";
import {
  coverLetterUrl,
  createSpecialRequest,
  fetchSpecialRequests,
  resumeUrl,
  withdrawSpecialRequest,
} from "../api";
import { webLink } from "../application-state";
import { hrefFor } from "../router";
import type { SpecialRequestRole, SpecialRequestView } from "../types";
import { Badge, Button, Card, EmptyState, Skeleton, Textarea } from "../ui";
import { confirmDialog } from "../ui/dialog";
import { toast } from "../ui/toast";

const MAX_TEXT = 1000;

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

function StatusBadge({ status }: { status: SpecialRequestView["status"] }): JSX.Element {
  if (status === "done") return <Badge tone="success">Done</Badge>;
  if (status === "withdrawn") return <Badge tone="neutral">Withdrawn</Badge>;
  return <Badge tone="warning">Pending</Badge>;
}

function RoleRow({ role, profile }: { role: SpecialRequestRole; profile: string }): JSX.Element {
  if (role.missing) {
    return (
      <tr className="border-t border-slate-100">
        <td className="py-2 pr-3 align-top text-slate-400">-</td>
        <td className="py-2 pr-3 align-top text-slate-500" colSpan={4}>
          <span className="font-mono text-xs">{role.id}</span> is no longer on the board.
          {role.note && <p className="mt-0.5 text-xs text-amber-800">{role.note}</p>}
        </td>
      </tr>
    );
  }
  const adHref = webLink(role.url);
  return (
    <tr className="border-t border-slate-100">
      <td className="py-2 pr-3 align-top font-semibold tabular-nums text-slate-900">{role.fitness_score ?? "-"}</td>
      <td className="py-2 pr-3 align-top">
        <div className="text-xs text-slate-500">{role.company}</div>
        {/* A role pasted in with no link is stored under a stand-in address; nothing is drawn for it. */}
        {adHref !== null ? (
          <a href={adHref} target="_blank" rel="noreferrer" className="font-medium text-brand-700 underline">
            {role.job_title}
          </a>
        ) : (
          <span className="font-medium text-slate-900">{role.job_title}</span>
        )}
        {role.note && <p className="mt-0.5 text-xs text-amber-800">{role.note}</p>}
      </td>
      <td className="py-2 pr-3 align-top">
        {role.resume_path ? (
          <a href={resumeUrl(profile, role.resume_path)} target="_blank" rel="noreferrer" className="text-brand-700 underline">
            Resume
          </a>
        ) : (
          <span className="text-slate-400">-</span>
        )}
      </td>
      <td className="py-2 pr-3 align-top">
        {role.letter ? (
          <a href={coverLetterUrl(profile, role.id)} target="_blank" rel="noreferrer" className="text-brand-700 underline">
            Letter
          </a>
        ) : (
          <span className="text-slate-400">-</span>
        )}
      </td>
      <td className="py-2 align-top">
        <a href={hrefFor({ name: "job", id: role.id, profile })} className="text-brand-700 underline">
          {role.status ?? "Open"}
        </a>
      </td>
    </tr>
  );
}

function RequestCard({
  request,
  profile,
  onWithdrawn,
}: {
  request: SpecialRequestView;
  profile: string;
  onWithdrawn: () => void;
}): JSX.Element {
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const result = request.result;
  const withResume = result?.roles.filter((r) => r.resume_path) ?? [];
  const shown = showAll ? (result?.roles ?? []) : withResume;

  async function withdraw(): Promise<void> {
    const ok = await confirmDialog({
      title: "Withdraw this request?",
      body: "It will stay on this page marked withdrawn, and nobody will pick it up.",
      confirmLabel: "Withdraw",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await withdrawSpecialRequest(profile, request.id);
      toast("Request withdrawn.", "success");
      onWithdrawn();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="whitespace-pre-wrap text-sm font-medium text-slate-900">{request.text}</p>
          <p className="mt-0.5 text-xs text-slate-500">
            Asked {shortDate(request.created_at)}
            {result && <> · done {shortDate(result.completed_at)}</>}
            {request.withdrawn_at && !result && <> · withdrawn {shortDate(request.withdrawn_at)}</>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={request.status} />
          {request.status === "pending" && (
            <Button variant="secondary" size="sm" busy={busy} onClick={() => void withdraw()}>
              Withdraw
            </Button>
          )}
        </div>
      </header>

      {request.status === "pending" && (
        <p className="text-sm text-slate-600">
          Waiting for a Claude session. In Claude Code or Claude Desktop, ask it to do your special requests.
        </p>
      )}

      {result && (
        <>
          <p className="whitespace-pre-wrap text-sm text-slate-700">{result.summary}</p>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <Badge tone="accent">{`${withResume.length} with a tailored resume`}</Badge>
            <Badge tone="neutral">{`${result.roles.length} roles scored`}</Badge>
            {typeof result.queued === "number" && result.queued > 0 && (
              <Badge tone="warning">{`${result.queued} still waiting to be scored`}</Badge>
            )}
          </div>

          {result.roles.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="text-xs text-slate-500">
                    <th className="pb-1 pr-3 font-medium">Score</th>
                    <th className="pb-1 pr-3 font-medium">Role</th>
                    <th className="pb-1 pr-3 font-medium">Resume</th>
                    <th className="pb-1 pr-3 font-medium">Letter</th>
                    <th className="pb-1 font-medium">On the board</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((role) => (
                    <RoleRow key={role.id} role={role} profile={profile} />
                  ))}
                </tbody>
              </table>
              {result.roles.length > withResume.length && (
                <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShowAll((v) => !v)}>
                  {showAll
                    ? "Show only roles with a tailored resume"
                    : `Show all ${result.roles.length} roles, including ${result.roles.length - withResume.length} below the resume threshold`}
                </Button>
              )}
            </div>
          )}

          {result.not_read.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-slate-700">Could not be read</h3>
              <ul className="mt-1 flex flex-col gap-1 text-sm">
                {result.not_read.map((n) => (
                  <li key={`${n.source}-${n.url}`}>
                    <a href={n.url} target="_blank" rel="noreferrer" className="font-medium text-brand-700 underline">
                      {n.source}
                    </a>{" "}
                    <span className="text-slate-600">{n.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export default function SpecialRequestsView({ profile }: { profile: string }): JSX.Element {
  const [requests, setRequests] = useState<SpecialRequestView[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await fetchSpecialRequests(profile);
      setRequests(data.requests);
      setProblem(null);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }, [profile]);

  useEffect(() => {
    setRequests(null);
    void load();
  }, [load]);

  async function submit(): Promise<void> {
    const trimmed = text.trim();
    if (trimmed === "") return;
    setSaving(true);
    try {
      await createSpecialRequest(profile, trimmed);
      setText("");
      toast("Request saved. It will be picked up in your next Claude session.", "success");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Special requests</h1>
        <p className="mt-1 text-sm text-slate-500">
          Searches that SEEK, Jora and the job boards do not cover, like AI companies&rsquo; own career pages.
          Claude picks these up the next time you ask it to do your special requests.
        </p>
      </header>

      <Card className="flex flex-col gap-2">
        <label htmlFor="special-request-text" className="text-sm font-medium text-slate-900">
          What should be searched?
        </label>
        <Textarea
          id="special-request-text"
          rows={3}
          maxLength={MAX_TEXT}
          value={text}
          placeholder="For example: fintech startups in Sydney hiring graduate engineers"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500">{`${text.length} / ${MAX_TEXT}`}</span>
          <Button busy={saving} disabled={text.trim() === ""} onClick={() => void submit()}>
            Add request
          </Button>
        </div>
      </Card>

      {problem && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{problem}</div>
      )}

      {requests === null && problem === null ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : requests !== null && requests.length === 0 ? (
        <EmptyState title="No special requests yet">
          Type one above. It stays here as pending until a Claude session does the search.
        </EmptyState>
      ) : (
        (requests ?? []).map((r) => <RequestCard key={r.id} request={r} profile={profile} onWithdrawn={() => void load()} />)
      )}
    </div>
  );
}

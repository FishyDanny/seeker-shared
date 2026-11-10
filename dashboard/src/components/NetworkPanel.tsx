// "You know someone there": roles at employers where somebody in the person's
// own LinkedIn network works, from the export they downloaded themselves.
//
// LinkedIn has no API for this. Its "Get a copy of your data" export includes
// Connections.csv, and that is what is uploaded here -- the server drops the
// email column and keeps the rest against this profile only. A match is an exact
// employer name, never a guess, and it is a prompt for the person to ask for a
// referral themselves: nothing here writes to anybody.

import { useCallback, useEffect, useRef, useState } from "react";
import { deleteNetwork, fetchNetwork, fetchNetworkMatches, importNetwork } from "../api";
import type { NetworkMatch, NetworkSummary } from "../types";
import { Badge, Button, Card } from "../ui";
import { confirmDialog } from "../ui/dialog";
import { toast } from "../ui/toast";

export interface NetworkPanelProps {
  profile: string;
}

const FIRST_ROWS = 8;

export default function NetworkPanel({ profile }: NetworkPanelProps): JSX.Element {
  const [summary, setSummary] = useState<NetworkSummary | null>(null);
  const [matches, setMatches] = useState<NetworkMatch[]>([]);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [s, m] = await Promise.all([fetchNetwork(profile), fetchNetworkMatches(profile)]);
      setSummary(s);
      setMatches(m);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }, [profile]);

  useEffect(() => {
    void load();
  }, [load]);

  const onFile = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    setBusy(true);
    try {
      const s = await importNetwork(profile, await file.text());
      setSummary(s);
      setMatches(await fetchNetworkMatches(profile));
      toast(`Imported ${String(s.connections)} connections`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
      if (fileInput.current !== null) fileInput.current.value = "";
    }
  };

  const onDelete = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: "Remove your imported connections?",
      body: "The file is deleted from this server. You can import it again at any time.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteNetwork(profile);
      setSummary({ imported_at: null, connections: 0, companies: 0 });
      setMatches([]);
    } finally {
      setBusy(false);
    }
  };

  const imported = summary !== null && summary.imported_at !== null;
  const rows = showAll ? matches : matches.slice(0, FIRST_ROWS);

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">People you know at these companies</h2>
        {imported && <Badge tone={matches.length > 0 ? "accent" : "neutral"}>{String(matches.length)} roles</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        A referral is the strongest way into a company. On LinkedIn, open Settings, then Data privacy, then
        &ldquo;Get a copy of your data&rdquo;, choose Connections, and upload the Connections.csv it emails you.
        Email addresses in it are dropped and never kept, and nobody is contacted.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        <Button variant={imported ? "secondary" : "primary"} size="sm" busy={busy} onClick={() => fileInput.current?.click()}>
          {imported ? "Upload a newer export" : "Upload Connections.csv"}
        </Button>
        {imported && (
          <>
            <span className="text-xs text-slate-500">
              {String(summary.connections)} connections at {String(summary.companies)} companies, imported{" "}
              {new Date(summary.imported_at ?? "").toLocaleDateString()}
            </span>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void onDelete()}>
              Remove
            </Button>
          </>
        )}
      </div>

      {imported && matches.length === 0 && (
        <p className="mt-3 text-sm text-slate-600">
          Nobody in your network works at a company on your board yet. Matches are exact employer names, so this
          stays empty rather than guessing.
        </p>
      )}

      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100">
          {rows.map((m) => (
            <li key={m.job_id} className="py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-medium text-slate-900">
                  {m.title} <span className="font-normal text-slate-500">at {m.company}</span>
                </p>
                <Badge tone="info">{String(m.score)}</Badge>
              </div>
              <ul className="mt-1 space-y-0.5">
                {m.people.map((p) => (
                  <li key={`${m.job_id}-${p.url}-${p.name}`} className="text-xs text-slate-600">
                    {p.url !== "" ? (
                      <a href={p.url} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-700 underline">
                        {p.name}
                      </a>
                    ) : (
                      <span className="font-medium text-slate-800">{p.name}</span>
                    )}
                    {p.position !== "" ? `, ${p.position}` : ""}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      {matches.length > FIRST_ROWS && (
        <button type="button" className="mt-2 text-sm font-medium text-brand-700 underline" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${String(matches.length)}`}
        </button>
      )}
    </Card>
  );
}

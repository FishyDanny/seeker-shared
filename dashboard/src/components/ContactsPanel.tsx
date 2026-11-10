// Who to write to about a role, and how sure anyone is.
//
// The whole design problem here is one thing: an address the employer printed in
// the ad and an address Seeker assembled from a naming convention are the same
// twenty characters on screen, and they are not remotely the same claim. If the
// panel renders them alike, the operator sends a cold email to a stranger and
// finds out when it bounces — or worse, does not.
//
// So the list is split under two headings rather than sorted into one, guessed
// rows carry the convention that produced them, and every row that came from the
// ad shows the sentence it was read out of. The confidence number is shown but
// never leads: a number is the easiest thing to skim and the hardest to read
// correctly, and "constructed" is the fact that matters.

import { useCallback, useEffect, useState } from "react";
import {
  addContact,
  deleteContact,
  discoverContacts,
  fetchContacts,
  setContactDecision,
  verifyContact,
} from "../api";
import type {
  ContactsConfig,
  ContactSourceKind,
  ContactVerification,
  ContactView,
  ContactsView,
} from "../types";
import { Why } from "../ui";

interface ContactsPanelProps {
  profile: string;
  jobId: string;
  contactsConfig: ContactsConfig;
}

const buttonClass =
  "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium " +
  "text-slate-700 hover:bg-slate-50 disabled:opacity-40";

const fieldClass =
  "rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm " +
  "focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-50";

/** What each source means, in the operator's terms rather than the schema's. */
const SOURCE_LABEL: Record<ContactSourceKind, string> = {
  ad: "in the ad",
  correspondence: "has written to you",
  operator: "you added",
  provider: "lookup service",
  pattern: "constructed",
};

const SOURCE_STYLE: Record<ContactSourceKind, string> = {
  ad: "border-emerald-200 bg-emerald-50 text-emerald-700",
  correspondence: "border-emerald-200 bg-emerald-50 text-emerald-700",
  operator: "border-sky-200 bg-sky-50 text-sky-700",
  provider: "border-violet-200 bg-violet-50 text-violet-700",
  pattern: "border-amber-200 bg-amber-50 text-amber-800",
};

/**
 * Verification, in plain words.
 *
 * `mx_ok` is the one that has to be worded carefully. It is by far the most
 * common result and it means only that the domain accepts mail — writing it as
 * "verified" would turn the weakest useful check in the system into the
 * strongest-sounding label on the screen.
 */
const VERIFICATION_LABEL: Record<ContactVerification, string> = {
  unchecked: "not checked",
  no_mx: "domain takes no mail",
  mx_ok: "domain accepts mail",
  smtp_accepted: "mailbox accepted",
  smtp_rejected: "mailbox rejected",
  catch_all: "accepts everything",
  inconclusive: "check inconclusive",
};

const VERIFICATION_STYLE: Record<ContactVerification, string> = {
  unchecked: "text-slate-500",
  no_mx: "text-red-600",
  mx_ok: "text-slate-500",
  smtp_accepted: "text-emerald-600",
  smtp_rejected: "text-red-600",
  catch_all: "text-slate-500",
  inconclusive: "text-slate-500",
};

function Badge({ children, className }: { children: React.ReactNode; className: string }) {
  return (
    <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${className}`}>
      {children}
    </span>
  );
}

function ContactRow({
  contact,
  busy,
  onDecide,
  onVerify,
  onRemove,
}: {
  contact: ContactView;
  busy: boolean;
  onDecide: (state: "confirmed" | "rejected" | "open") => void;
  onVerify: () => void;
  onRemove: () => void;
}) {
  const [showEvidence, setShowEvidence] = useState(false);
  const rejected = contact.decision?.state === "rejected";
  const confirmed = contact.decision?.state === "confirmed";

  return (
    <li
      className={`rounded-lg border p-3 ${
        rejected
          ? "border-slate-200 bg-slate-50 opacity-60"
          : contact.established
            ? "border-emerald-200 bg-emerald-50/40"
            : "border-slate-200 bg-white"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p
            className={`font-mono text-sm ${rejected ? "text-slate-500 line-through" : "text-slate-900"}`}
          >
            {contact.email}
          </p>
          <p className="mt-0.5 text-sm text-slate-700">
            {contact.name ?? (contact.generic ? "Shared mailbox" : "No name")}
            {contact.role_title ? ` · ${contact.role_title}` : ""}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge className={SOURCE_STYLE[contact.source]}>{SOURCE_LABEL[contact.source]}</Badge>
            {confirmed && (
              <Badge className="border-emerald-300 bg-emerald-100 text-emerald-800">
                confirmed by you
              </Badge>
            )}
            <span className={`text-xs ${VERIFICATION_STYLE[contact.verification]}`}>
              {VERIFICATION_LABEL[contact.verification]}
            </span>
            <span className="text-xs tabular-nums text-slate-500">
              {contact.confidence}/100
            </span>
          </div>
        </div>

        <div className="flex flex-none flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={onVerify}
            className="text-xs font-medium text-slate-500 hover:text-slate-800 disabled:opacity-40"
          >
            Re-check
          </button>
          {contact.source === "operator" ? (
            <button
              type="button"
              disabled={busy}
              onClick={onRemove}
              className="text-xs font-medium text-slate-500 hover:text-red-600 disabled:opacity-40"
            >
              Remove
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide(rejected ? "open" : "rejected")}
              className="text-xs font-medium text-slate-500 hover:text-red-600 disabled:opacity-40"
            >
              {rejected ? "Restore" : "Not them"}
            </button>
          )}
          {!confirmed && !rejected && contact.source !== "operator" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide("confirmed")}
              className="rounded-md border border-emerald-300 bg-white px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-40"
            >
              Confirm
            </button>
          )}
          {confirmed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide("open")}
              className="text-xs font-medium text-slate-500 hover:text-slate-700 disabled:opacity-40"
            >
              Unconfirm
            </button>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={() => setShowEvidence((v) => !v)}
        className="mt-2 text-xs font-medium text-slate-500 hover:text-slate-600"
      >
        {showEvidence ? "Hide where this came from" : "Where did this come from?"}
      </button>
      {showEvidence && (
        <div className="mt-1.5 rounded-md border border-slate-200 bg-slate-50 p-2">
          <p className="text-xs text-slate-600">{contact.evidence.summary}</p>
          {contact.evidence.quote && (
            // Verbatim, and it is meant to look verbatim. The operator is being
            // asked to judge a sentence the employer wrote, not a summary of it.
            <p className="mt-1 border-l-2 border-slate-300 pl-2 text-xs italic text-slate-500">
              {contact.evidence.quote}
            </p>
          )}
          {contact.evidence.url && (
            <a
              href={contact.evidence.url}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block text-xs font-medium text-brand-600 hover:text-brand-700"
            >
              Source ↗
            </a>
          )}
          {contact.decision?.note && (
            <p className="mt-1 text-xs text-slate-500">Your note: {contact.decision.note}</p>
          )}
        </div>
      )}
    </li>
  );
}

function AddContactForm({
  busy,
  onAdd,
}: {
  busy: boolean;
  onAdd: (input: { email: string; name?: string; role_title?: string; note?: string }) => void;
}) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    if (email.trim() === "") return;
    onAdd({
      email: email.trim(),
      name: name.trim() === "" ? undefined : name.trim(),
      role_title: title.trim() === "" ? undefined : title.trim(),
      note: note.trim() === "" ? undefined : note.trim(),
    });
    setEmail("");
    setName("");
    setTitle("");
    setNote("");
  };

  return (
    <form onSubmit={submit} className="space-y-2 border-t border-slate-200 pt-4">
      <p className="text-xs font-semibold text-slate-700">
        Add one you found yourself
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@company.com.au"
          aria-label="Email address"
          className={`${fieldClass} min-w-[14rem] flex-1 font-mono`}
        />
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Their name (optional)"
          aria-label="Contact name"
          className={`${fieldClass} min-w-[10rem] flex-1`}
        />
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Their title (optional)"
          aria-label="Contact title"
          className={`${fieldClass} min-w-[10rem] flex-1`}
        />
      </div>
      <input
        type="text"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Where you found it — this becomes the row's evidence"
        aria-label="Where you found it"
        className={`${fieldClass} w-full`}
      />
      <button
        type="submit"
        disabled={busy || email.trim() === ""}
        className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Add contact
      </button>
    </form>
  );
}


export default function ContactsPanel({ profile, jobId, contactsConfig }: ContactsPanelProps) {
  const [view, setView] = useState<ContactsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTried, setShowTried] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setView(await fetchContacts(profile, jobId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "contacts_fetch_failed");
    } finally {
      setLoading(false);
    }
  }, [profile, jobId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Every mutation returns the whole view, so they all land the same way. */
  const run = async (action: () => Promise<ContactsView>): Promise<void> => {
    setBusy(true);
    try {
      setView(await action());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "contacts_update_failed");
    } finally {
      setBusy(false);
    }
  };

  if (loading && view === null) {
    return <p className="text-sm text-slate-500">Loading contacts…</p>;
  }

  const contacts = view?.contacts ?? [];
  const known = contacts.filter((c) => c.established && c.decision?.state !== "rejected");
  const guessed = contacts.filter((c) => !c.established && c.decision?.state !== "rejected");
  const rejected = contacts.filter((c) => c.decision?.state === "rejected");
  const neverRun = view?.generated_at === null && contacts.length === 0;

  return (
    <div className="space-y-3">
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error === "discovery_failed"
            ? "The discovery step failed to run. The server log has the detail."
            : error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => discoverContacts(profile, jobId))}
          className={buttonClass}
        >
          {busy ? "Searching…" : neverRun ? "Find contacts" : "Search again"}
        </button>
        {view?.generated_at && (
          <span className="text-xs text-slate-500">
            searched {new Date(view.generated_at).toLocaleString()}
            {view.provider !== "none" ? ` · via ${view.provider}` : ""}
          </span>
        )}
      </div>

      {neverRun && (
        <div>
          <p className="text-sm text-slate-700">No search has run for this role yet.</p>
          <Why className="mt-1" label="What the search does">
            <p>
              It reads addresses and named contacts out of the scraped ad, works out the company&rsquo;s mail domain,
              and builds likely addresses from it. It never invents a person.
            </p>
          </Why>
        </div>
      )}

      {known.length > 0 && (
        <div>
          <h4 className="text-xs font-semibold text-emerald-700">
            Known — published, or confirmed by you
          </h4>
          <ul className="mt-1.5 space-y-2">
            {known.map((contact) => (
              <ContactRow
                key={contact.id}
                contact={contact}
                busy={busy}
                onDecide={(state) =>
                  void run(() => setContactDecision(profile, jobId, contact.id, state))
                }
                onVerify={() => void run(() => verifyContact(profile, jobId, contact.id))}
                onRemove={() => void run(() => deleteContact(profile, jobId, contact.id))}
              />
            ))}
          </ul>
        </div>
      )}

      {guessed.length > 0 && (
        <div>
          <h4 className="text-xs font-semibold text-amber-700">
            Guesses — nobody published these
          </h4>
          {/* The heading alone is not enough. Someone scanning for an address
              reads the monospace text and stops, so the consequence is spelled
              out where they cannot miss it. */}
          <p className="mt-0.5 text-xs text-slate-500">
            Built from the company's likely naming convention. Check one on LinkedIn
            or the company site before you use it — a wrong guess reaches a real
            stranger, and Confirm is what turns it into a contact you have.
          </p>
          <ul className="mt-1.5 space-y-2">
            {guessed.map((contact) => (
              <ContactRow
                key={contact.id}
                contact={contact}
                busy={busy}
                onDecide={(state) =>
                  void run(() => setContactDecision(profile, jobId, contact.id, state))
                }
                onVerify={() => void run(() => verifyContact(profile, jobId, contact.id))}
                onRemove={() => void run(() => deleteContact(profile, jobId, contact.id))}
              />
            ))}
          </ul>
        </div>
      )}

      {rejected.length > 0 && (
        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer font-medium">
            {rejected.length} ruled out
          </summary>
          <ul className="mt-1.5 space-y-2">
            {rejected.map((contact) => (
              <ContactRow
                key={contact.id}
                contact={contact}
                busy={busy}
                onDecide={(state) =>
                  void run(() => setContactDecision(profile, jobId, contact.id, state))
                }
                onVerify={() => void run(() => verifyContact(profile, jobId, contact.id))}
                onRemove={() => void run(() => deleteContact(profile, jobId, contact.id))}
              />
            ))}
          </ul>
        </details>
      )}

      {!neverRun && contacts.length === 0 && (
        <p className="text-sm text-slate-500">
          The search found nothing. That is a real answer, not a failure — most ads
          publish no contact at all, and Seeker will not manufacture one. Add an
          address below if you find one yourself.
        </p>
      )}

      {/* What was actually tried. Without it an empty result is indistinguishable
          from a search that never ran, and the operator re-runs it forever. */}
      {(view?.attempted.length ?? 0) > 0 && (
        <div className="border-t border-slate-200 pt-2">
          <button
            type="button"
            onClick={() => setShowTried((v) => !v)}
            className="text-xs font-medium text-slate-500 hover:text-slate-600"
          >
            {showTried ? "Hide what was tried" : "What was tried?"}
          </button>
          {showTried && (
            <div className="mt-1.5 space-y-1">
              {view?.attempted.map((attempt, i) => (
                <p key={`${attempt.source}-${i}`} className="text-xs text-slate-500">
                  <span className="font-medium text-slate-600">{attempt.source}</span> —{" "}
                  {attempt.detail}
                  {attempt.error ? ` (${attempt.error})` : ""}{" "}
                  <span className="tabular-nums text-slate-500">
                    → {attempt.found} found
                  </span>
                </p>
              ))}
              {view && view.domains.length > 0 && (
                <p className="text-xs text-slate-500">
                  <span className="font-medium text-slate-600">domains</span> —{" "}
                  {view.domains
                    .map((d) => `${d.domain} (${d.origin}${d.mx === false ? ", no mail" : ""})`)
                    .join("; ")}
                </p>
              )}
              <p className="text-xs text-slate-500">
                Provider: {contactsConfig.provider}. SMTP probing is{" "}
                {contactsConfig.smtpProbe ? "on" : "off"}, so addresses are checked only
                as far as whether their domain accepts mail at all.
              </p>
            </div>
          )}
        </div>
      )}

      <AddContactForm
        busy={busy}
        onAdd={(input) => void run(() => addContact(profile, jobId, input))}
      />
    </div>
  );
}

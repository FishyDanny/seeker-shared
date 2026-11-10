// An ad that is not on the board, made into an application.
//
// A friend's referral, a company page, a link in a chat: Seeker finds roles on
// its boards, but a role can reach a person any number of other ways. This takes
// either a link or the ad's own text, has the server read it, and opens the new
// role's page, where "Make my application" is already running.
//
// ## What it will not do
//
// - **It fetches nothing itself.** A link is read by the server through the same
//   guarded fetch every page nobody chose goes through, and a page that will not
//   load is answered with a request to paste the text instead, which is always
//   open to the person.
// - **It sends nothing to an employer.** The ad is taken in and the application
//   made for the person to send, as for every other role.
// - **It says what the server said.** The checks here are the plain ones (is a
//   link a link, is there a title); a refusal on its merits is the server's, worded
//   by `application-state.ts` and put beside the field it is about.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApplicationRequestError, makeApplicationFromAd } from "../api";
import { checkPastedAd, firstFieldWithProblem, pasteProblem, type PasteMode, type PastedField } from "../application-state";
import { hrefFor, navigate } from "../router";
import { Button, Card, Field, Input, Textarea, problemText } from "../ui";
import { toast } from "../ui/toast";

export interface PasteAdFormProps {
  profile: string;
}

const EMPTY = { url: "", title: "", company: "", text: "" };

/** The id of the control a field is typed into, which differs for the link by mode. */
function controlId(field: PastedField, mode: PasteMode): string {
  if (field === "url") return mode === "link" ? "paste-url" : "paste-url-optional";
  return `paste-${field}`;
}

/** A problem with a field, said under it and tied to it for a screen reader. */
function FieldError({ id, message }: { id: string; message: string | undefined }): JSX.Element | null {
  if (message === undefined) return null;
  return (
    <p id={`${id}-error`} className="mt-1 text-sm font-medium text-red-700">
      {message}
    </p>
  );
}

export default function PasteAdForm({ profile }: PasteAdFormProps): JSX.Element {
  const [mode, setMode] = useState<PasteMode>("link");
  const [fields, setFields] = useState(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<PastedField, string>>>({});
  const [formProblem, setFormProblem] = useState<string | null>(null);
  // The role a refusal came after: the ad was taken in, so its page can be opened.
  const [takenId, setTakenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A second press is refused by a ref, not by the `busy` this render closed over, so two presses in one
  // frame cannot both get through. The server's one-at-a-time answer is the backstop, not the guard.
  const submitting = useRef(false);
  // Whether the form is still on the page: reading the ad can take a minute and a half, and a person who has
  // gone elsewhere in the meantime is not pulled to a role's page by the answer.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const set = (field: PastedField, value: string): void => {
    setFields((current) => ({ ...current, [field]: value }));
    // What was wrong with a field is cleared as it is typed into.
    setErrors((current) => (current[field] === undefined ? current : { ...current, [field]: undefined }));
  };

  /** Moves focus to the first field of this mode with a problem, once the problems are drawn. */
  const focusFirst = (found: Partial<Record<PastedField, string>>): void => {
    const first = firstFieldWithProblem(mode, found);
    if (first === null) return;
    window.setTimeout(() => document.getElementById(controlId(first, mode))?.focus(), 0);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (submitting.current) return;
    const checked = checkPastedAd(mode, fields);
    setFormProblem(null);
    setTakenId(null);
    if (!checked.ok) {
      setErrors(checked.errors);
      focusFirst(checked.errors);
      return;
    }
    setErrors({});
    submitting.current = true;
    setBusy(true);
    try {
      const result = await makeApplicationFromAd(profile, checked.ad);
      if (!mounted.current) {
        // The ad is taken in and its run is going, so say where it is rather than leave it unmentioned.
        toast("The ad you pasted has been taken in. Find it on the Jobs page.", "success");
        return;
      }
      // Started, or taken in and waiting for the session that scores: either way the role's page is where it goes on.
      navigate({ name: "job", id: result.id, profile });
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ApplicationRequestError) {
        const problem = pasteProblem(err, mode);
        if (problem.field !== null) {
          const beside = { [problem.field]: problem.message };
          setErrors(beside);
          focusFirst(beside);
        } else {
          setFormProblem(problem.message);
        }
        setTakenId(problem.id);
      } else {
        setFormProblem(problemText(err instanceof Error ? err.message : "request_failed", "That"));
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const describe = (field: PastedField): string | undefined => (errors[field] === undefined ? undefined : `${controlId(field, mode)}-error`);

  return (
    <Card>
      <h2 className="text-lg font-semibold tracking-tight text-slate-900">Make an application for an ad that is not on your board</h2>
      <p className="mt-0.5 text-sm text-slate-600">
        Paste a link to the ad, or the ad&rsquo;s text. Seeker reads it, researches the employer and prepares the application for you to send.
      </p>

      <form className="mt-4 space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        <fieldset>
          <legend className="text-sm font-semibold text-slate-900">How are you giving Seeker the ad?</legend>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm text-slate-900">
              <input type="radio" name="paste-mode" value="link" checked={mode === "link"} disabled={busy} onChange={() => setMode("link")} className="h-4 w-4" />
              A link to the ad
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-900">
              <input type="radio" name="paste-mode" value="text" checked={mode === "text"} disabled={busy} onChange={() => setMode("text")} className="h-4 w-4" />
              The ad&rsquo;s text
            </label>
          </div>
        </fieldset>

        {mode === "link" && (
          <Field label="Link to the ad" htmlFor="paste-url" hint="The page the ad is on. A SEEK link cannot be read from here; paste its text instead.">
            <Input
              id="paste-url"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={fields.url}
              disabled={busy}
              aria-invalid={errors.url !== undefined || undefined}
              aria-describedby={describe("url")}
              onChange={(e) => set("url", e.target.value)}
              placeholder="https://"
            />
            <FieldError id="paste-url" message={errors.url} />
          </Field>
        )}

        {mode === "text" && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Job title" htmlFor="paste-title">
                <Input
                  id="paste-title"
                  type="text"
                  autoComplete="off"
                  value={fields.title}
                  disabled={busy}
                  aria-invalid={errors.title !== undefined || undefined}
                  aria-describedby={describe("title")}
                  onChange={(e) => set("title", e.target.value)}
                />
                <FieldError id="paste-title" message={errors.title} />
              </Field>
              <Field label="Company" htmlFor="paste-company">
                <Input
                  id="paste-company"
                  type="text"
                  autoComplete="off"
                  value={fields.company}
                  disabled={busy}
                  aria-invalid={errors.company !== undefined || undefined}
                  aria-describedby={describe("company")}
                  onChange={(e) => set("company", e.target.value)}
                />
                <FieldError id="paste-company" message={errors.company} />
              </Field>
            </div>
            <Field label="The ad" htmlFor="paste-text" hint="All of it, from the title down to how to apply.">
              <Textarea
                id="paste-text"
                rows={8}
                value={fields.text}
                disabled={busy}
                aria-invalid={errors.text !== undefined || undefined}
                aria-describedby={describe("text")}
                onChange={(e) => set("text", e.target.value)}
              />
              <FieldError id="paste-text" message={errors.text} />
            </Field>
            <Field
              label="Link to the ad (optional)"
              htmlFor="paste-url-optional"
              hint="Kept with the ad so the application can point to the employer's form. Seeker does not open it."
            >
              <Input
                id="paste-url-optional"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={fields.url}
                disabled={busy}
                aria-invalid={errors.url !== undefined || undefined}
                aria-describedby={describe("url")}
                onChange={(e) => set("url", e.target.value)}
                placeholder="https://"
              />
              <FieldError id="paste-url-optional" message={errors.url} />
            </Field>
          </>
        )}

        {formProblem !== null && (
          <p role="alert" className="text-sm font-medium text-red-700">
            {formProblem}
            {takenId !== null && (
              <>
                {" "}
                <a href={hrefFor({ name: "job", id: takenId, profile })} className="underline">
                  Open the role
                </a>
              </>
            )}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" busy={busy}>
            Make my application
          </Button>
          {busy && (
            <span role="status" className="text-sm text-slate-700">
              Reading the ad. This takes a few seconds.
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

// A dialog, and the imperative confirm/prompt that replace window.confirm and
// window.prompt.
//
// The native ones had no focus management, could not style a destructive
// action differently, and one of them asked for a new password in a plain
// text box. This one traps focus, closes on Escape, labels itself for a
// screen reader, and names the action on its buttons ("Remove account", not
// "OK"), which is the NN/g rule for a confirmation.
//
// `confirmDialog(...)` and `promptDialog(...)` resolve like their native
// counterparts, so a call site changes one line. DialogHost is mounted once
// in main.tsx.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, type ButtonVariant } from "./index";

interface ConfirmRequest {
  kind: "confirm";
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  variant: ButtonVariant;
  resolve: (ok: boolean) => void;
}

interface PromptRequest {
  kind: "prompt";
  title: string;
  body?: ReactNode;
  label: string;
  initial: string;
  password: boolean;
  confirmLabel: string;
  cancelLabel: string;
  resolve: (value: string | null) => void;
}

type Request = ConfirmRequest | PromptRequest;

let enqueue: ((request: Request) => void) | null = null;

export function confirmDialog(options: {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const request: ConfirmRequest = {
      kind: "confirm",
      title: options.title,
      body: options.body,
      confirmLabel: options.confirmLabel ?? "Confirm",
      cancelLabel: options.cancelLabel ?? "Cancel",
      variant: options.destructive ? "danger" : "primary",
      resolve,
    };
    // No host mounted (a test, or a page outside the app shell): fall back to
    // the browser's own dialog rather than resolving silently.
    if (enqueue === null) resolve(window.confirm(options.title));
    else enqueue(request);
  });
}

export function promptDialog(options: {
  title: string;
  body?: ReactNode;
  label?: string;
  initial?: string;
  password?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const request: PromptRequest = {
      kind: "prompt",
      title: options.title,
      body: options.body,
      label: options.label ?? options.title,
      initial: options.initial ?? "",
      password: options.password === true,
      confirmLabel: options.confirmLabel ?? "Save",
      cancelLabel: options.cancelLabel ?? "Cancel",
      resolve,
    };
    if (enqueue === null) resolve(window.prompt(options.title, options.initial ?? ""));
    else enqueue(request);
  });
}

export function DialogHost(): JSX.Element | null {
  const [queue, setQueue] = useState<Request[]>([]);
  useEffect(() => {
    enqueue = (request) => setQueue((q) => [...q, request]);
    return () => {
      enqueue = null;
    };
  }, []);
  const current = queue[0];
  if (current === undefined) return null;
  const done = (): void => setQueue((q) => q.slice(1));
  return <Dialog key={queue.length} request={current} onDone={done} />;
}

function Dialog({ request, onDone }: { request: Request; onDone: () => void }): JSX.Element {
  const [value, setValue] = useState(request.kind === "prompt" ? request.initial : "");
  const first = useRef<HTMLInputElement | HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);

  const cancel = (): void => {
    if (request.kind === "confirm") request.resolve(false);
    else request.resolve(null);
    onDone();
  };
  const confirm = (): void => {
    if (request.kind === "confirm") request.resolve(true);
    else request.resolve(value);
    onDone();
  };

  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
        return;
      }
      // Keep focus inside the panel.
      if (e.key === "Tab" && panel.current) {
        const focusable = panel.current.querySelectorAll<HTMLElement>("button, input, [tabindex]:not([tabindex='-1'])");
        if (focusable.length === 0) return;
        const firstEl = focusable[0];
        const lastEl = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="seeker-dialog-title" className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-pop">
        <h2 id="seeker-dialog-title" className="text-base font-semibold text-slate-900">
          {request.title}
        </h2>
        {request.body && <div className="mt-2 text-sm text-slate-600">{request.body}</div>}
        {request.kind === "prompt" && (
          <form
            className="mt-3"
            onSubmit={(e) => {
              e.preventDefault();
              confirm();
            }}
          >
            <label className="block text-sm font-medium text-slate-800" htmlFor="seeker-dialog-input">
              {request.label}
            </label>
            <input
              id="seeker-dialog-input"
              ref={(el) => {
                first.current = el;
              }}
              type={request.password ? "password" : "text"}
              autoComplete={request.password ? "new-password" : "off"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="mt-1 w-full rounded-sm border border-slate-300 px-3 py-2 text-sm"
            />
          </form>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={cancel}>
            {request.cancelLabel}
          </Button>
          <Button
            variant={request.kind === "confirm" ? request.variant : "primary"}
            onClick={confirm}
            {...(request.kind === "confirm" ? { autoFocus: true } : {})}
          >
            {request.confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

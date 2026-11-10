// A toast, for feedback on an action whose result is not otherwise visible.
//
// "Saved!" text that disappears after 2.5 seconds was re-implemented in four
// save flows in SettingsView alone. One host, mounted in main.tsx; `toast()`
// from anywhere. Announced politely to a screen reader.

import { useEffect, useState } from "react";

export type ToastKind = "info" | "success" | "error";

interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

let push: ((toast: Omit<Toast, "id">) => void) | null = null;
let counter = 0;

export function toast(text: string, kind: ToastKind = "info"): void {
  if (push === null) return;
  push({ text, kind });
}

const KIND: Record<ToastKind, string> = {
  info: "border-slate-200 bg-white text-slate-800",
  success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  error: "border-red-200 bg-red-50 text-red-900",
};

export function ToastHost(): JSX.Element {
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    push = (t) => {
      counter += 1;
      const id = counter;
      setToasts((all) => [...all, { ...t, id }]);
      window.setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), t.kind === "error" ? 8000 : 3500);
    };
    return () => {
      push = null;
    };
  }, []);
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex flex-col items-center gap-2 px-4">
      {toasts.map((t) => (
        <div key={t.id} className={`pointer-events-auto rounded border px-4 py-2 text-sm shadow-pop ${KIND[t.kind]}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

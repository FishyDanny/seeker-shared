// The component kit. Built once here and used everywhere a button, panel,
// tag or field is drawn, so a style is declared in one place rather than
// re-typed per file -- the primary button was declared seventeen ways, there
// were three `Card` helpers, and "Applied" was amber on one screen and sky on
// the next. Tokens come from tailwind.config.js and src/index.css; DESIGN.md
// records the world they belong to.
//
// The world is a plain-language public service: a status is a word in a tag,
// a panel is a white surface with a 1px rule and a real heading, and the long
// reasoning behind a screen sits in a "Why?" disclosure rather than on it.

import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import type { JobStatus } from "../types";

// ---------------------------------------------------------------- icons

/**
 * The icon set. Drawn here, one stroke weight, so an arrow or a chevron is an
 * icon rather than a Unicode character that renders in whatever font the
 * machine has.
 */
const ICON_PATHS = {
  chevronDown: "M6 9l6 6 6-6",
  chevronUp: "M6 15l6-6 6 6",
  chevronRight: "M9 6l6 6-6 6",
  arrowLeft: "M19 12H5m6-6l-6 6 6 6",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5",
  download: "M12 4v11m-5-5l5 5 5-5M5 20h14",
  check: "M5 12.5l4.5 4.5L19 7.5",
  dot: "M12 12h.01",
  question: "M9.2 9.3a3 3 0 015.6 1.3c0 2-3 2.6-3 4.4M12 18h.01M12 21a9 9 0 110-18 9 9 0 010 18z",
  pin: "M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0113 0c0 5.4-6.5 11-6.5 11zm0-8.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z",
  refresh: "M20 11a8 8 0 00-14.3-4.9L4 8m0-4v4h4m-4 5a8 8 0 0014.3 4.9L20 16m0 4v-4h-4",
  sort: "M8 9l4-4 4 4M8 15l4 4 4-4",
  form: "M8 4h8l3 3v13H5V4h3zm0 6h8M8 14h8M8 18h5",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  doc: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6",
  clock: "M12 7v5l3 2M12 21a9 9 0 110-18 9 9 0 010 18z",
  close: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  pencil: "M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4",
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 16, className = "" }: { name: IconName; size?: number; className?: string }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "dot" ? 6 : 1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

// ---------------------------------------------------------------- buttons

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-brand-600 text-white hover:bg-brand-700 active:bg-brand-800 disabled:bg-slate-200 disabled:text-slate-500",
  secondary: "border border-slate-300 bg-white text-slate-900 hover:border-slate-500 hover:bg-slate-50 disabled:text-slate-500",
  ghost: "text-slate-700 hover:bg-slate-100 hover:text-slate-900 disabled:text-slate-500",
  danger: "border border-red-300 bg-white text-red-700 hover:bg-red-50 disabled:text-red-300",
};

const BUTTON_SIZE: Record<ButtonSize, string> = {
  sm: "min-h-[2rem] px-2.5 py-1 text-sm",
  md: "min-h-[2.5rem] px-4 py-2 text-sm",
};

/** The button's classes, for an `<a>` that has to look like one. */
export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "md"): string {
  return `inline-flex items-center justify-center gap-2 rounded font-semibold no-underline transition-colors disabled:cursor-not-allowed ${BUTTON_VARIANT[variant]} ${BUTTON_SIZE[size]}`;
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and disables the button. The label stays, so the width does not jump. */
  busy?: boolean;
}

export function Button({ variant = "primary", size = "md", busy = false, className = "", children, disabled, type = "button", ...rest }: ButtonProps): JSX.Element {
  return (
    <button type={type} disabled={disabled || busy} aria-busy={busy || undefined} className={`${buttonClass(variant, size)} ${className}`} {...rest}>
      {busy && <Spinner size={size === "sm" ? 12 : 14} />}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- surfaces

export function Card({ children, className = "", as: Tag = "section" }: { children: ReactNode; className?: string; as?: "section" | "div" | "article" }): JSX.Element {
  return <Tag className={`rounded-lg border border-slate-200 bg-white p-4 ${className}`}>{children}</Tag>;
}

/**
 * A titled panel. The title is a heading in sentence case, never a small
 * tracked label above one; the hint is one line; anything longer goes in
 * `why`, behind a disclosure.
 */
export function Section({
  title,
  hint,
  why,
  actions,
  children,
  className = "",
  id,
  level = 2,
}: {
  title: ReactNode;
  hint?: ReactNode;
  why?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
  level?: 2 | 3;
}): JSX.Element {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section id={id} className={`rounded-lg border border-slate-200 bg-white p-5 ${className}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <Heading className="text-lg font-semibold tracking-tight text-slate-900">{title}</Heading>
          {hint && <p className="mt-0.5 text-sm text-slate-600">{hint}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {why && <Why className="mt-2">{why}</Why>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/**
 * The reasoning behind a screen, kept but put away.
 *
 * Decided by Danny on 14 October 2026: short labels and one-line hints on the
 * surface, the longer explanations here. Nothing factual is deleted to make a
 * screen shorter; it moves behind this.
 */
export function Why({ children, label = "Why?", className = "" }: { children: ReactNode; label?: string; className?: string }): JSX.Element {
  return (
    <details className={`group text-sm ${className}`}>
      <summary className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-brand-700 hover:text-brand-800 hover:underline">
        <Icon name="question" size={15} />
        {label}
        <Icon name="chevronDown" size={14} className="transition-transform group-open:rotate-180" />
      </summary>
      <div className="mt-2 max-w-prose space-y-2 rounded bg-slate-50 px-3 py-2.5 text-sm leading-relaxed text-slate-700">{children}</div>
    </details>
  );
}

export function EmptyState({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }): JSX.Element {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
      <p className="text-base font-semibold text-slate-900">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-slate-600">{children}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/**
 * A notice across the top of a screen: one sentence, its state in the colour
 * and in the words, the action at the end.
 */
export function Notice({ tone = "neutral", children, action }: { tone?: "neutral" | "warning" | "danger" | "success"; children: ReactNode; action?: ReactNode }): JSX.Element {
  const style =
    tone === "danger"
      ? "border-red-200 bg-red-50 text-red-900"
      : tone === "warning"
        ? "border-amber-200 bg-amber-50 text-amber-900"
        : tone === "success"
          ? "border-emerald-200 bg-emerald-50 text-emerald-900"
          : "border-slate-200 bg-white text-slate-800";
  return (
    <div role={tone === "danger" ? "alert" : undefined} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-4 py-3 text-sm ${style}`}>
      <div className="min-w-0">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Spinner({ size = 14, className = "" }: { size?: number; className?: string }): JSX.Element {
  return (
    <svg className={`animate-spin ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
      <path d="M22 12a10 10 0 0 1-10 10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

export function Skeleton({ className = "" }: { className?: string }): JSX.Element {
  return <div className={`animate-pulse rounded bg-slate-200 ${className}`} aria-hidden="true" />;
}

// ---------------------------------------------------------------- tags

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent" | "restricted";

const TONE: Record<Tone, string> = {
  neutral: "bg-slate-100 text-slate-800",
  info: "bg-brand-50 text-brand-800",
  success: "bg-emerald-100 text-emerald-800",
  warning: "bg-amber-100 text-amber-900",
  danger: "bg-red-100 text-red-800",
  accent: "bg-brand-100 text-brand-900",
  restricted: "bg-violet-100 text-violet-800",
};

/**
 * A status tag: the state is the word, the colour only agrees with it
 * (WCAG 1.4.1). Square-shouldered and set in the body face, never a pill.
 */
export function Badge({ tone = "neutral", children, className = "", title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }): JSX.Element {
  return (
    <span title={title} className={`inline-flex items-center whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-semibold leading-4 ${TONE[tone]} ${className}`}>
      {children}
    </span>
  );
}

/**
 * The one status-to-tone map. Every status tag on every screen reads it, so
 * "Applied" cannot be amber on one screen and sky on the next. Colour never
 * carries the meaning alone: the tag always shows the word (WCAG 1.4.1).
 */
export const STATUS_TONE: Record<JobStatus, Tone> = {
  "New Match": "info",
  Applied: "accent",
  Assessment: "warning",
  Interviewing: "success",
  Offered: "success",
  Rejected: "danger",
  Ghosted: "neutral",
  Withdrawn: "neutral",
  Archived: "neutral",
};

export function StatusPill({ status }: { status: JobStatus }): JSX.Element {
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{status}</Badge>;
}

// ---------------------------------------------------------------- fields

const FIELD =
  "w-full rounded-sm border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 hover:border-slate-500 disabled:bg-slate-50 disabled:text-slate-500";

/** The field classes, for a control that cannot use the components below. */
export const fieldClass = FIELD;

export function Field({ label, hint, error, children, htmlFor }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string }): JSX.Element {
  return (
    <div>
      <label htmlFor={htmlFor} className="block text-sm font-semibold text-slate-900">
        {label}
      </label>
      {hint ? <p className="mt-0.5 text-sm text-slate-600">{hint}</p> : null}
      <div className="mt-1.5">{children}</div>
      {error ? <p className="mt-1 text-sm font-medium text-red-700">{error}</p> : null}
    </div>
  );
}

export function Input({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>): JSX.Element {
  return <input className={`${FIELD} ${className}`} {...rest} />;
}

export function Select({ className = "", ...rest }: SelectHTMLAttributes<HTMLSelectElement>): JSX.Element {
  return <select className={`${FIELD} ${className}`} {...rest} />;
}

export function Textarea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>): JSX.Element {
  return <textarea className={`${FIELD} ${className}`} {...rest} />;
}

// ---------------------------------------------------------------- errors

/**
 * What went wrong, said to a person. Error codes from the server are for the
 * log, not the screen: the code goes to the console and the person gets what
 * happened and what to do next.
 */
export function problemText(code: string, doing = "That"): string {
  console.warn(`[seeker] ${code}`);
  if (/storage|unavailable|fetch_failed|failed to fetch|network/i.test(code)) {
    return `${doing} could not reach Seeker's server. Check the connection and try again.`;
  }
  if (/not_found/i.test(code)) return `${doing} was not found. It may have been removed; reload the page.`;
  if (/busy|409|503/i.test(code)) return `${doing} is waiting on another run that is still going. Try again in a few minutes.`;
  return `${doing} did not work. Try again; if it keeps failing, reload the page.`;
}

// ---------------------------------------------------------------- figures

export function Stat({ label, value, tone = "neutral" }: { label: ReactNode; value: number | string | null; tone?: "neutral" | "good" | "bad" }): JSX.Element {
  // Null is a count that was not measured. It is shown as a dash and labelled,
  // never as 0, because 0 is a claim about the night and null is not.
  const missing = value === null;
  const colour = missing ? "text-slate-500" : tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-red-700" : "text-slate-900";
  return (
    <div className="border-l border-slate-200 pl-3">
      <div className={`text-xl font-semibold tabular-nums tracking-tight ${colour}`}>{missing ? "–" : value}</div>
      <div className="text-xs text-slate-600">
        {label}
        {missing ? " (not measured)" : ""}
      </div>
    </div>
  );
}

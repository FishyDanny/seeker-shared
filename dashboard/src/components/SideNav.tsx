// Where you are, and everything else you can get to.
//
// A rail rather than header links: past four destinations a horizontal row
// competes with the page title, and on a phone it wraps under it and reads as
// content. On narrow screens the same list becomes a strip above the page --
// one list, two layouts, so there is no second navigation to keep in step.
//
// The rail is the shell's committed colour: deep ink, with wattle yellow for
// "you are here" (the same yellow as the focus ring, so the rail and the
// keyboard say "here" the same way).
//
// ## Today and Jobs are one entry (14 October 2026)
//
// They were two: Today (what the overnight run did) and Jobs (the scored
// roles), both tabs of the same board. Danny asked for one. Jobs opens on the
// roles with last night summarised above them, and the full overnight report
// is the board's Overnight tab. Old `?tab=today` links still land on it.

import { useEffect, useRef, useState } from "react";
import { hrefFor, type RouteName } from "../router";
import type { SessionUser } from "../api";
import { Icon } from "../ui";

export interface NavDestination {
  /** A board tab this entry opens. */
  tab?: string;
  /** The route this goes to. */
  name: RouteName;
  label: string;
  /** What the screen is for, in one line: the link's tooltip. */
  hint: string;
  icon: JSX.Element;
  /**
   * Routes that should light this entry up, beyond its own. A single job is
   * still Jobs as far as the rail is concerned; without this, opening a role
   * unlights every entry and the rail says you are nowhere.
   */
  also?: RouteName[];
}

function NavIcon({ path }: { path: string }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5 shrink-0"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

/** The board tab that belongs to Applications rather than to Jobs. */
const APPLICATIONS_TAB = "applied";

export const DESTINATIONS: NavDestination[] = [
  // The launchpad first: it is where somebody who was handed an account
  // starts, and a friend who has never seen this dashboard should not have to
  // find "Find jobs for me" under a tab.
  {
    name: "launchpad",
    label: "Launchpad",
    hint: "Run the search: find, score, make the PDFs and apply",
    icon: <NavIcon path="M6 4l14 8-14 8V4z" />,
  },
  {
    name: "board",
    tab: "roles",
    label: "Jobs",
    hint: "Last night's run, and every role found for you, scored",
    also: ["job"],
    icon: <NavIcon path="M4 7h16M4 12h16M4 17h10" />,
  },
  // Beside Jobs because it is the other half of "what needs you".
  {
    name: "todo",
    label: "To do",
    hint: "Interviews, assessments and replies waiting on you",
    icon: <NavIcon path="M9 11l3 3 8-8M20 12v7a2 2 0 01-2 2H6a2 2 0 01-2-2V5a2 2 0 012-2h9" />,
  },
  {
    name: "requests",
    label: "Special requests",
    hint: "Ask for a search the job boards do not cover",
    icon: <NavIcon path="M11 4a7 7 0 105.3 11.6L20 19M11 8v6m-3-3h6" />,
  },
  {
    name: "board",
    tab: APPLICATIONS_TAB,
    label: "Applications",
    hint: "What was sent, and what employers said",
    icon: <NavIcon path="M3 8l9 6 9-6M3 8v10h18V8M3 8l9-5 9 5" />,
  },
  {
    name: "profile",
    label: "Profile",
    hint: "Your record, your documents, what you are looking for",
    icon: <NavIcon path="M12 12a4 4 0 100-8 4 4 0 000 8zM5 21a7 7 0 0114 0" />,
  },
  {
    name: "settings",
    label: "Settings",
    hint: "Applying, AI, mail and your account",
    also: ["ai", "download", "account"],
    icon: <NavIcon path="M12 15a3 3 0 100-6 3 3 0 000 6zM4 12h1m14 0h1M12 4v1m0 14v1M6.3 6.3l.7.7m10 10l.7.7m0-11.4l-.7.7m-10 10l-.7.7" />,
  },
];

/** Shown only while something is outstanding; the count is the reason it is there. */
export const SETUP_DESTINATION: NavDestination = {
  name: "setup",
  label: "Get started",
  hint: "What is still left to fill in",
  icon: <NavIcon path="M9 12l2 2 4-4M12 3l7 4v5c0 4-3 7.5-7 9-4-1.5-7-5-7-9V7z" />,
};

/**
 * The one entry not everybody has. Kept out of DESTINATIONS rather than
 * filtered out of it, so the ordinary list cannot accidentally render it.
 * Hiding it is presentation only: every route behind it is refused by the
 * server for an account that does not administer.
 */
export const ADMIN_DESTINATION: NavDestination = {
  name: "admin",
  label: "Admin",
  hint: "Accounts, and who has read what",
  icon: <NavIcon path="M12 3l7 4v5c0 4-3 7.5-7 9-4-1.5-7-5-7-9V7zM9.5 12l1.8 1.8L15 10" />,
};

export interface SideNavProps {
  current: RouteName;
  /** The board tab in the URL, so Jobs and Applications know which of them is active. */
  tab?: string;
  /** The slug, carried through every link so navigating never changes whose search this is. */
  profile: string | null;
  /**
   * Setup steps still outstanding. Null while it is still being counted: a 0
   * shown before the answer arrives says "all done" and is wrong for as long
   * as the request takes.
   */
  outstanding: number | null;
  /** How many things need the person, for the To do count. Null for the same reason. */
  needsYou: number | null;
  /** Whether this account administers the installation. See ADMIN_DESTINATION. */
  isAdmin: boolean;
  /** Whose session this is, named at the foot of the rail. */
  user: SessionUser;
  onSignOut: () => void;
}

function isActive(d: NavDestination, current: RouteName, tab: string | undefined): boolean {
  if (d.tab === APPLICATIONS_TAB) return current === "board" && tab === APPLICATIONS_TAB;
  if (d.tab !== undefined) return (current === "board" && tab !== APPLICATIONS_TAB) || (d.also?.includes(current) ?? false);
  return current === d.name || (d.also?.includes(current) ?? false);
}

export default function SideNav({ current, tab, profile, outstanding, needsYou, isAdmin, user, onSignOut }: SideNavProps): JSX.Element {
  // Closed on load, and closed again on every navigation, because the rail is
  // remounted per route. Sign out is one click from closed either way.
  const [menuOpen, setMenuOpen] = useState(false);
  const strip = useRef<HTMLUListElement>(null);
  const setupOutstanding = outstanding !== null && outstanding > 0;
  const destinations = [
    ...(setupOutstanding || current === "setup" ? [SETUP_DESTINATION] : []),
    ...DESTINATIONS,
    ...(isAdmin ? [ADMIN_DESTINATION] : []),
  ];
  const entries = destinations.map((d) => {
    const active = isActive(d, current, tab);
    const base = hrefFor({ name: d.name, profile: profile ?? undefined });
    const href = d.tab === undefined ? base : `${base}${base.includes("?") ? "&" : "?"}tab=${d.tab}`;
    const badge =
      d.name === "setup" && setupOutstanding
        ? { count: outstanding, title: `${outstanding} thing${outstanding === 1 ? "" : "s"} still to fill in` }
        : d.name === "todo" && needsYou !== null && needsYou > 0
          ? { count: needsYou, title: `${needsYou} thing${needsYou === 1 ? " needs" : "s need"} you` }
          : null;
    return { d, active, href, badge };
  });

  // On a phone the rail is a strip that scrolls sideways, and the entry for the
  // page you are on can start off-screen (Get started pushes Jobs right).
  // Centred in the strip, never by scrolling the page itself.
  const activeLabel = entries.find((e) => e.active)?.d.label;
  useEffect(() => {
    const ul = strip.current;
    if (ul === null || ul.scrollWidth <= ul.clientWidth) return;
    const li = ul.querySelector<HTMLElement>('[aria-current="page"]')?.parentElement;
    if (!li) return;
    ul.scrollLeft = Math.max(0, li.offsetLeft - (ul.clientWidth - li.offsetWidth) / 2);
    // Again when the list changes: Get started arrives after the first paint.
  }, [activeLabel, entries.length]);

  return (
    // Sticky and viewport-height above `md`, so the foot of the rail is the foot
    // of the screen rather than of a page 1,340 rows long.
    <nav
      aria-label="Sections"
      className="flex shrink-0 flex-col bg-slate-950 text-slate-200 md:sticky md:top-0 md:h-screen md:w-60"
    >
      {/* The name, at the top of the rail. Hidden below `md`, where a wordmark
          in front of the strip would push Jobs off the left edge of a phone. */}
      <a
        href={hrefFor({ name: "board", profile: profile ?? undefined })}
        className="hidden items-center gap-2.5 px-5 pb-2 pt-6 text-white no-underline md:flex"
      >
        <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
          <rect width="32" height="32" rx="7" fill="#232F2E" />
          <path
            d="M21.2 10.6C20 9 18.2 8.1 16 8.1c-3 0-5.3 1.7-5.3 4.2 0 5.6 10.9 3.4 10.9 9 0 2.6-2.4 4.4-5.6 4.4-2.4 0-4.4-1-5.6-2.8"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <circle cx="24.6" cy="7.6" r="2.4" fill="#FFCD3C" />
        </svg>
        <span className="text-lg font-bold tracking-tight">Seeker</span>
      </a>

      <ul ref={strip} className="relative flex gap-1 overflow-x-auto px-2 py-2 [scrollbar-width:none] md:flex-col md:gap-0.5 md:overflow-y-auto md:px-3 md:py-4 [&::-webkit-scrollbar]:hidden">
        {entries.map(({ d, active, href, badge }) => (
          <li key={d.label} className="shrink-0 md:shrink">
            <a
              href={href}
              title={d.hint}
              aria-current={active ? "page" : undefined}
              className={`group relative flex items-center gap-3 rounded px-3 py-2 text-sm no-underline transition-colors ${
                active ? "bg-slate-800 font-semibold text-white" : "text-slate-300 hover:bg-slate-900 hover:text-white"
              }`}
            >
              <span className={active ? "text-wattle" : "text-slate-400 group-hover:text-slate-200"}>{d.icon}</span>
              <span className="whitespace-nowrap">{d.label}</span>
              {/* `relative` on the link keeps the badge's screen-reader text inside
                  it: absolutely positioned, it escaped the phone strip's scroll
                  clipping and widened the page by 114px. */}
              {badge !== null && (
                <span className="ml-auto rounded-sm bg-wattle px-1.5 text-xs font-bold tabular-nums leading-5 text-slate-950" title={badge.title}>
                  {badge.count}
                  <span className="sr-only"> {badge.title}</span>
                </span>
              )}
            </a>
          </li>
        ))}
      </ul>

      {/* The account, at the foot. The name is the control: account settings
          and Legal sit behind it, and Sign out is set apart below them, with
          space around it, because it is the one control here that ends
          something. */}
      <div className="hidden border-t border-slate-800 px-3 py-3 md:mt-auto md:block">
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-expanded={menuOpen}
          className="flex w-full items-center gap-2 rounded px-3 py-2 text-left transition-colors hover:bg-slate-900"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-white">{user.display_name}</span>
            <span className="block truncate text-xs text-slate-400">{user.username}</span>
          </span>
          <Icon name="chevronUp" className={`text-slate-400 transition-transform ${menuOpen ? "" : "rotate-180"}`} />
        </button>

        {menuOpen && (
          <div className="mt-1">
            <a
              href={hrefFor({ name: "account", profile: profile ?? undefined })}
              className="block rounded px-3 py-2 text-sm text-slate-300 no-underline hover:bg-slate-900 hover:text-white"
            >
              Account settings
            </a>
            <a href={hrefFor({ name: "terms" })} className="block rounded px-3 py-2 text-sm text-slate-300 no-underline hover:bg-slate-900 hover:text-white">
              Legal
            </a>
            <div className="mt-3 border-t border-slate-800 pt-3">
              <button
                type="button"
                onClick={onSignOut}
                className="w-full rounded px-3 py-2 text-left text-sm text-slate-300 hover:bg-slate-900 hover:text-white"
              >
                Sign out
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Below `md` the rail is a strip, so the account entries sit flat in a
          row of their own under it. */}
      <div className="flex border-t border-slate-800 text-sm md:hidden">
        <a href={hrefFor({ name: "account", profile: profile ?? undefined })} className="flex-1 truncate px-4 py-2 text-slate-200 no-underline">
          {user.display_name}
        </a>
        <a href={hrefFor({ name: "terms" })} className="px-4 py-2 text-slate-300 no-underline">
          Legal
        </a>
        <button type="button" onClick={onSignOut} className="ml-4 px-4 py-2 text-slate-300">
          Sign out
        </button>
      </div>
    </nav>
  );
}

// A small hash router, hand-rolled.
//
// The dashboard ships with react and react-dom as its only runtime dependencies,
// and a router is a lot of surface area for three screens. Hash routing
// specifically, not the History API: a deep link like #/job/<id> resolves with no
// dev-server rewrite and no static-host fallback rule, so a URL pasted into a
// chat still opens the right job.
//
// ## The profile is part of the route
//
// It used to be React state, so a refresh threw it away and the app fell back to
// whichever profile the server calls default — which meant reloading a page about
// one person's job search silently landed on somebody else's. That is worse than
// an inconvenience on this particular dashboard: the two profiles are two
// different people, and the whole guardrail argument rests on never mixing them.
//
// So the slug travels in the hash. A refresh keeps it, a bookmark keeps it, and a
// link sent to somebody opens what the sender was looking at.
//
// `localStorage` seeds it only when the URL carries none — the very first visit,
// or a bare `/`. The URL always wins where both exist, so there is one answer to
// "which profile am I on" and it is the one visible in the address bar.
//
// ## Two things are called "profile" here, and they are not the same
//
// `route.profile` is the slug — WHOSE job search this is. The `"profile"` route
// is a SCREEN, the one showing your own details. `#/profile?profile=danny` is
// therefore not a typo: it is danny's copy of the your-details page. The names
// collided because both are the ordinary English word; renaming either would
// break every bookmark and every link already sent.

import { useEffect, useState } from "react";

export type RouteName =
  | "board"
  /** One page with a button for each part of the job search, and for all of it. */
  | "launchpad"
  /** Searches the boards do not cover, asked for here and done by a Claude session. */
  | "requests"
  /** Replies that ask for something, diary dates and closing dates, until the person records them. */
  | "todo"
  | "job"
  | "profile"
  /** The login, not the career record: name, password, addresses. */
  | "account"
  | "settings"
  | "setup"
  | "ai"
  | "download"
  | "admin"
  | "join"
  /** Choosing a new password from a link in the mail. */
  | "reset"
  /** Confirming an address from the link in the signup mail. */
  | "verify"
  | "terms"
  | "privacy";

export interface Route {
  name: RouteName;
  /** The board tab (`today`, `roles`, ...), carried so a link keeps it when the profile is swapped. */
  tab?: string;
  /**
   * The secret out of a mailed link, for `reset` and `verify`.
   *
   * In the query rather than the path, unlike `join`. A reset link is worth
   * less than an invitation and is trimmed less often, and both routes accept
   * the secret typed into the form as well, so a mangled paste has a way back.
   */
  token?: string;
  /** The account the link is for, so the form does not ask again. */
  username?: string;
  /** Job id, for the job route. */
  id?: string;
  /** Profile slug, where the URL carries one. */
  profile?: string;
}

const STORAGE_KEY = "seeker.profile";

/** The last profile explicitly chosen, for a URL that names none. */
export function rememberedProfile(): string | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === null || value.trim() === "" ? null : value;
  } catch {
    // Private browsing, or storage disabled. Not having a memory is fine.
    return null;
  }
}

export function rememberProfile(slug: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, slug);
  } catch {
    // See above: the URL is the real record, this is only a convenience.
  }
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const params = new URLSearchParams(queryPart ?? "");
  const profileRaw = params.get("profile") ?? undefined;
  // Same shape the server validates a slug against. An unusable value is dropped
  // rather than sent, so a hand-edited URL cannot turn into a 400 on every call.
  const profile =
    profileRaw !== undefined && /^[a-z0-9][a-z0-9_-]*$/i.test(profileRaw) ? profileRaw : undefined;

  const [section, rest] = pathPart.split("/");

  if (section === "job" && rest) {
    // Ids are written into the hash encoded, so a stray character in a company
    // name cannot truncate the route.
    let id = rest;
    try {
      id = decodeURIComponent(rest);
    } catch {
      // A malformed escape is more usefully treated as a literal id than as a
      // reason to bounce the reader back to the board.
    }
    return { name: "job", id, profile };
  }

  // Redeeming an invitation. Carries the token in the path rather than the query
  // because a query string is the part people trim when they paste a link.
  if (section === "join" && rest) {
    let token = rest;
    try {
      token = decodeURIComponent(rest);
    } catch {
      // A malformed escape is more usefully treated as a literal token: the
      // server will refuse it, and refusing here would say "bad link" for what
      // is really "bad paste".
    }
    return { name: "join", id: token, profile };
  }

  // Public, like `join`. Somebody deciding whether to sign up has no account
  // yet, so these have to resolve before anything asks for a session.
  // Both carry their secret in the query, which `parse` has already split off
  // -- so they are read from the raw hash rather than from `section`.
  if (section === "reset" || section === "verify") {
    const q = new URLSearchParams(raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : "");
    return {
      name: section === "reset" ? "reset" : "verify",
      token: q.get("code") ?? q.get("token") ?? undefined,
      username: q.get("u") ?? undefined,
      profile,
    };
  }

  if (section === "terms") return { name: "terms", profile };
  if (section === "privacy") return { name: "privacy", profile };
  if (section === "download") return { name: "download", profile };
  if (section === "ai") return { name: "ai", profile };
  if (section === "admin") return { name: "admin", profile };
  if (section === "profile") return { name: "profile", profile };
  if (section === "account") return { name: "account", profile };
  if (section === "settings") return { name: "settings", profile };
  if (section === "setup") return { name: "setup", profile };
  if (section === "launchpad") return { name: "launchpad", profile };
  if (section === "requests") return { name: "requests", profile };
  if (section === "todo") return { name: "todo", profile };

  const tabRaw = params.get("tab") ?? undefined;
  const tab = tabRaw !== undefined && /^[a-z]+$/.test(tabRaw) ? tabRaw : undefined;
  return tab === undefined ? { name: "board", profile } : { name: "board", profile, tab };
}

export function hrefFor(route: Route): string {
  const query = route.profile ? `?profile=${encodeURIComponent(route.profile)}` : "";
  if (route.name === "job" && route.id !== undefined) {
    return `#/job/${encodeURIComponent(route.id)}${query}`;
  }
  if (route.name === "join" && route.id !== undefined) {
    return `#/join/${encodeURIComponent(route.id)}`;
  }
  // No profile in the query. These say the same thing to everybody, and a
  // slug in the URL of a privacy notice is a slug in somebody's history for
  // no reason.
  // The two links that arrive in an email.
  //
  // These fell through to the board, like `account` did, and the fallthrough
  // is silent: a route `hrefFor` has never heard of produces a working link
  // to the wrong page rather than a broken one. It did not bite, because the
  // mail builds these URLs itself in `server/src/self-serve.ts` -- but two
  // known routes quietly resolving to the board in the one function that
  // writes links is a hole waiting for the first piece of dashboard code
  // that links to them, and those two are somebody's only way back in.
  //
  // The shape below is the shape the mail sends and `router-links.test.ts`
  // asserts the parser reads. It must not drift from either.
  if (route.name === "reset" || route.name === "verify") {
    const key = route.name === "reset" ? "code" : "token";
    const parts: string[] = [];
    if (route.token !== undefined && route.token !== "") {
      parts.push(`${key}=${encodeURIComponent(route.token)}`);
    }
    if (route.username !== undefined && route.username !== "") {
      parts.push(`u=${encodeURIComponent(route.username)}`);
    }
    // With neither, the bare route still reaches the form, where both can be
    // typed by hand. That is deliberate: a mail client that mangles the query
    // must not leave somebody holding a working code and no box to put it in.
    return parts.length === 0 ? `#/${route.name}` : `#/${route.name}?${parts.join("&")}`;
  }
  if (route.name === "terms") return "#/terms";
  if (route.name === "privacy") return "#/privacy";
  if (route.name === "download") return `#/download${query}`;
  if (route.name === "ai") return `#/ai${query}`;
  if (route.name === "admin") return `#/admin${query}`;
  if (route.name === "profile") return `#/profile${query}`;
  if (route.name === "account") return `#/account${query}`;
  if (route.name === "settings") return `#/settings${query}`;
  if (route.name === "setup") return `#/setup${query}`;
  if (route.name === "launchpad") return `#/launchpad${query}`;
  if (route.name === "requests") return `#/requests${query}`;
  if (route.name === "todo") return `#/todo${query}`;
  // The board keeps its tab: hrefFor({ ...route, profile }) is how the profile
  // switch rebuilds the URL, and it used to drop ?tab= on the way.
  if (route.tab !== undefined) return `#/${query}${query === "" ? "?" : "&"}tab=${encodeURIComponent(route.tab)}`;
  return `#/${query}`;
}

export function navigate(route: Route): void {
  const target = hrefFor(route);
  if (window.location.hash === target) return;
  window.location.hash = target;
}

/**
 * Rewrite the current URL to carry a profile, without adding a history entry.
 *
 * `replaceState` rather than assigning the hash: resolving the default profile on
 * first load is not a navigation the reader made, and leaving it in the history
 * means their Back button returns them to a URL that resolves to the same page.
 */
export function replaceProfileInUrl(route: Route, profile: string): void {
  const target = hrefFor({ ...route, profile });
  if (window.location.hash === target) return;
  window.history.replaceState(null, "", target);
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = (): void => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    // `replaceState` fires no event, so a profile written into the URL during the
    // first render would leave this hook holding the pre-rewrite route. Re-reading
    // on mount closes that window.
    onChange();
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return route;
}

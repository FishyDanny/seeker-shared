// The active profile, shared with any component that talks to the API.
//
// A context rather than props: JobTable needs the slug for its status PATCH and
// its resume links, and threading it down would put a profile prop on components
// that have no other reason to know about profiles.

import { createContext, useContext } from "react";
import { hrefFor, type Route } from "./router";

export const ProfileContext = createContext<string>("danny");

export function useProfile(): string {
  return useContext(ProfileContext);
}

/**
 * Build a link that keeps the reader on the profile they are looking at.
 *
 * Every internal link has to carry the slug now that the URL is where the
 * profile lives, and a link that forgets it does not fail — it silently opens
 * somebody else's job search. Routing that through one hook means a new link
 * cannot omit it by being written without thinking about profiles at all, which
 * is exactly how the first version of this lost it.
 */
export function useHref(): (route: Omit<Route, "profile">) => string {
  const profile = useProfile();
  return (route) => hrefFor({ ...route, profile });
}

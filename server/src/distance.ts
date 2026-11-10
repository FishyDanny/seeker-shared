// How far a role is from home: "St Leonards, Sydney NSW (12 km)".
//
// Home is the `- Location:` line in the profile's USER.md, read rather than
// stored anywhere else, so moving house is one edit in one place. A role's
// place is the suburb its ad names, looked up in `geo/nsw-localities.json`, the
// centre of every NSW suburb and locality from the ABS 2021 Suburbs and
// Localities (scripts/build-nsw-localities.mjs builds it, CC BY 4.0).
//
// The distance is a straight line between two suburb centres, rounded to the
// kilometre. It is not a commute, and the label says "km", never "min".
//
// ## A region is not a place
//
// "Sydney NSW", "NSW" and "Greater Sydney" name an area some 70 km across. A
// distance measured from its centre would print "9 km" for a role that could
// be in Penrith, and a number reads as a fact. So a location that names only a
// region gets no distance at all, and neither does a suburb this table cannot
// place without a guess (a name two NSW localities share, with nothing in the
// ad to say which). "Sydney CBD" names a place, and is measured.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface Place {
  /** The locality's name as the ABS records it, e.g. "St Leonards (NSW)". */
  name: string;
  lat: number;
  lon: number;
}

interface LocalityFile {
  localities: [string, number, number][];
}

interface Candidate extends Place {
  /** What the ABS put in brackets to tell same-named localities apart: "NSW", "Sydney - NSW". */
  hint: string;
}

const SYDNEY_CBD = { lat: -33.8687, lon: 151.2097 };

/** Areas, not places. Matched against a whole segment of the location string. */
const REGION =
  /^(?:nsw|new south wales|sydney|greater sydney|sydney region|sydney metro(?:politan)?(?: area)?|sydney nsw|all sydney(?: areas?)?|australia|au|remote|work from home|wfh|hybrid|anywhere|various|multiple locations?|metro|regional nsw|sydney - .*)$/i;

/** Another state named on its own: the role is not in NSW. */
const OTHER_STATE = /\b(?:vic|victoria|qld|queensland|wa|western australia|sa|south australia|tas|tasmania|act|nt|northern territory|new zealand|nz)\b/i;

let index: Map<string, Candidate[]> | null = null;

function normalise(name: string): string {
  return name
    .toLowerCase()
    .replace(/\bsaint\b/g, "st")
    .replace(/\bmt\b\.?/g, "mount")
    .replace(/[.'’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function localities(): Map<string, Candidate[]> {
  if (index !== null) return index;
  const path = fileURLToPath(new URL("./geo/nsw-localities.json", import.meta.url));
  const file = JSON.parse(readFileSync(path, "utf8")) as LocalityFile;
  const map = new Map<string, Candidate[]>();
  for (const [name, lat, lon] of file.localities) {
    const bracket = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(name);
    const base = bracket === null ? name : bracket[1];
    const hint = bracket === null ? "" : bracket[2];
    const key = normalise(base);
    const list = map.get(key) ?? [];
    list.push({ name, lat, lon, hint });
    map.set(key, list);
  }
  index = map;
  return map;
}

/** Great-circle distance in kilometres. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/**
 * The first segment of a location string, with the state and postcode taken
 * off: "North Sydney NSW" -> "North Sydney", "Ashfield, NSW 2131" -> "Ashfield".
 */
function firstSegment(location: string): { head: string; rest: string } {
  // "Sydney CBD Area / VIC CBD Melbourne Area": the first listed place.
  const first = location.split(/\s+\/\s+|;|\|/)[0];
  // "(Hybrid)", "(Remote)".
  const cleaned = first.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const parts = cleaned.split(/\s*,\s*|\s+-\s+/).filter((p) => p !== "");
  const head = (parts[0] ?? "")
    .replace(/\b\d{4}\b/g, "")
    .replace(/\s+(?:nsw|new south wales)\s*$/i, "")
    .trim();
  return { head, rest: parts.slice(1).join(", ") };
}

/**
 * Where a location string says the role is, or null when it names only a
 * region, another state, or a suburb that cannot be placed without a guess.
 */
export function placeOf(location: string | undefined | null): Place | null {
  if (typeof location !== "string" || location.trim() === "") return null;
  const { head, rest } = firstSegment(location);
  if (head === "") return null;

  // The CBD is a place, and the ABS's "Sydney" locality is the CBD.
  if (/^(?:sydney\s+)?(?:cbd|city)(?:\s+area)?$|^sydney\s+(?:cbd|city)(?:\s+area)?$/i.test(head)) {
    return { name: "Sydney", lat: SYDNEY_CBD.lat, lon: SYDNEY_CBD.lon };
  }
  if (REGION.test(head)) return null;
  // The state is read from what follows the suburb, never from the suburb's own
  // name: a suburb may be called Victoria-something.
  if (new RegExp(`^${OTHER_STATE.source}$`, "i").test(head)) return null;
  if (OTHER_STATE.test(rest) && !/\bnsw\b|new south wales/i.test(rest)) return null;

  const key = normalise(head);
  const candidates = localities().get(LANDMARKS[key] ?? key);
  if (candidates === undefined || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // Two NSW localities share the name. The ABS brackets each with its local
  // government area; the ad's own words may name one of them.
  const said = normalise(rest);
  const named = candidates.filter((c) => {
    const area = normalise(c.hint.replace(/\s*-\s*nsw$/i, ""));
    return area !== "" && area !== "nsw" && said.includes(area);
  });
  if (named.length === 1) return named[0];
  // An ad that says Sydney means the one in Sydney: the nearest to the CBD,
  // provided it is in Greater Sydney at all.
  if (/\bsydney\b/i.test(rest)) {
    const nearest = [...candidates].sort((a, b) => distanceKm(a, SYDNEY_CBD) - distanceKm(b, SYDNEY_CBD))[0];
    if (distanceKm(nearest, SYDNEY_CBD) <= 80) return nearest;
  }
  // "Silverwater NSW": no region given. Placed only when exactly one of the
  // namesakes is in Greater Sydney, which is where the boards are searched.
  if (rest === "" || /^(?:nsw|new south wales)?$/i.test(normalise(rest))) {
    const near = candidates.filter((c) => distanceKm(c, SYDNEY_CBD) <= 60);
    if (near.length === 1) return near[0];
  }
  return null;
}

/**
 * Places an ad names that are not suburbs, mapped to the suburb they are in.
 * Only ones the board has actually carried.
 */
const LANDMARKS: Record<string, string> = {
  "sydney international airport": "mascot",
  "sydney domestic airport": "mascot",
  "sydney airport": "mascot",
  "darling harbour": "sydney",
  "garden island": "potts point",
  "macarthur square": "campbelltown",
  "blacktown westpoint": "blacktown",
  avalon: "avalon beach",
};

/** Home, from USER.md's `- Location:` bullet, or null when it names no placeable suburb. */
export function homeFrom(sotText: string): Place | null {
  const match = /^\s*-\s*\**Location\**:\s*(.+)$/im.exec(sotText);
  if (match === null) return null;
  const value = match[1].replace(/\*/g, "").trim();
  if (/\[[A-Z_]+\]/.test(value)) return null;
  return placeOf(value);
}

/** The distance a role's location is from home, in whole kilometres, or undefined when either end is unknown. */
export function distanceFromHome(home: Place | null, location: string | undefined | null): number | undefined {
  if (home === null) return undefined;
  const place = placeOf(location);
  if (place === null) return undefined;
  return Math.round(distanceKm(home, place));
}

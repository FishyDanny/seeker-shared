// "St Leonards, Sydney NSW (10 km)": how far a role is from home.
//
// Every location below is a string the board actually carried for one profile
// on 14 October 2026. A region gets no distance, because a number measured from
// the middle of Greater Sydney reads as a fact about a role that could be
// anywhere in it.

import { distanceFromHome, homeFrom, placeOf } from "../src/distance.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` - ${extra}` : ""}`);
  }
}

const home = homeFrom("## Operator Profile\n\n- Location: Ashfield, NSW 2131, Australia\n- Street address: elsewhere\n");
check("home is read from the Location line", home !== null && home.name === "Ashfield (NSW)", JSON.stringify(home));

const WITHIN: Array<[string, number, number]> = [
  // location, expected km, tolerance
  ["St Leonards, Sydney NSW", 10, 2],
  ["Sydney CBD NSW", 8, 2],
  ["Sydney CBD Area", 8, 2],
  ["North Sydney, Sydney NSW", 10, 2],
  ["Parramatta, Sydney NSW", 14, 2],
  ["Macquarie Park, Sydney NSW (Hybrid)", 12, 2],
  ["Kensington, Sydney NSW", 9, 2],
  ["North Sydney NSW", 10, 2],
  ["Sydney CBD Area / VIC CBD Melbourne Area", 8, 2],
  ["Bankstown, Sydney NSW", 9, 2],
  ["Penrith, Sydney NSW", 43, 3],
];
for (const [location, expected, tolerance] of WITHIN) {
  const km = distanceFromHome(home, location);
  check(
    `${location}: about ${expected} km`,
    km !== undefined && Math.abs(km - expected) <= tolerance,
    String(km),
  );
}

const NO_DISTANCE = [
  "Sydney NSW",
  "Sydney NSW (Hybrid)",
  "Sydney, New South Wales, Australia",
  "SYDNEY, NSW - Sydney - City & Inner West",
  "NSW",
  "Sydney, NSW,AU, AU",
  "Melbourne VIC",
  "Richmond, Melbourne VIC",
  "Remote",
  "",
];
for (const location of NO_DISTANCE) {
  check(`"${location}": no distance`, distanceFromHome(home, location) === undefined, String(distanceFromHome(home, location)));
}

check(
  "a name two NSW localities share is placed by the region the ad names",
  placeOf("The Rocks, Sydney NSW")?.name === "The Rocks (Sydney - NSW)",
  JSON.stringify(placeOf("The Rocks, Sydney NSW")),
);
check("Saint is read as St", placeOf("Saint Leonards, Sydney NSW")?.name === "St Leonards (NSW)");
check("no home means no distance", distanceFromHome(null, "St Leonards, Sydney NSW") === undefined);
check("a placeholder home is no home", homeFrom("- Location: [LOCATION]") === null);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

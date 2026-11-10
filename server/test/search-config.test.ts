// Turning "what jobs do you want" into a pre-filter, and back.
//
// The pre-filter allowlist is a regular expression. Nobody who is not a
// programmer will write one, so the app takes words and builds it — and the
// building is where this can go wrong silently.
//
// A keyword containing a regex metacharacter is the whole risk. "C++" unescaped
// becomes `\b(C++)\b`, which is a different pattern and may not even compile;
// "senior (lead)" unescaped changes the group structure. Either way the board
// fills with the wrong roles or none, and both look like the board working.

import {
  escapeKeyword,
  keywordsFrom,
  patternFrom,
} from "../src/search-config.js";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

console.log("\nWords in, pre-filter out\n");

// --- the round trip -----------------------------------------------------------
{
  const BS = String.fromCharCode(92);
  const words = ["engineer", "developer", "analyst"];
  const pattern = patternFrom(words);
  check(
    // Open at the end, on purpose. A trailing boundary made "graphic design"
    // fail to match "Graphic Designer", which is the title that person is
    // looking for; the same shape makes "engineer" miss "Engineering Manager".
    "words become an alternation, each anchored at its start",
    pattern === "(" + [BS + "bengineer", BS + "bdeveloper", BS + "banalyst"].join("|") + ")",
    pattern,
  );
  // The leading boundary is what keeps a word out of the middle of an unrelated
  // one, and it is still doing that.
  check(
    "and the start anchor still keeps a word out of the middle of another",
    !new RegExp(pattern, "i").test("Bioengineer") &&
      new RegExp(pattern, "i").test("Engineering Manager"),
    pattern,
  );
  check("and the words themselves are what is recorded", JSON.stringify(keywordsFrom(words)) === JSON.stringify(words));
  check("the pattern is a valid regex", (() => { try { new RegExp(pattern, "i"); return true; } catch { return false; } })());
}

// --- metacharacters, which is the point ---------------------------------------
{
  for (const word of ["C++", "B.Eng", "senior (lead)", "a|b", "back-end*", "$100k", "[graduate]"]) {
    const pattern = patternFrom([word]);
    let compiles = true;
    try {
      new RegExp(pattern, "i");
    } catch {
      compiles = false;
    }
    check(`"${word}" still produces a valid pattern`, compiles, pattern);
    check(
      `and "${word}" matches itself literally`,
      compiles && new RegExp(pattern, "i").test(`a ${word} role`),
      pattern,
    );
  }
}

// --- and does not match something it should not -------------------------------
//
// The failure an unescaped keyword produces is a pattern that matches far more
// than asked for. `.` unescaped matches any character, so "B.Eng" would match
// "BXEng" — and a board quietly full of near-misses reads as the filter being
// generous rather than broken.
{
  const pattern = patternFrom(["B.Eng"]);
  check(
    "a full stop in a keyword is a full stop, not any character",
    !new RegExp(pattern, "i").test("a BXEng role"),
    pattern,
  );
}

// --- escaping is the only transformation --------------------------------------
{
  check("an ordinary word is untouched", escapeKeyword("engineer") === "engineer");
  check("a dot is escaped", escapeKeyword("node.js") === "node\\.js", escapeKeyword("node.js"));
  check("a plus is escaped", escapeKeyword("c++") === "c\\+\\+", escapeKeyword("c++"));
}

// --- an empty list is refused -------------------------------------------------
//
// Not "no preference". An empty allowlist matches every job on every board, and
// a person who cleared the field would get a board full of roles in other
// disciplines and no reason to connect the two.
{
  let threw = false;
  try {
    patternFrom([]);
  } catch {
    threw = true;
  }
  check("an empty keyword list is refused rather than matching everything", threw);
  let threwOnBlank = false;
  try {
    patternFrom(["   ", ""]);
  } catch {
    threwOnBlank = true;
  }
  check("and so is a list of blanks", threwOnBlank);
}

// --- a hand-written pattern is left alone -------------------------------------
//
// danny's allowlist is sixty hand-written terms. Rewriting it from whatever a
// parser could make of it would silently narrow somebody's search, so a profile
// with no recorded words is shown read-only instead.
{
  check("a hand-written allowlist has no recorded words", keywordsFrom(undefined) === null);
  check("nor does an empty array", keywordsFrom([]) === null);
  check("nor a string", keywordsFrom("engineer, developer") === null);
  check("nor an array of blanks", keywordsFrom(["  ", ""]) === null);
  // The presence half: without it, a keywordsFrom returning null for everything
  // would satisfy every line above and nothing else.
  check(
    "but recorded words do come back",
    JSON.stringify(keywordsFrom(["engineer", "analyst"])) === JSON.stringify(["engineer", "analyst"]),
  );
}

// --- tracks -------------------------------------------------------------------
//
// A profile may look for more than one kind of work. Three failures here would
// be silent, and each is a whole discipline that stops being searched for with
// no symptom but an emptier board:
//
//   - a profile with no tracks resolving to ZERO searches rather than one
//   - a track dropped for being malformed instead of refused
//   - a hand-written allowlist rewritten into whatever the form could express
{
  const { tracksOf, trackQuery } = await import("../../pipeline/src/profile.js");

  const bare = {
    label: "x",
    seek: { enabled: true, classification: "ict", extraClassifications: [], location: "", maxPages: 1 },
    jora: { enabled: false, query: "", location: "", maxPages: 1 },
    workforce: { enabled: false, occupationCodes: [], locationFilter: ".", includeLinkOuts: false, pageSize: 20, maxPages: 1 },
    workable: { enabled: false, location: "", query: "", locationFilter: ".", maxPages: 1 },
    prefilter: { discipline: "software engineering", titleAllowlist: "\\b(engineer)\\b" },
  };

  // The compatibility guarantee, and the one that must never regress: a profile
  // written before tracks existed runs exactly one search, not zero.
  const implied = tracksOf(bare);
  check("a profile with no tracks still has one", implied.length === 1, String(implied.length));
  check("built from its own prefilter", implied[0]?.titleAllowlist === bare.prefilter.titleAllowlist);
  check("and labelled with its discipline", implied[0]?.label === "software engineering");

  // Same for the shapes a UI might write.
  check("an empty array is the same as none", tracksOf({ ...bare, tracks: [] }).length === 1);
  check(
    "and so is an array of unusable entries",
    tracksOf({ ...bare, tracks: [{ id: "", label: "x", titleAllowlist: "" }] }).length === 1,
  );

  // The presence half. Without it every line above is satisfied by a tracksOf
  // that ignores `tracks` entirely and always returns the prefilter -- which is
  // a two-discipline profile silently searching for one.
  const two = tracksOf({
    ...bare,
    tracks: [
      { id: "software", label: "Software", titleAllowlist: "\\b(engineer)\\b" },
      { id: "actuarial", label: "Actuarial", titleAllowlist: "\\b(actuar\\w*)\\b" },
    ],
  });
  check("declared tracks are used", two.length === 2, String(two.length));
  check("in the order declared", two[0]?.id === "software" && two[1]?.id === "actuarial");

  // A track with no query of its own searches what the board already searches,
  // rather than searching for nothing.
  check(
    "a track with no query falls back to the board's",
    trackQuery({ id: "a", label: "A", titleAllowlist: "x" }, "jora", "software engineer") ===
      "software engineer",
  );
  check(
    "and its own query wins where it has one",
    trackQuery(
      { id: "a", label: "A", titleAllowlist: "x", jora: { query: "actuarial" } },
      "jora",
      "software engineer",
    ) === "actuarial",
  );
  check(
    "a blank query is not a query",
    trackQuery(
      { id: "a", label: "A", titleAllowlist: "x", jora: { query: "   " } },
      "jora",
      "software engineer",
    ) === "software engineer",
  );
}

// --- reading tracks out of a file -----------------------------------------------
{
  const { readSearch, writeSearch } = await import("../src/search-config.js");
  void readSearch;
  void writeSearch;
  // Exercised through the round trip in the pipeline's own tests rather than
  // here: this suite has no profile directory, and standing one up to assert
  // JSON shape would test the fixture. What IS asserted here is the part with
  // no filesystem in it, above.
  check("readSearch and writeSearch are exported", typeof readSearch === "function" && typeof writeSearch === "function");
}

// --- the titles people actually post ---------------------------------------
//
// Walking the live install as a graphic designer: the words "graphic design"
// became /(\\bgraphic design\\b)/, 155 ads were found and 154 rejected. The
// closing boundary means the phrase does not match "Graphic Designer" -- there
// is no word boundary between "design" and "er" -- so the single most likely
// title for the person who typed it was filtered out.
{
  const { patternFrom } = await import("../src/search-config.js");
  const p = new RegExp(patternFrom(["graphic design"]), "i");
  check("the field somebody typed matches the job title they are looking for", p.test("Graphic Designer"));
  check("and the plain phrase still matches", p.test("Signage - Graphic Design & All Rounder"));
  check("and a half of it that titles are written with", p.test("Junior Designer"));

  // The presence assertion the other way. A pattern that matched everything
  // would pass all three lines above and would fill the board with other
  // people's disciplines -- which is the failure an allowlist exists for, and
  // is worse than too few because nothing about it looks wrong.
  check("while a role in another field is still rejected", !p.test("Registered Nurse"));
  check("and so is one that shares no words with it", !p.test("Warehouse Storeperson"));

  // Short words stay inside their phrase. "it" would otherwise match the "it"
  // in a hundred unrelated titles.
  const short = new RegExp(patternFrom(["it support"]), "i");
  check("a two-letter word is not matched on its own", !short.test("Legal Counsel"));
  check("but its phrase still is", short.test("IT Support Officer"));
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;

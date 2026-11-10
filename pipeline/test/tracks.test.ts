// Tracks, and the one thing about them that cannot be checked by types.
//
// A track's allowlist decides which advertisements a whole discipline sees. Get
// it wrong in one direction and a field silently stops appearing on the board;
// get it wrong in the other and every retail banking role in the country lands
// in the scoring queue. Neither failure raises anything.
//
// ## Why the allowlists are asserted against real titles
//
// The actuarial list was first written as industry nouns -- `insur\w*`,
// `bank\w*`, `financ\w*`, `credit`, `risk` -- and looked fine. Measured against
// titles that genuinely appear in SEEK's banking-financial-services and
// insurance-superannuation classifications, it claimed ten of fifteen roles that
// have nothing to do with actuarial work: Personal Banker, Credit Officer,
// Financial Planner, Claims Consultant, Wealth Adviser.
//
// It was invisible on the corpus then on disk, because every ad there was ICT
// and the software track matched first. It would have become visible as a
// scoring bill the first night SEEK swept those two classifications.
//
// The rule it now follows is the one the software list already did: **every
// alternative names a function somebody performs, never an industry they perform
// it in.** `insurance` is an industry. `underwriting` is a function.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tracksOf, trackQuery, type SearchConfig } from "../src/profile.js";
import { PROFILES_DIR } from "../src/paths.js";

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

console.log("\nSearch tracks\n");

// --- the fallback, which is the compatibility guarantee ------------------------
//
// A profile with no tracks must resolve to ONE search, never zero. Zero would be
// a scraper loop that runs no times and a pre-filter that matches nothing, and
// both look exactly like a week with no jobs advertised.
{
  const bare = {
    label: "x",
    seek: {
      enabled: true,
      classification: "ict",
      extraClassifications: [],
      location: "",
      maxPages: 1,
    },
    jora: { enabled: false, query: "", location: "", maxPages: 1 },
    workforce: {
      enabled: false,
      occupationCodes: [],
      locationFilter: ".",
      includeLinkOuts: false,
      pageSize: 20,
      maxPages: 1,
    },
    workable: { enabled: false, location: "", query: "", locationFilter: ".", maxPages: 1 },
    prefilter: { discipline: "software engineering", titleAllowlist: "\\b(engineer)\\b" },
  } satisfies SearchConfig;

  check("no tracks means one track, not none", tracksOf(bare).length === 1);
  check("empty array means one track too", tracksOf({ ...bare, tracks: [] }).length === 1);
  check(
    "and it is built from the profile's own prefilter",
    tracksOf(bare)[0]?.titleAllowlist === bare.prefilter.titleAllowlist,
  );
  // The presence half. Without it, a tracksOf that ignored `tracks` entirely
  // would satisfy every line above while silently running one search on a
  // two-discipline profile.
  check(
    "declared tracks are actually used",
    tracksOf({
      ...bare,
      tracks: [
        { id: "a", label: "A", titleAllowlist: "\\b(engineer)\\b" },
        { id: "b", label: "B", titleAllowlist: "\\b(actuary)\\b" },
      ],
    }).length === 2,
  );
  check(
    "a track with no query of its own searches what the board searches",
    trackQuery({ id: "a", label: "A", titleAllowlist: "x" }, "jora", "software engineer") ===
      "software engineer",
  );
}

// --- every real profile's allowlists compile and claim something ---------------
//
// Compiled here rather than trusted: a pattern that throws stops a run loudly,
// but `\b(back-end*)\b` compiles perfectly and matches nothing, and a track that
// matches nothing is a discipline that quietly stops being searched for.
{
  const slugs = ["danny", "friend"];
  for (const slug of slugs) {
    let search: SearchConfig;
    try {
      search = JSON.parse(
        await readFile(join(PROFILES_DIR, slug, "search.json"), "utf8"),
      ) as SearchConfig;
    } catch {
      console.log(`  SKIP  ${slug} (no search.json on this machine)`);
      continue;
    }

    for (const track of tracksOf(search)) {
      let re: RegExp | null = null;
      try {
        re = new RegExp(track.titleAllowlist, "i");
      } catch (err) {
        check(`${slug}/${track.id}: allowlist compiles`, false, String(err));
        continue;
      }
      check(`${slug}/${track.id}: allowlist compiles`, true);
      // A pattern that matches nothing at all is the silent failure. Testing
      // against its own label is crude and is enough to catch an allowlist that
      // has been emptied or broken.
      //
      // Two multi-word titles sit beside the bare words because a track can be
      // deliberately made of phrases only: danny's insurance-finance list names
      // "claims officer" and "graduate program" and no bare noun, since bare
      // "insurance" let in sales and broker roles. That is narrow, not vacuous. The
      // last two are for the local-work track added the same week (retail,
      // hospitality, warehouse), whose words none of the others share.
      check(
        `${slug}/${track.id}: is not vacuous`,
        ["engineer", "analyst", "actuary", "marketing", "developer", "manager", "designer", "claims officer", "graduate program", "retail assistant", "warehouse storeperson"].some(
          (word) => re?.test(word) ?? false,
        ),
        track.titleAllowlist.slice(0, 60),
      );
    }
  }
}

// --- danny's actuarial track, measured --------------------------------------
//
// The specific list that was wrong, kept as a regression: these titles are the
// ones the first version claimed, and every one of them is a role an actuarial
// graduate is not applying for.
{
  let search: SearchConfig | null = null;
  try {
    search = JSON.parse(
      await readFile(join(PROFILES_DIR, "danny", "search.json"), "utf8"),
    ) as SearchConfig;
  } catch {
    console.log("  SKIP  danny's actuarial measurements (no search.json on this machine)");
  }

  const actuarial = (search?.tracks ?? []).find((t) => t.id === "actuarial");
  if (actuarial === undefined) {
    console.log("  SKIP  danny has no actuarial track on this machine");
  } else {
    const re = new RegExp(actuarial.titleAllowlist, "i");

    const WANTED = [
      "Actuarial Analyst",
      "Graduate Actuary",
      "Pricing Actuary",
      "Capital Modelling Analyst",
      "Reserving Analyst",
      "Quantitative Analyst",
      // "Data Scientist, Insurance" is deliberately NOT here. It is claimed by
      // the software track, which carries `data` and `scientist`, so it is still
      // found and scored -- it is only labelled differently. Data science sits
      // in both disciplines and on this profile the software track is the better
      // home for it; the alternative was a board reading "Actuarial & finance"
      // over Data Scientist (LLM).
      "Superannuation Analyst",
      "Investment Analyst",
      "Financial Analyst",
      "Risk Modelling Analyst",
      "Graduate Statistician",
      "Portfolio Analyst",
    ];
    // Roles that genuinely sit in the two classifications this track sweeps and
    // are not actuarial work. Advice, sales, service and compliance.
    const NOISE = [
      "Personal Banker",
      "Branch Manager",
      "Credit Officer",
      "Financial Planner",
      "Mortgage Broker",
      "Claims Consultant",
      "Insurance Sales Consultant",
      "Collections Officer",
      "Relationship Manager, Business Banking",
      "Risk & Compliance Manager",
      "Financial Crime Analyst",
      "Paraplanner",
      "Wealth Adviser",
      "Insurance Broker",
      // Software roles the list claimed at one point, once `actuarial` was
      // declared first. `data scien*` and a bare `invest*` were the cause, and
      // both are shared with the software track -- which is the better home for
      // them on this profile. The badge read "Actuarial & finance" over Data
      // Scientist (LLM), which is not wrong enough to break anything and is
      // exactly wrong enough to stop being trusted.
      "Data Scientist (LLM)",
      "Senior Data Scientist - AI Technical Solutions",
      "Senior Salesforce CRM Administrator - Investment Banking",
      "Data Scientist",
    ];

    const missed = WANTED.filter((t) => !re.test(t));
    check("the actuarial track claims every actuarial title", missed.length === 0, missed.join(", "));

    const claimed = NOISE.filter((t) => re.test(t));
    // Not zero-tolerance. The pre-filter is deliberately recall-oriented and a
    // wasted evaluation is cheaper than an application never seen -- but ten of
    // fifteen was a queue full of retail banking, which is what this bounds.
    check(
      "and does not claim the finance roles that are not actuarial work",
      claimed.length <= 2,
      `${claimed.length}: ${claimed.join(", ")}`,
    );

    // The two tracks must not be the same list. If they were, every ad would be
    // labelled with whichever came first and the badge would say nothing.
    const software = (search?.tracks ?? []).find((t) => t.id === "software");
    check(
      "the two tracks are different searches",
      software !== undefined && software.titleAllowlist !== actuarial.titleAllowlist,
    );
    // Order decides a tie, so the more specific track has to be declared first.
    //
    // The software list carries `graduate`, `intern` and `trainee`, because that
    // is how graduate software roles are found. So "Graduate Actuary" matches it
    // -- and if software were declared first, an actuarial graduate role would
    // be badged Software engineering on the board.
    //
    // The actuarial list carries no seniority words at all, so putting it first
    // is correct in both directions: it claims only genuinely actuarial titles,
    // and everything else falls through to software.
    const order = (search?.tracks ?? []).map((x) => x.id);
    check(
      "the more specific track is declared first",
      order.indexOf("actuarial") < order.indexOf("software"),
      order.join(" then "),
    );
    const first = (title: string): string | undefined =>
      (search?.tracks ?? []).find((x) => new RegExp(x.titleAllowlist, "i").test(title))?.id;
    check("so a graduate actuarial role is labelled actuarial", first("Graduate Actuary") === "actuarial", String(first("Graduate Actuary")));
    check("and a graduate software role is still labelled software", first("Graduate Software Engineer") === "software", String(first("Graduate Software Engineer")));
  }
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exitCode = failed === 0 ? 0 : 1;

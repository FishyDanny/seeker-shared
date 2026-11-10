// The JSON-LD tier, against markup real publishers actually serve.
//
// Every case here came from a page on the open web rather than from imagination,
// which is the rule `docs/checks.md` and CLAUDE.md both state for an adapter: one
// written against a schema nobody checked returns nothing, and nothing is
// indistinguishable from an employer who is not hiring.

import { findJobPostingNodes, postingsFromHtml } from "../src/extract/jobposting.js";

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

const POSTING = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "JobPosting",
  title: "Staff Software Engineer",
  description: "<p>Join the team.</p>",
  hiringOrganization: { "@type": "Organization", name: "Canva" },
  jobLocation: {
    "@type": "Place",
    address: { "@type": "PostalAddress", addressLocality: "Sydney", addressCountry: "Australia" },
  },
  url: "https://example.test/jobs/1",
});

console.log("\nJSON-LD JobPosting extraction\n");

// --- the plain form ---------------------------------------------------------
check(
  "a plain application/ld+json block is read",
  findJobPostingNodes(`<script type="application/ld+json">${POSTING}</script>`).length === 1,
);

// --- the entity-encoded form ------------------------------------------------
// canva.com/careers/jobs/ serves exactly this: a templating layer escaped the
// `+`, which is valid and which the old pattern did not match. Every posting on
// that page was invisible, and the extractor reported zero — the same answer it
// gives for a company that is not hiring.
for (const encoded of ["&#x2B;", "&#x2b;", "&#43;"]) {
  check(
    `application/ld${encoded}json is read as the same type`,
    findJobPostingNodes(`<script type="application/ld${encoded}json">${POSTING}</script>`).length === 1,
    encoded,
  );
}

check(
  "and the whole posting survives the encoded form",
  (() => {
    const [posting] = postingsFromHtml(
      `<script type="application/ld&#x2B;json">${POSTING}</script>`,
      "https://example.test/careers",
    );
    return (
      posting !== undefined &&
      posting.title === "Staff Software Engineer" &&
      posting.company === "Canva" &&
      (posting.location ?? "").includes("Sydney") &&
      (posting.body ?? "").includes("Join the team")
    );
  })(),
);

// --- what must still NOT match ----------------------------------------------
// The point of the pattern is that it names one media type. Widening it to
// "anything with ld and json in it" would start reading blocks that are not
// JSON-LD at all, and a body read out of the wrong block is worse than no body.
check(
  "a different media type is not read",
  findJobPostingNodes(`<script type="application/json">${POSTING}</script>`).length === 0,
);
check(
  "and neither is a bare script tag",
  findJobPostingNodes(`<script>${POSTING}</script>`).length === 0,
);

// --- the empty case, first ---------------------------------------------------
check("a page with no JSON-LD yields nothing", findJobPostingNodes("<html></html>").length === 0);
check(
  "a malformed block does not take the valid one beside it down",
  findJobPostingNodes(
    `<script type="application/ld+json">{ not json ,}</script>` +
      `<script type="application/ld+json">${POSTING}</script>`,
  ).length === 1,
);

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);

// UNSW Connect's page store and the ads written from it.
//
// The page below is built from two real listings served by
// `unswconnect.unsw.edu.au/careers` on 12 October 2026 -- every key the reader
// uses, every nesting level and every value shape as the server rendered it.
// Two things were changed: the bodies are shortened (still over the floor),
// and the email-apply listing's address is replaced with an example one, so no
// real inbox sits in a test. The store is written the way the server writes it:
// a JavaScript literal with bare `undefined`, `/` escapes, and a second
// assignment after it on the same script.

import { campusPageFrom, extractCampusState, hasClosed, listingFacts } from "../src/extract/campus.js";
import { adFromListing, applyUrlOf, careersUrl, MIN_BODY_CHARS } from "../src/unsw-connect.js";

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

const SWIPE_BODY =
  "<p>About swipejobs:</p>\\n<p>swipejobs operates a leading data-driven, AI-native job exchange in the United States and the United Kingdom.</p>" +
  "<p>The Role:</p><p>We are seeking high-potential graduates to join our AI Graduate Program. A unique opportunity that blends executive exposure, business strategy, and hands-on AI development.</p>" +
  "<ul><li>Collaborate with the CEO, COO, Executive Director, and CTO to deliver high-impact business and technology initiatives</li>" +
  "<li>Assist in designing, building, and improving AI-driven features across the swipejobs platform</li>" +
  "<li>Train, test, and evaluate machine learning models to enhance system performance and accuracy</li></ul>" +
  "<p>The phrase undefined appears inside this string and must survive, as must a \\\"quoted\\\" word.</p>";

const CORE_BODY =
  "<p><strong>About CoreData</strong></p><p>CoreData is looking for a talented university student studying Economics, Commerce, Business Analytics, Data Science, or a related field to join us as part of the data team.</p>" +
  "<p>You will clean and analyse survey data, build tables and charts for client reports, and work alongside senior analysts on research projects across financial services.</p>" +
  "<p>To apply, send a resume and a short cover letter explaining your interest in research and data.</p>";

const STORE =
  `{"router":{"location":{"pathname":"\\u002Fcareers","state":undefined}},` +
  `"careers":{"fetching":false,"result":[{"length":3,"data":["79c832cf-42c3-4fa1-a96e-c27c2a38c954","c0de0000-0000-0000-0000-000000000001","not-in-entities"]}],"headers":{"count":214}},` +
  `"entities":{"campaigns":{` +
  `"79c832cf-42c3-4fa1-a96e-c27c2a38c954":{"id":"79c832cf-42c3-4fa1-a96e-c27c2a38c954",` +
  `"url":"https:\\u002F\\u002Funswconnect.unsw.edu.au\\u002Fapi\\u002Fcampaigns\\u002Fswipejobs-ai-graduate-program\\u002F",` +
  `"front_end_url":"https:\\u002F\\u002Funswconnect.unsw.edu.au\\u002Fcampaign\\u002Fswipejobs-ai-graduate-program",` +
  `"content":{"banner":null,"body":"${SWIPE_BODY}"},"customer_organization":"dab88ad1-4323-4208-8a9a-eb51b9c564de",` +
  `"locations":["New South Wales (Australia)","North Sydney (Australia)","Sydney (Australia)"],` +
  `"description":"Kickstart your career in AI with our fast-growing team.",` +
  `"graduation_dates":{"start":"2026-01-01","end":"2027-12-31"},` +
  `"interval":{"start":"2026-04-10T08:00:00+10:00","end":"2029-05-10T23:59:00+10:00"},` +
  `"campaign_timezone":undefined,"target_mode":"url","target_url":"https:\\u002F\\u002Fwww.swipejobs.com\\u002Fcareers","target_email":"",` +
  `"title":"AI Graduate Program","work_rights":[{"name":"Australian Citizen","slug":"au-australian-citizen"},{"name":"Australian Permanent Resident","slug":"au-australian-permanent-resident"}],` +
  `"job_time":"full-time","job_type":{"name":"Graduate Jobs","slug":"graduate-jobs"},"state":"published"},` +
  `"c0de0000-0000-0000-0000-000000000001":{"id":"c0de0000-0000-0000-0000-000000000001",` +
  `"front_end_url":"https:\\u002F\\u002Funswconnect.unsw.edu.au\\u002Fcampaign\\u002Fcoredata-pty-ltd-data-analyst-internship-2",` +
  `"content":{"banner":null,"body":"${CORE_BODY}"},"customer_organization":"9eaeaefe-385d-4366-b0b5-82b97842c7a3",` +
  `"locations":["New South Wales (Australia)","Sydney (Australia)"],"description":"",` +
  `"graduation_dates":{"start":"2026-01-01","end":"2028-12-31"},` +
  `"interval":{"start":"2026-09-01T00:00:00+10:00","end":"2026-11-10T23:59:00+11:00"},` +
  `"target_mode":"email","target_url":"","target_email":"careers@example.com.au",` +
  `"title":"Data Analyst (Internship)","work_rights":[{"name":"Australian Citizen"},{"name":"New Zealand Citizen"}],` +
  `"job_time":"casual","job_type":{"name":"Internships","slug":"internships"},"state":"published"}},` +
  `"employers":{"dab88ad1-4323-4208-8a9a-eb51b9c564de":{"name":"swipejobs","slug":"swipejobs-au-unsw"},` +
  `"9eaeaefe-385d-4366-b0b5-82b97842c7a3":{"name":"CoreData Pty Ltd","slug":"coredata-pty-ltd-au-unsw"}}}}`;

const PAGE =
  `<html><head><title> </title></head><body><div id="root"></div>` +
  `<script>window.__CAMPUS_STATE__=${STORE};window.__CAMPUS_LANG__="en-gb";</script>` +
  `<script>window.__CAMPUS_WORDS__={"a":1}</script></body></html>`;

// --- the store -------------------------------------------------------------

const state = extractCampusState(PAGE);
check("the store is found and parsed despite bare undefined", state !== null);
check("a page with no store reads as null, not as an empty store", extractCampusState("<html></html>") === null);
let threw = false;
try {
  extractCampusState(`<script>window.__CAMPUS_STATE__={"a":[1,2</script>`);
} catch {
  threw = true;
}
check("a store that will not parse throws rather than reading as empty", threw);

const page = campusPageFrom(state ?? null);
check("the reported count is read", page.count === 214, String(page.count));
check("both listings with entities are read, in order", page.listings.map((l) => l.title).join("|") === "AI Graduate Program|Data Analyst (Internship)");
check("an id with no entity is reported as missing, not dropped silently", page.missing.join(",") === "not-in-entities");

const [swipe, core] = page.listings;
check("the employer name comes from the employer entity", swipe.company === "swipejobs" && core.company === "CoreData Pty Ltd");
check("escaped slashes decode into the page url", swipe.pageUrl === "https://unswconnect.unsw.edu.au/campaign/swipejobs-ai-graduate-program");
check("text that says undefined inside a string survives", swipe.bodyHtml.includes("The phrase undefined appears"));
check("an escaped quote inside a string survives", swipe.bodyHtml.includes('"quoted"'));
check("a link target is read as a link", swipe.applyBy === "url" && swipe.applyTarget === "https://www.swipejobs.com/careers");
check("an email target is read as an email", core.applyBy === "email" && core.applyTarget === "careers@example.com.au");

// --- facts block -----------------------------------------------------------

const facts = listingFacts(core);
check("the facts block states the graduation window", facts.includes("Open to graduates finishing between 2026-01-01 and 2028-12-31"));
check("and the work rights", facts.includes("Work rights accepted: Australian Citizen, New Zealand Citizen"));
check(
  "and nothing that has a field of its own, which would cost the duplicate rule",
  !facts.includes("Job type") && !facts.includes("close") && !facts.includes("careers@example.com.au"),
);
check(
  "a listing stating neither adds no block at all",
  listingFacts({ ...core, graduationWindow: null, workRights: [] }) === "",
);

// --- ads -------------------------------------------------------------------

const now = new Date("2026-10-12T00:00:00+11:00");
const written = adFromListing(swipe, now);
check("a live, named listing with a full body is written", "ad" in written);
if ("ad" in written) {
  const ad = written.ad;
  check("its source is unsw-connect", ad.source === "unsw-connect");
  check("its url is the public listing page, never the API", ad.url === swipe.pageUrl && !ad.url.includes("/api/"));
  check("its body is the ad followed by the facts block", ad.body.startsWith("About swipejobs") && ad.body.includes("As listed on the careers portal:"));
  check("it carries the closing date", ad.closes_at === "Closes 2029-05-10");
  check("and the job type as employment type", ad.employment_type === "Graduate Jobs, full-time");
  check("and is recorded as handing off", ad.apply_mode === "link-out");
  check("to the employer's own link", ad.apply_url === "https://www.swipejobs.com/careers");
  check("which is not repeated in the body", !ad.body.includes("swipejobs.com/careers"));
  check("its id follows the shared scheme", ad.id.startsWith("swipejobs-ai-graduate-program-"));
}

check("an email application is recorded as a mailto link", applyUrlOf(core) === "mailto:careers@example.com.au");
check(
  "a link target that is not http(s) is never recorded",
  applyUrlOf({ ...swipe, applyTarget: "javascript:alert(1)" }) === undefined,
);
check(
  "nor an email target that is not one address",
  applyUrlOf({ ...core, applyTarget: "a@example.com, b@example.com" }) === undefined,
);

const closedNow = new Date("2026-11-11T00:00:00+11:00");
check("a listing past its closing date is closed", hasClosed(core, closedNow) && !hasClosed(core, now));
const closed = adFromListing(core, closedNow);
check("and is not written", "skip" in closed && closed.skip === "closed");

const thin = adFromListing({ ...swipe, bodyHtml: "<p>Apply now for our graduate program.</p>" }, now);
check(`a body under ${MIN_BODY_CHARS} characters is a mention and is not written`, "skip" in thin && thin.skip === "thin");

const unnamed = adFromListing({ ...swipe, company: "" }, now);
check("a listing with no employer is not written", "skip" in unnamed && unnamed.skip === "unnamed");

const draft = adFromListing({ ...swipe, state: "draft" }, now);
check("an unpublished listing is not written", "skip" in draft && draft.skip === "not-published");

// --- the address it reads --------------------------------------------------

const url = careersUrl({ country: "AU", region: "new-south-wales", disciplines: ["computer-science", "statistics"] }, 100);
check(
  "the careers address repeats disciplines and pages by offset",
  url === "https://unswconnect.unsw.edu.au/careers?country=AU&disciplines=computer-science&disciplines=statistics&region=new-south-wales&limit=100&offset=100",
  url,
);
check("it never reads the API", !url.includes("/api/"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

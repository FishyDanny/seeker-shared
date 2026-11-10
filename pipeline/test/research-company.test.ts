// What an employer says about itself is read, never guessed.
//
// Added 12 October 2026. The about-us text comes from the ad; the employer's
// site only from a link the ad printed whose host carries the company's name;
// nothing on a private network is fetched; and the writer is never offered a
// figure, because the letter door would refuse it.

import {
  aboutFromAd,
  aboutTheEmployer,
  distinctiveTokens,
  employerSiteFromAd,
  isPrivateAddress,
  researchFileName,
  researchForWriter,
  siteSentences,
  type CompanyResearch,
} from "../src/research-company.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const ad = [
  "Graduate Software Engineer",
  "",
  "About us",
  "Partech builds point-of-sale software used by restaurants around the world. We care about reliable systems and small teams that own their work.",
  "",
  "Key Responsibilities",
  "You will write and test TypeScript services.",
  "Diagnose and resolve integration issues for clients.",
  "",
  "Apply at https://www.partech.com/careers or email careers@partech.com. See also https://www.seek.com.au/companies/partech.",
].join("\n");

const about = aboutFromAd(ad, "Partech, Inc.");
check("the about-us passage is read", about.some((s) => s.startsWith("Partech builds point-of-sale software")), JSON.stringify(about));
check("it stops at the next heading", !about.some((s) => s.includes("TypeScript services")), JSON.stringify(about));

const noHeading = "We are a family-owned logistics business that has served Sydney for decades. You will pick and pack orders. Our mission is to deliver on time, every time.";
const voiced = aboutFromAd(noHeading, "Wattle Freight");
check("without a heading, the employer's own voice is read", voiced.length === 2, JSON.stringify(voiced));
check("a sentence about the candidate is not", !voiced.some((s) => s.includes("You will")), JSON.stringify(voiced));

check("the employer's own linked site is found", employerSiteFromAd(ad, "Partech, Inc.") === "https://www.partech.com/");
check(
  "a site whose host does not carry the company's name is not",
  employerSiteFromAd("Learn more at https://www.example.org/about", "Partech, Inc.") === null,
);
check(
  "a job board's page about the company is not its site",
  employerSiteFromAd("See https://www.seek.com.au/companies/partech", "Partech, Inc.") === null,
);
check("a name of only generic words identifies nobody", distinctiveTokens("Australian Services Group Pty Ltd").length === 0);
check(
  "so no site is taken for it",
  employerSiteFromAd("Visit https://australianservicesgroup.com.au", "Australian Services Group Pty Ltd") === null,
);

check("a LAN address is private", isPrivateAddress("192.168.1.50") && isPrivateAddress("10.0.0.1") && isPrivateAddress("172.20.1.1"));
check("loopback, link-local and Tailscale are private", isPrivateAddress("127.0.0.1") && isPrivateAddress("169.254.1.1") && isPrivateAddress("100.101.102.103"));
check("IPv6 local and mapped addresses are private", isPrivateAddress("::1") && isPrivateAddress("fd00::1") && isPrivateAddress("::ffff:192.168.0.1"));
check("a public address is not", !isPrivateAddress("104.16.0.1") && !isPrivateAddress("2606:4700::1"));

const html =
  '<html><head><meta name="description" content="Partech helps restaurants run faster with modern point-of-sale software."></head>' +
  "<body><nav><p>Home About Careers</p></nav><p>We build tools for the people behind the counter, and we ship every week.</p>" +
  "<p>This site uses cookies to improve your browsing experience on our pages.</p><script>var x = 1;</script></body></html>";
const site = siteSentences(html, "Partech, Inc.");
check("the meta description is read", site.some((s) => s.startsWith("Partech helps restaurants")), JSON.stringify(site));
check("a paragraph in the employer's voice is read", site.some((s) => s.startsWith("We build tools")), JSON.stringify(site));
check("a cookie notice is not", !site.some((s) => /cookies/.test(s)), JSON.stringify(site));

const research: CompanyResearch = {
  company: "Partech",
  key: "partech",
  researched_at: "",
  sources: [],
  snippets: [
    { text: "Partech was founded in 1998 and employs 1,200 people.", source: "", kind: "ad" },
    { text: "We care about reliable systems and small teams that own their work.", source: "", kind: "ad" },
  ],
};
const forWriter = researchForWriter(research);
check("the writer is not offered a figure", forWriter.length === 1 && !/\d/.test(forWriter.join(" ")), JSON.stringify(forWriter));
check("the file name is the ledger key made safe", researchFileName("Partech, Inc.") === "partech.json", researchFileName("Partech, Inc."));
check("a name that is all punctuation still has a file", researchFileName("!!!") === "unknown.json" || researchFileName("!!!").endsWith(".json"));

// Measured on the Pi on 12 October 2026: half of what the about passages
// yielded was boilerplate. These are the sentences that came back.
const kept = [
  "ASIC regulates corporations, markets, financial services and consumer credit and monitors and promotes market integrity.",
  "Brighte is building the platform to enable and accelerate the energy transition by making it affordable, easy, and less risky to buy and sell energy equipment.",
  "We're proud to be Australia's largest independent CPAP supplier, aiming to give high-quality care to all Australians suffering from sleep apnea.",
];
const dropped = [
  "ASIC is an equal opportunity employer seeking people who want to make a difference.",
  "We are committed to building a diverse, equitable and inclusive workforce, and offer equal opportunities, fairness, and respect to all.",
  "We have an exciting part-time opportunity for a motivated and experienced Retail Sales Assistant to join our Penrith store.",
  "Working Hours: Monday to Wednesday, 9:00am-5:00pm, and every Saturday, 9:00am-2:00pm.",
  "Ready to Start Your Next Adventure?",
  "We will beat any accredited Australian supplier by 5%",
];
check("a sentence about what the employer does is kept", kept.every(aboutTheEmployer), kept.filter((s) => !aboutTheEmployer(s)).join(" | "));
check("boilerplate, calls to apply, hours and offers are dropped", dropped.every((s) => !aboutTheEmployer(s)), dropped.filter(aboutTheEmployer).join(" | "));

if (failures > 0) {
  console.error(`research-company: ${String(failures)} failed`);
  process.exit(1);
}
console.log("research-company: all passed");

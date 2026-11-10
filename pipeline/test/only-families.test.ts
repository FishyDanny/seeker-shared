// The autopilot sends only the fields Danny chose, and stops nothing it was not asked to.
//
// Added 13 October 2026: actuarial, computer-science, data and finance roles
// only. A title's family decides; a title in no family falls back to the search
// track that found it; no setting sends every field, as before.

import { FAMILY_WORK, inChosenFields, namesChosenWork } from "../src/apply/autopilot.js";
import { coerceProfile } from "../src/apply/policy.js";
import { classifyRole, type RoleFamilyId } from "../src/role-families.js";

let failures = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

const chosen = { minScoreOtherLevels: null, preferEarlyCareer: false, onlyFamilies: ["software", "data", "insurance", "finance"], onlyTracks: ["software", "data", "actuarial", "insurance-finance"] };
const fam = (title: string): string | null => classifyRole(title, "", "").family?.id ?? null;

check("a software role is sent", inChosenFields(fam("Junior Software Engineer"), null, chosen));
check("an actuarial graduate role is sent", inChosenFields(fam("2027 KPMG Graduate Program – Actuarial - Rolling Intake"), null, chosen));
check("a graduate accountant is sent", inChosenFields(fam("Graduate Accountant"), null, chosen));
check("a data role is sent", inChosenFields(fam("Junior Data Analyst / Scientist"), null, chosen));
check("a retail role is not", !inChosenFields(fam("Retail Sales Assistant"), "software", chosen));
check("a pick packer is not, whichever track found it", !inChosenFields(fam("Retail Team Member - Pick Packer"), "software", chosen));
check("an unplaced title found by the actuarial track is sent", inChosenFields(fam("Performance Analyst"), "actuarial", chosen, "Performance Analyst"), String(fam("Performance Analyst")));
check("a pricing analyst is placed now, and sent", inChosenFields(fam("Pricing Analyst"), "actuarial", chosen), String(fam("Pricing Analyst")));
check("an unplaced title found by the white-collar track is not", !inChosenFields(fam("Account Service Associate"), "white-collar", chosen));
check("an unplaced title with no track is not", !inChosenFields(null, null, chosen));
check("no setting sends every field", inChosenFields("operations", null, { minScoreOtherLevels: null, preferEarlyCareer: false }));

// 16 October 2026: what leaked through a software track between 13 and 15
// October is a sales or client role now, and is sent only once the policy
// lists "client" -- which Danny chose to do.
const leaked = [
  "Graduate Recruitment Consultant",
  "Recruitment Consultant | Sales & Career Development",
  "Recruitment Resourcer / Junior Consultant: Healthcare",
  "Internal Sales",
  "Customer Service & Helpdesk Coordinator Trainee",
];
for (const title of leaked) {
  check(`"${title}" is not sent on a software track without "client"`, !inChosenFields(fam(title), "software", chosen, title), String(fam(title)));
  check(`"${title}" is sent once the policy lists "client"`, inChosenFields(fam(title), "software", { ...chosen, onlyFamilies: [...chosen.onlyFamilies, "client"] }, title));
}
check("retail floor sales stay out with client chosen", !inChosenFields(fam("Retail Sales Assistant"), "software", { ...chosen, onlyFamilies: [...chosen.onlyFamilies, "client"] }));

// A title in no family that names floor work is not sent on its track.
for (const title of ["Chef de Partie - The International", "Venue Host - The International - Martin Place", "Field Forklift Mechanic/Service Technician", "Production Support/Factory Hand"]) {
  check(`"${title}" is not sent on a software track`, fam(title) === null && !inChosenFields(null, "software", chosen, title), String(fam(title)));
}
// Hospitality and floor work joined operations on 28 October 2026: sent once the
// policy lists operations, and not before.
for (const title of ["Barista", "Kitchen Hand", "Casual Cashier", "Forklift Driver"]) {
  check(`"${title}" is sent once the policy lists "operations"`, inChosenFields(fam(title), "software", { ...chosen, onlyFamilies: [...chosen.onlyFamilies, "operations"] }, title));
  check(`"${title}" is not sent without it`, !inChosenFields(fam(title), "software", chosen, title));
}
// An industry word is not floor work, and a technical title never is.
for (const title of ["Product Manager Retail- Deposits", "Restaurant Infrastructure Platform Owner", "IT Business Solutions Manager Sydney | Retail Fashion", "Warehouse Systems Analyst"]) {
  check(`"${title}" is still sent on its track`, inChosenFields(fam(title), "software", chosen, title), String(fam(title)));
}

// 18 October 2026: a title in no family fell back to its track alone, and five
// such titles were read on the software track that day (an administrator, an HR
// coordinator, a graduate consultant, a product coordinator, a graduate
// programme). A family-less title is now admitted only when it names work of a
// family the policy chose.
for (const title of ["Administrator", "Studio Administrator", "Shipping Administrator", "HR Administrator",
  "HR Coordinator", "Graduate Consultant", "Product Coordinator", "Office Trainee", "Graduate Program",
  "Digital Marketing Coordinator", "Food Bank Coordinator"]) {
  check(`"${title}" is not admitted on a software track`, fam(title) === null && !inChosenFields(null, "software", chosen, title), String(fam(title)));
}
for (const title of ["Technology Graduate Program", "Graduate Analyst", "AI Graduate Program",
  "Capital Markets Graduate", "Graduate Risk Program", "Performance Analyst"]) {
  check(`"${title}" names chosen work and is admitted`, fam(title) === null && inChosenFields(null, "software", chosen, title), String(fam(title)));
}
check("work of a family not chosen admits nothing", !namesChosenWork("Technology Graduate Program", ["insurance"]));
check("the IT acronym names software work", namesChosenWork("IT Support Graduate", ["software"]));
check("a lower-case it does not", !namesChosenWork("Make it happen Graduate Program", ["software"]));
check("the IT acronym needs software chosen", !namesChosenWork("IT Support Graduate", ["insurance"]));
check("no family chosen names nothing", !namesChosenWork("Technology Graduate Program", []));
check("the work patterns are title-only and cover the four chosen families", ["software", "data", "finance", "insurance"].every((id) => FAMILY_WORK[id as RoleFamilyId] instanceof RegExp));

// 22 October 2026: two family-less titles reached the autopilot's candidate list
// scored 80 on 21 October. A data centre technician and a retail claims
// administrator name no chosen work, but the bare words "data" and "claims" were
// read as data and insurance work. The data matcher in role-families.ts already
// excludes data entry and data centre; the field gate now reads them the same way.
for (const title of ["Data Centre Technician - Trainee Program (Australia)", "Data Center Technician",
  "Retail Claims Administrator", "Warranty Claims Administrator"]) {
  check(`"${title}" names no chosen work`, fam(title) === null && !inChosenFields(null, "software", chosen, title), String(fam(title)));
}
// classifyRole already places a data entry officer in operations, which the policy
// does not list; the gate there is the family, and the title check below covers
// the phrase itself.
check("\"Data Entry Officer\" is not sent", !inChosenFields(fam("Data Entry Officer"), "software", chosen, "Data Entry Officer"), String(fam("Data Entry Officer")));
// A second, genuine data word or an insurer's own claims work still admits the title.
check("an insurer's claims administrator is admitted", inChosenFields(fam("Claims Administrator"), "insurance-finance", chosen, "Claims Administrator"), String(fam("Claims Administrator")));
check("a graduate data program is admitted", inChosenFields(fam("Graduate Data Program"), "software", chosen, "Graduate Data Program"), String(fam("Graduate Data Program")));
check("a data centre data analyst is admitted", inChosenFields(fam("Data Centre Data Analyst"), "software", chosen, "Data Centre Data Analyst"), String(fam("Data Centre Data Analyst")));
check("an insurance graduate program is admitted", inChosenFields(fam("2027 Insurance Graduate Program"), "insurance-finance", chosen, "2027 Insurance Graduate Program"), String(fam("2027 Insurance Graduate Program")));
// The narrowing is by phrase and by family: data entry says nothing about data,
// and the word "claims" is only unread where retail or warranty sits before it.
check("data entry names no data work", !namesChosenWork("Data Entry Officer", ["data"]));
check("data centre names no data work", !namesChosenWork("Data Centre Technician", ["data"]));
check("retail claims names no insurance work", !namesChosenWork("Retail Claims Administrator", ["insurance"]));
check("insurance claims still names insurance work", namesChosenWork("Retail Insurance Claims Administrator", ["insurance"]));
check("a retail claims title is still read for the other families", namesChosenWork("Retail Claims Data Analyst", ["data"]));
// The existing "a graduate accountant is sent" check stays true: inChosenFields
// still places it in finance. otherDiscipline is what now skips it.

const coerced = coerceProfile({ onlyFamilies: ["software", "data"], onlyTracks: ["software"] });
check("the policy reads the families", coerced.onlyFamilies.join() === "software,data", coerced.onlyFamilies.join());
check("a policy listing client loads it", coerceProfile({ onlyFamilies: ["insurance", "finance", "data", "software", "client"] }).onlyFamilies.at(-1) === "client");
check("and the tracks", coerced.onlyTracks.join() === "software");
check("absent means empty, which sends everything", coerceProfile({}).onlyFamilies.length === 0 && coerceProfile({}).onlyTracks.length === 0);

if (failures > 0) {
  console.error(`only-families: ${String(failures)} failed`);
  process.exit(1);
}
console.log("only-families: all passed");

// The discipline filter Danny asked for on 1 October 2026, against titles that
// went out on 30 September 2026 and the exception he stated: keep a role whose
// ad asks for technical skills or problem solving and does not require a degree
// he does not hold.

import { otherDiscipline } from "../src/apply/autopilot.js";

let failures = 0;
function check(name: string, ok: boolean): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

check("soil technician is skipped", otherDiscipline("Trainee & Experienced Soil Technicians", "Field testing of soils."));
check(
  "HAZMAT consultant needing a science degree is skipped",
  otherDiscipline("Graduate / Junior HAZMAT Consultant", "Problem-solving. Degree in environmental science or chemistry required."),
);
check("an environmental DATA analyst is kept", !otherDiscipline("Graduate Environmental Data Analyst", "Python and SQL."));
check(
  "a mechanical role asking for problem solving from any STEM degree is kept",
  !otherDiscipline("Graduate Mechanical Engineer", "Problem-solving and Excel skills. Any STEM degree considered."),
);
check("a software role is never touched", !otherDiscipline("Junior Software Engineer", ""));
check("an analyst role is never touched", !otherDiscipline("Graduate Analyst", ""));

// 18 October 2026: two accountant roles went through because the ad asked for
// Excel and analytical skills, and the exception for technical skills read
// that as enough. Accounting is another discipline whatever the ad asks for.
check("a graduate accountant is another discipline", otherDiscipline("Graduate Accountant", "Strong Excel and analytical skills."));
check("a systems accountant is too", otherDiscipline("Systems Accountant", "problem-solving, Python"));
check("insolvency is", otherDiscipline("Insolvency Graduate", "analytical skills"));
check("an account manager is not", !otherDiscipline("Account Manager", ""));

// 4 November 2026: office work in another discipline's setting is office work.
check("a veterinary hospital's operations administrator is kept", !otherDiscipline("Operations Administrator (Veterinary)", "Rostering and supplier invoices."));
check("a dental receptionist is kept", !otherDiscipline("Dental Receptionist", ""));
check("a veterinary nurse is still skipped", otherDiscipline("Veterinary Nurse", "Animal care."));
check("an accounts administrator is still accounting", otherDiscipline("Accounting Administrator", ""));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");

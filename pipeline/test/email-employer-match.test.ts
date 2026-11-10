// Employer names are matched in mail as whole words. On 2 October 2026 "link"
// (TP-Link) was found inside "LinkedIn" and "west" (West Recruitment) inside
// "Westpac", filing LinkedIn notifications and a Westpac graduate-programme
// rejection against applications to other employers.

import { containsWord } from "../src/mail-text.js";

let failures = 0;
function check(name: string, ok: boolean): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

check("\"link\" is not inside \"linkedin\"", !containsWord("kush patel on linkedin", "link"));
check("\"west\" is not inside \"westpac\"", !containsWord("thank you for your application with westpac", "west"));
check("a whole word is found", containsWord("your application with west recruitment", "west"));
check("at the start and end", containsWord("labourpower", "labourpower"));
check("beside punctuation", containsWord("re: tp-link - interview", "link"));
check("a later whole occurrence after an embedded one", containsWord("linkedin and link", "link"));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");

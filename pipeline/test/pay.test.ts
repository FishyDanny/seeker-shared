// The pay floor's reader, against salary lines as SEEK ads write them.
//
// A wrong "too low" here drops a role Danny would have taken, silently, before it
// is ever scored. So every case that cannot be read with confidence must come
// back null (unknown, kept), never a guess.

import { annualPayRange, hourlyOrCasual, maxHourlyPay, paidByTheHour } from "../src/pay.js";

let failures = 0;
function check(name: string, actual: number | null, expected: number | null): void {
  const ok = actual === null || expected === null ? actual === expected : Math.abs(actual - expected) < 0.01;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${String(actual)}, wanted ${String(expected)}`}`);
}

console.log("hourly");
check("a single hourly rate", maxHourlyPay("$28 per hour"), 28);
check("a range takes its top", maxHourlyPay("$28 - $32 per hour"), 32);
check("p/h shorthand", maxHourlyPay("$35 p/h + super"), 35);
check("a super percentage is not pay", maxHourlyPay("$29.50 per hour + 11.5% super"), 29.5);

console.log("annual");
check("a salary range", maxHourlyPay("$70,000 - $80,000 per annum"), 80000 / 1976);
check("k shorthand", maxHourlyPay("$55k - $60k + super"), 60000 / 1976);
check("a salary with no unit words is still a salary", maxHourlyPay("$95,000"), 95000 / 1976);

console.log("daily");
check("a day rate", maxHourlyPay("$400 per day"), 400 / 7.6);

console.log("monthly and foreign");
check("a monthly salary is annualised", maxHourlyPay("$9,000 – $10,000 per month"), 120000 / 1976);
check("dotted p.h.", maxHourlyPay("$39.99 p.h."), 39.99);
check("a day rate written pd", maxHourlyPay("$400pd inclusive of super"), 400 / 7.6);
check("a foreign currency is not read", maxHourlyPay("23 USD per hour (USD)"), null);

console.log("unknown stays unknown");
check("nothing stated", maxHourlyPay(undefined), null);
check("no figure", maxHourlyPay("Competitive salary + bonus"), null);
check("a bare small figure with no unit", maxHourlyPay("$35"), null);
check("a year is not pay", maxHourlyPay("Graduate program 2027"), null);

// The annual reader for the salary question. Every string is a salary_range
// a raw ad on the Pi carried on 16 October 2026. A wrong read here answers a
// salary question with a figure the ad never offered, so anything unclear is
// null and the recorded expectation stands.
console.log("annual pay, as ads state it");
function annual(name: string, salary: string, expected: string | null): void {
  const read = annualPayRange(salary);
  const got = read === null ? null : `${read.low}-${read.high} ${read.figure}`;
  const ok = got === expected;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` — got ${String(got)}, wanted ${String(expected)}`}`);
}
annual("a range per year", "$70,000 – $75,000 per year", "70000-75000 $70,000 – $75,000");
annual("a single figure", "$65,000 per year", "65000-65000 $65,000");
annual("k shorthand with super", "$55k - $65k + Super", "55000-65000 $55k - $65k");
annual("no unit words, SEEK's band", "$80,001 - $100,000", "80001-100000 $80,001 - $100,000");
annual("cents, written by a government ad", "Salary: $59,314.84 to $72,660.64, plus 12% super", "59314.84-72660.64 $59,314.84 to $72,660.64");
annual("a super rate is not a figure", "Annual salary is $70,561 + 12% super", "70561-70561 $70,561");
annual("a grade number is not a figure", "Salary: HEW level 1 $63,646-$66,176, plus super &", "63646-66176 $63,646-$66,176");
annual("AUD written out", "AUD 55,000 - AUD 70,000 - yearly", "55000-70000 55,000 - AUD 70,000");
annual("a stray k on a full figure", "$133348.0k - $146945.0k p.a.", "133348-146945 $133348.0k - $146945.0k");
annual("from a range is still a range", "Base Salary from $76,102 – $81,685 per year", "76102-81685 $76,102 – $81,685");
annual("hourly is not annual", "$35 – $40 per hour", null);
annual("a day rate is not annual", "$900 - $1k p.d.", null);
annual("monthly is not annual", "$8,000 – $10,000 per month", null);
annual("commission makes it unclear", "$72,000 per year + super + uncapped commission", null);
annual("so does on-target earnings", "OTE $65,000 – $75,000 per year", null);
annual("an open top is no top", "Base + Uncapped Incentives - AVG earnings $70k+", null);
annual("a floor is no top", "From $74,692 + 12% super", null);
annual("a salary plus a bonus is not a range", "$65,000 + bonus up to $26k + super", null);
annual("an allowance is not the salary", "+$15K Car + Super + Bonus", null);
annual("a foreign currency is not read", "$46,667 – $70,000 per year (USD)", null);
annual("nothing stated", "Competitive", null);
annual("a zero range", "$0 - $0", null);

// 18 October 2026: whether an ad is paid by the hour, or is casual, is read so
// the autopilot can hold such an ad outside the fields Danny chose. Casual
// comes from the title and a structured employment type only: SEEK raw ads
// carry no employment type, and reading prose would be a guess.
function flag(name: string, ok: boolean, extra = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || extra === "" ? "" : ` -- ${extra}`}`);
}

console.log("paid by the hour");
flag("an hourly range is hourly", paidByTheHour("$27 – $32 per hour"));
flag("AUD 42 per hour is hourly", paidByTheHour("AUD 42 per hour"));
flag("p/h shorthand is hourly", paidByTheHour("$35 p/h + super"));
flag("a day rate is paid by the period too", paidByTheHour("$400 per day"));
flag("an annual salary is not", !paidByTheHour("$75,000 – $85,000 + super"));
flag("a per annum package is not", !paidByTheHour("$70,000 - $80,000 per annum"));
flag("a foreign currency is left unread", !paidByTheHour("23 USD per hour (USD)"));
flag("nothing stated is not hourly", !paidByTheHour(undefined) && !paidByTheHour("") && !paidByTheHour("   "));
flag("competitive is not hourly", !paidByTheHour("Competitive salary + bonus"));

console.log("hourly or casual");
const casualTitle = hourlyOrCasual({ job_title: "Christmas Casual - Campbelltown", salary_range: undefined });
flag("a casual title is casual", casualTitle === "casual: the title says so", String(casualTitle));
flag("a permanent annual role is neither", hourlyOrCasual({ job_title: "Graduate Analyst", salary_range: "$80k" }) === null);
const hourly = hourlyOrCasual({ job_title: "Graduate Analyst", salary_range: "$27 – $32 per hour" });
flag("an hourly range names the figure", hourly === "pays by the hour: $27 – $32 per hour", String(hourly));
const typed = hourlyOrCasual({ job_title: "Customer Support Officer", salary_range: undefined, employment_type: "Casual" });
flag("a structured employment type of casual is casual", typed === "casual: employment type", String(typed));
flag("full time is not casual", hourlyOrCasual({ job_title: "Customer Support Officer", salary_range: undefined, employment_type: "Full Time" }) === null);
flag("a word containing casual is not casual", hourlyOrCasual({ job_title: "Casualty Claims Assistant", salary_range: undefined }) === null);
flag("pay is reported before the title", (hourlyOrCasual({ job_title: "Casual Cashier", salary_range: "$30 per hour" }) ?? "").startsWith("pays by the hour"));

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall passed");

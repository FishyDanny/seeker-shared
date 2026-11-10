// The submission ledger's employer and role keys, mirrored from
// `pipeline/src/apply/ledger.ts`.
//
// The hand-over list leaves out any role the ledger already records, and the
// ledger is keyed on these normalised forms rather than on an ad id, because a
// repost mints a new id. Two implementations that disagree about "Acme Pty Ltd"
// would offer a role for sending that was already sent -- so the copies are
// compared in `server/test/ledger-keys-drift.test.ts` rather than trusted.

const TITLE_TAIL = /\s*[-–—|(\[]\s*(remote|hybrid|on-?site|full[- ]?time|part[- ]?time|contract|permanent|casual|fixed[- ]?term|sydney|melbourne|brisbane|perth|adelaide|canberra|hobart|darwin|nsw|vic|qld|wa|sa|act|nt|tas|australia|anz|apac|\d{2,})\s*[)\]]?\s*$/i;

const COMPANY_NOISE = [
  "pty ltd",
  "pty limited",
  "pty",
  "proprietary limited",
  "limited",
  "ltd",
  "incorporated",
  "inc",
  "llc",
  "plc",
  "group of companies",
  "australia and new zealand",
  "australia new zealand",
  "anz",
  "aust",
  "australia",
  "au",
];

function squash(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function companyKey(company: string): string {
  let key = squash(company);
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of COMPANY_NOISE) {
      if (key.endsWith(` ${suffix}`)) {
        const shortened = key.slice(0, -(suffix.length + 1)).trim();
        if (shortened !== "") {
          key = shortened;
          changed = true;
        }
      }
    }
  }
  return key;
}

export function titleKey(title: string): string {
  let cleaned = title.trim();
  for (let i = 0; i < 3; i += 1) {
    const shortened = cleaned.replace(TITLE_TAIL, "");
    if (shortened === cleaned || shortened.trim() === "") break;
    cleaned = shortened;
  }
  return squash(cleaned);
}

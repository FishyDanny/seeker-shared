// Words in a name that identify nobody.
//
// One list, for every reader that asks whether a name names somebody: the
// employer research's `distinctiveTokens` (research-company.ts), which decides
// whether a site or a sentence is the employer's; `recordNames`
// (guardrail8.ts), which decides whether the quote sentence a why-this-role
// answer carries names something of the applicant's own; and the letter door's
// `namesEmployer` (land/letter-numbers.ts), which never shortens an employer's
// name to words of this list. It lived in research-company.ts until 22 October
// 2026 and moved here unchanged so all read the same words; a second copy is
// what lets them drift.

/** Words in company and project names that identify nobody on their own. */
export const GENERIC_NAME_WORDS: ReadonlySet<string> = new Set([
  "group", "australia", "australian", "services", "service", "solutions", "consulting", "recruitment",
  "partners", "holdings", "global", "international", "company", "limited", "pty", "ltd", "the", "and",
  "of", "inc", "corporation", "corp", "management", "systems", "technologies", "technology", "digital",
  "people", "talent", "careers", "health", "financial", "capital", "national", "new", "south", "wales", "sydney",
]);

/** Whether a word, in any case, is one of `GENERIC_NAME_WORDS`. */
export function isGenericNameWord(word: string): boolean {
  return GENERIC_NAME_WORDS.has(word.toLowerCase());
}

/**
 * Words a name may open with that name no employer by themselves: a place, or a
 * word any number of firms share. A label equal to one of these is never taken
 * for the employer's on that word alone (queensland.com is not Bank of
 * Queensland's, bank.com.au is not National Australia Bank's), and a letter
 * naming "the bank" does not name Bank of Queensland (land/letter-numbers.ts).
 * Moved here from research-company.ts on 22 October 2026 so both read one list.
 */
export const PLACE_OR_COMMON_WORDS: ReadonlySet<string> = new Set([
  // The ruling's own examples (final review A re-review, N11, 22 October 2026).
  "queensland", "pacific", "national", "australia", "bank", "banking", "group", "holdings", "services", "solutions",
  // Places.
  "australian", "victoria", "tasmania", "sydney", "melbourne", "brisbane", "perth", "adelaide", "canberra", "darwin", "hobart",
  "newcastle", "wollongong", "geelong", "cairns", "townsville", "america", "american", "canada", "canadian", "zealand", "england",
  "britain", "british", "london", "york", "singapore", "china", "india", "japan", "korea", "europe", "european", "asia", "asian",
  "africa", "world", "global", "international", "north", "south", "east", "west", "central", "coast", "harbour",
  // Words any number of firms share.
  "insurance", "finance", "financial", "capital", "trust", "fund", "funds", "super", "superannuation", "energy", "power", "water",
  "health", "medical", "care", "education", "university", "college", "school", "property", "properties", "retail", "foods",
  "logistics", "mining", "media", "communications", "telecom", "partners", "consulting", "engineering", "industries", "enterprises",
  "resources", "investments", "securities", "mutual", "general", "life", "first", "united", "commonwealth", "federal", "state", "city",
  "council", "government", "systems", "technologies", "technology", "digital", "software", "data", "cloud", "online", "network",
  "networks", "labs", "studio", "studios", "ventures", "advisory", "recruitment", "staffing", "people", "storage", "freight", "transport",
]);

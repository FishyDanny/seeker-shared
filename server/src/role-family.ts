// Which kind of reader a role's title belongs to, and where that sits in the
// policy's own order -- for the server, which does not import the pipeline.
//
// Mirrors `MATCHERS` and `EARLY_CAREER` in pipeline/src/role-families.ts and `fieldRank` in
// pipeline/src/apply/policy.ts, and server/test/role-family-drift.test.ts holds
// the copies identical. Only the patterns are copied: the guidance written for
// each family stays in the pipeline, where the writer reads it.
//
// Added 16 October 2026 so the hand-over list reads in the order the autopilot
// and the reviewer already do: the best-fit roles are often the ones only the
// person can send, and a list of a thousand sorted by score put them under
// everything.

/**
 * The kinds of reader the pipeline knows, which are also the only names a policy
 * may list in `onlyFamilies`: the settings editor refuses any other, and
 * server/test/role-family-drift.test.ts holds this list to the pipeline's
 * `FAMILIES`. Listed in no particular order; the policy's own order is the
 * reading order, not this one.
 */
export const FAMILY_IDS = ["software", "data", "finance", "insurance", "client", "operations"] as const;

export type RoleFamilyId = (typeof FAMILY_IDS)[number];

// Everything from here to the end of MATCHERS is copied from the pipeline
// verbatim, conditions included; see the header.
export interface Matcher {
  family: RoleFamilyId;
  /** Tested against the title. */
  pattern: RegExp;
  /** The entry is skipped when the title also matches this. */
  unless?: RegExp;
  /** The entry applies only when the title also matches this. */
  when?: RegExp;
  /** The entry applies only when the title and company together match this. */
  employer?: RegExp;
}

/**
 * A sales or service title on a shop floor. Client work and retail floor work
 * are kept apart, so a client title carrying one of these words is operations. "Retail" in
 * banking, lending, payments, insurance or super is a customer segment, not a
 * shop, and an account manager, business developer or broker working in or
 * into retail is still selling ("Key Account Manager - Premium Retail",
 * "In-store Mortgage Broker").
 */
const SHOP_FLOOR =
  /^(?!.*\b(account|business\s+development|brok(er|ers|ing))\b).*\b(retail(?!\s+(bank\w*|lending|credit|payments?|insurance|investors?|super\w*|energy|finance|wealth))|stores?|in[\s-]?store|shop|showroom|boutique|cashier|checkout)\b/i;

/**
 * A support title that is a technology job whatever its customer: "IT
 * Customer Support Analyst", "Customer Support Engineer", "Contact Centre
 * Platform Specialist". Left to the software matchers below.
 */
const TECH_SUPPORT = /\b(it|ict|engineer\w*|platform|developer|systems?)\b/i;

/**
 * Sales, business development, account management, customer and client
 * service, contact centres, broking and recruitment. Recruitment consulting is
 * business-to-business sales and counts as client work. "Sales assistant" and
 * "sales associate" are left out: on SEEK they are shop-floor titles.
 */
const CLIENT =
  /\b(business\s+development|sales\s+development|sdr|bdr|key\s+account|account\s+(executive|manager|management|coordinator|co-ordinator|representative|director)|(inside|internal|outbound|inbound|b2b|tele|telephone|field|channel)\s+sales|sales(\s*(&|and|\/|,)\s*[a-z]+){0,2}\s+(representative|rep|executive|consultant|specialist|coordinator|co-?ordinator|support|administrator|agent|officer|manager|cadet\w*|trainee\w*|graduate|intern\w*|advisor|adviser)|sales\s+cadet\w*|customer\s+(service|services|support|success|experience|care|relations|contact)|(contact|call)\s+cent(re|er)|client\s+(service|services|support|relationship|relations|onboarding|success|care|experience|engagement)|brok(er|ers|ing)|recruit(ment|ing)?\s+(consultant|resourcer|coordinator|co-ordinator|associate|specialist|officer|partner|advisor|adviser|administrator|executive|trainee|graduate|intern)|recruiter|resourcer|talent\s+(consultant|resourcer|coordinator|co-ordinator|sourcer))\b/i;

export const MATCHERS: Matcher[] = [
  {
    family: "insurance",
    pattern:
      /\b(actuar\w*|underwrit\w*|reinsur\w*|claims?\s+(officer|consultant|assessor|analyst|specialist|handler|adviser|advisor|manager|coordinator)|superannuation|pension\w*|reserving|natural\s+perils|catastrophe|cat\s+model\w*|(personal|commercial)\s+lines)\b/i,
  },
  // "Pricing Analyst" is actuarial work at an insurer and commercial pricing at
  // a retailer or a hire company: of the live titles measured, about half were
  // each. So it is insurance only
  // when the title or the employer names an insurer, and finance otherwise.
  // The title and company only, never the body, so every caller places it the
  // same way whether or not it has the ad.
  {
    family: "insurance",
    pattern: /\bpricing\s+(analyst|specialist)\b/i,
    employer: /\b(insur\w*|underwrit\w*|reinsur\w*|actuar\w*|iag|suncorp|allianz|zurich|qbe|tal|aia|hollard|youi|budget\s+direct|munich\s+re|swiss\s+re|hannover\s+re|metlife|aami|nrma\s+insurance|chubb|aig|gallagher)\b/i,
  },
  {
    family: "software",
    pattern:
      /\b(software|(?<!product\s)developer|programmer|full[\s-]?stack|front[\s-]?end|back[\s-]?end|devops|sre|site\s+reliability|web\s+(developer|engineer)|mobile\s+(developer|engineer))\b/i,
  },
  {
    family: "finance",
    pattern:
      /\b(financ(e|ial)\s+(analyst|accountant|controller|planning|adviser|advisor|officer|associate|graduate|analytics|modell?ing)|investment\s+(analyst|associate|banking|banker|research|risk|graduate|analytics)|credit\s+(analyst|risk|officer|assessor)|market\s+risk|risk\s+analyst|quant\w*|trader|trading\s+(analyst|assistant)|treasury|portfolio\s+analyst|equities\s+analyst|fund\s+(accountant|administrator|analyst)|funds?\s+management|accountant|accounting|audit(or|ing)?|valuations?\s+analyst|pricing\s+(analyst|specialist)|m&a|corporate\s+finance|fp&a|economist|econometric\w*|lending\s+(analyst|officer|specialist)|loan\s+(analyst|administration|officer)|financial\s+crime|banking\s+(consultant|analyst|graduate))\b/i,
  },
  {
    family: "data",
    pattern:
      /\b(data(?!\s+(entry|cent(re|er)))|analytics|machine\s+learning|(ai|ml|artificial\s+intelligence)(\s+\w+)?\s+(engineer|scientist|developer|researcher|specialist|consultant|analyst)|scientist|statistic\w*|statistician|business\s+intelligence|bi\s+(analyst|developer)|insights?\s+analyst|reporting\s+analyst|computer\s+vision|nlp)\b/i,
  },
  { family: "client", pattern: CLIENT, unless: new RegExp(`${SHOP_FLOOR.source}|${TECH_SUPPORT.source}`, "i") },
  // The same titles on a shop floor: "Retail Sales Consultant", "Showroom
  // Customer Service".
  { family: "operations", pattern: CLIENT, when: SHOP_FLOOR },
  {
    family: "software",
    pattern:
      /\b((platform|cloud|systems?|network|security|infrastructure|integration|automation|qa|test|solutions?|support|applications?|it|ict|technology)\s+(engineer\w*|administrator|analyst|specialist|developer|architect)|security\s+operations|it\s+support|help\s*desk|service\s+desk|desktop\s+support|tester|test\s+analyst)\b/i,
  },
  // Customer service, contact centres and non-retail sales moved to client on
  // 16 October 2026; what stays is the floor, the warehouse and the office.
  {
    family: "operations",
    pattern:
      /\b((?<!marketing\s|content\s)operations?(\s*(&|and)\s+admin\w*)?\s+(coordinator|assistant|officer|associate|support|analyst|administrator|manager)|logistics|warehouse|storeperson|supply\s+chain|dispatch|inventory|sales\s+(assistant|associate)|retail\s+(assistant|associate|sales|consultant|team\s+member)|store\s+(assistant|manager|team\s+member)|showroom\s+(consultant|assistant|manager)|receptionist|front\s+desk|office\s+(administrator|assistant|coordinator)|(administration|administrative|admin)\s+(officer|assistant|coordinator)|data\s+entry|picker|packer)\b/i,
  },
  // Hospitality and the rest of the floor, added 28 October 2026. See the
  // pipeline's copy for why.
  {
    family: "operations",
    pattern:
      /\b(barista|waiter|waitress|wait\s*staff|bartender|bar\s+attendant|kitchen\s+hand|food\s+(and|&)\s+beverage|f&b|front\s+of\s+house|all[\s-]?rounder|hospitality\s+(attendant|assistant|team\s+member|staff|crew)|crew\s+member|team\s+member|cashier|checkout|merchandiser|forklift\s+(driver|operator)|process\s+worker)\b/i,
  },
];

/** Early-career titles. Copied from the pipeline's `EARLY_CAREER`. */
export const EARLY_CAREER =
  /\b(graduate|grad|junior|jnr|entry[\s-]?level|intern(ship)?s?|trainee(ship)?|cadet(ship)?|apprentice(ship)?|vacationer|summer\s+(associate|analyst|intern))\b/i;

/** `classifyRole(...).earlyCareer`: the title, or a graduate programme named early in the ad. */
export function isEarlyCareer(title: string, body = ""): boolean {
  return EARLY_CAREER.test(title) || /\bgraduate\s+(program|programme|intake)\b/i.test(body.slice(0, 3000));
}

/** The family a title belongs to, or null for a title naming none of them. `classifyRole`'s rule. */
export function familyOf(title: string, company = ""): RoleFamilyId | null {
  return (
    MATCHERS.find(
      (m) =>
        m.pattern.test(title) &&
        !(m.unless?.test(title) ?? false) &&
        (m.when?.test(title) ?? true) &&
        (m.employer?.test(`${title} ${company}`) ?? true),
    )?.family ?? null
  );
}

/**
 * Where a role's field sits in the policy's own order of `onlyFamilies`. A
 * family not listed, or a title in none, ranks after every listed one; with no
 * list every role ranks the same.
 */
export function fieldRank(family: string | null, onlyFamilies: readonly string[]): number {
  const i = family === null ? -1 : onlyFamilies.indexOf(family);
  return i === -1 ? onlyFamilies.length : i;
}

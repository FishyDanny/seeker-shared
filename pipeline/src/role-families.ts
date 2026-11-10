// What a reader in each kind of role looks for first, so a tailored resume and
// letter lead with the evidence that reader weighs rather than with whatever
// block happened to match the most keywords.
//
// ## What this is, and what it must never become
//
// A **family** is a kind of reader: a software hiring manager, an actuarial
// team lead, a graduate recruiter screening four hundred applications. Each one
// says what that reader scans for, in what order the sections should sit, how
// the skills are grouped, and the specific way a document for that reader goes
// wrong.
//
// **Nothing here says anything about any candidate, and nothing may be added
// that does.** This file is shared by every profile on the install, exactly as
// `letter-shapes.ts` and `ai/templates.ts` are, so a sentence about somebody's
// experience written here would be asserted on every document every person
// sends. Guidance narrows *which* recorded evidence to lead with. It never
// supplies evidence, and a family whose ideal evidence a profile lacks produces
// an honest gap, not a reason to stretch a block.
//
// **It does not choose a letter shape.** CLAUDE.md forbids a deterministic shape
// selector, for a reason measured on a real profile. The letter guidance below
// says what a reader in the field weighs; which argument to make is still
// judgement.
//
// **It does not decide section placement.** Guardrail 8 does, per block, and
// `guardrail8.ts` checks it. A family may move EDUCATION above EXPERIENCE; it
// can never move a study block into EXPERIENCE, and nothing here would let it.
//
// ## How a family is chosen
//
// From the ad's title, by the *function* the role performs, before the industry
// it sits in: "Software Engineer, Claims Platform" is a software role at an
// insurer, not an insurance role. The industry is reported separately as
// context, because it changes what to leave out rather than what to lead with.
// A title matching nothing gets no family, and no guidance is better than
// guidance for the wrong reader.

/** The kinds of reader this file knows. */
export type RoleFamilyId = "software" | "data" | "finance" | "insurance" | "client" | "operations";

/** The industries that change what a document should leave out. */
export type IndustryId = "banking-finance" | "insurance" | "government";

export interface RoleFamily {
  id: RoleFamilyId;
  label: string;
  /** Section order, top to bottom, after the name, headline and contact line. */
  sectionOrder: string[];
  /**
   * Titles within the family whose reader weighs coursework first, so EDUCATION
   * moves directly under the summary: an actuarial team reads the exam-relevant
   * courses before the jobs, a claims team does not.
   */
  educationFirstWhen?: RegExp;
  /** What this reader weighs first, in order. */
  lead: string[];
  /** How the SKILLS section is grouped for this reader. */
  skillGroups: string[];
  /** Verbs and nouns this reader scans for. Mirror one only when a block supports it. */
  vocabulary: string[];
  /** The specific way a document for this reader goes wrong. */
  failure: string;
  /** What the letter's evidence paragraphs should put in front of this reader. */
  letter: string;
  /**
   * How long the resume runs for this reader, and how the space is shared
   * between entries: the per-family template Danny asked for on 14 October
   * 2026. Counts and lengths only, never a sentence about anybody; the entries
   * themselves come from the blocks.
   */
  pagePlan: string[];
}

export interface Industry {
  id: IndustryId;
  label: string;
  /** Matched against the title, the company and the first part of the body. */
  pattern: RegExp;
  /** What this kind of employer weighs that others do not. */
  note: string;
}

/** Early-career roles, which change the order and what counts as evidence. */
export const EARLY_CAREER =
  /\b(graduate|grad|junior|jnr|entry[\s-]?level|intern(ship)?s?|trainee(ship)?|cadet(ship)?|apprentice(ship)?|vacationer|summer\s+(associate|analyst|intern))\b/i;

/**
 * Titles that name a programme, an internship or a seasonal intake rather than a
 * job: "2027 Graduate Program – Technology", "Internship with Potential
 * Graduate", "AI Associate Program", "Summer Vacationer". "Program Manager" and
 * "Programme Officer" are jobs and are not matched.
 *
 * Defined here and re-exported by `scoring/resume.ts`, which already imports
 * this file: it decides line 2 of a resume there, and whether a software reader
 * gets a LEADERSHIP section here (`educationFirstOrder`).
 */
export const PROGRAMME_TITLE =
  /\bprogram(?:me)?s?\b(?!\s+(?:manager|officer|coordinator|lead|director|analyst|administrator|assistant|associate|specialist|support|delivery|management|controller|adviser|advisor|consultant|engineer|developer|partner)s?\b)|\b(?:intern(?:ship)?s?|cadet(?:ship)?s?|vacation(?:ers?)?|summer)\b/i;

export const FAMILIES: RoleFamily[] = [
  {
    id: "insurance",
    label: "Insurance & actuarial",
    sectionOrder: ["PROFESSIONAL SUMMARY", "EXPERIENCE", "PROJECTS", "SKILLS", "EDUCATION"],
    educationFirstWhen: /\b(actuar\w*|reserving|pricing\s+analyst|capital\s+model\w*)\b/i,
    lead: [
      "risk, pricing, reserving, mortality or retirement modelling, each with its dataset and evaluation measure exactly as recorded",
      "actuarial and statistics coursework named with its course code, and its result where the record gives one",
      "statistical tooling (R, Python, SQL, Excel) shown inside the work it was used for, not only listed",
      "any paid work, stated plainly, however far from insurance it sits",
    ],
    skillGroups: ["Statistics & modelling", "Programming", "Data & tools", "Actuarial & finance coursework"],
    vocabulary: ["pricing", "risk", "modelled", "estimated", "validated", "regression", "classification", "mortality", "retirement", "claims", "reserving", "regulatory"],
    failure:
      "Implying an exam pass, Actuaries Institute membership or insurance employment the record does not state, " +
      "or describing a student project as pricing work done for an insurer. A student model framed for insurance " +
      "pricing is still a student model, and it is strong evidence written that way.",
    letter:
      "Put the quantitative work first, with its dataset, method and evaluation measure. An actuarial reader " +
      "checks whether the method was sound before whether it was impressive, so name what was compared and " +
      "how it was tested.",
    pagePlan: [
      "Two pages when the record fills them; never pad to reach a second.",
      "EXPERIENCE: every paid role, most recent first. The most recent engineering or analysis role gets three or four bullets on the data, analysis and dashboards it records; a paid role outside this field gets one line: its heading and one bullet. Cloud identity or directory set-up and OCR stay off unless the ad is an IT, software or security role.",
      "PROJECTS: five to eight, the modelling and statistics work first and then the ones the argument for this role turns on, each with one or two bullets that give the dataset, the method and the measure, then its tools.",
      "Coursework that bears on actuarial work is named with its course code inside PROJECTS or in EDUCATION's selected results, never as employment.",
    ],
  },
  {
    id: "finance",
    label: "Finance, banking & investment",
    sectionOrder: ["PROFESSIONAL SUMMARY", "EXPERIENCE", "PROJECTS", "EDUCATION", "SKILLS"],
    lead: [
      "modelling, analysis and forecasting work, with the figures exactly as recorded",
      "finance, economics and statistics coursework named with its course code",
      "spreadsheet and programming tools shown inside the analysis they served",
      "accuracy and control: testing, validation, reconciliation, anything that shows numbers were checked",
    ],
    skillGroups: ["Modelling & analysis", "Tools", "Programming", "Data"],
    vocabulary: ["modelled", "forecast", "analysed", "valued", "reconciled", "reported", "validated", "risk", "returns", "portfolio", "regression", "econometric"],
    failure:
      "Presenting a simulated or paper-trading result as real returns, or a comparison tool as advice. And " +
      "implying a licence, accreditation or designation (CFA, RG146, CA, CPA) the record does not hold: a " +
      "finance reader checks those first and discards the document on a false one.",
    letter:
      "Lead with a piece of quantitative work and what it showed, then the tools. A finance reader wants to " +
      "see judgement about numbers, so say what was checked and how, not only what was built.",
    pagePlan: [
      "Two pages when the record fills them; never pad to reach a second.",
      "EXPERIENCE: every paid role, most recent first. The most recent engineering or analysis role gets three or four bullets led by any client reporting, figures or expense tracking it records; a paid role outside this field gets one line: its heading and one bullet. Cloud identity or directory set-up and OCR stay off unless the ad is an IT, software or security role.",
      "PROJECTS: five to eight, analysis, modelling and forecasting first and then the ones the argument for this role turns on, each with one or two bullets naming what was checked and how, then its tools.",
    ],
  },
  {
    id: "data",
    label: "Data, analytics & machine learning",
    sectionOrder: ["PROFESSIONAL SUMMARY", "EXPERIENCE", "PROJECTS", "SKILLS", "EDUCATION"],
    lead: [
      "each dataset with its size, each model with its evaluation measure, both exactly as recorded",
      "the method and what it was compared against",
      "the decision or product the analysis fed",
      "the data engineering around it: pipelines, databases, dashboards, integrations",
    ],
    skillGroups: ["Languages", "Analysis & machine learning", "Visualisation", "Databases & pipelines"],
    vocabulary: ["modelled", "trained", "evaluated", "classified", "analysed", "visualised", "cleaned", "pipeline", "dashboard", "SQL", "feature", "AUC"],
    failure:
      "Reporting a model without its evaluation measure, or renaming the measure: an AUC is not an accuracy, and " +
      "a reader who knows the difference stops trusting everything else on the page.",
    letter:
      "Lead with one piece of analysis end to end: the data, the method, the measure, the result. A data " +
      "reader trusts a narrow result stated precisely over a broad one stated loosely.",
    pagePlan: [
      "Two pages when the record fills them; never pad to reach a second.",
      "EXPERIENCE: the technical paid roles, most recent first, and the most recent paid role of any kind, which the document check requires. An older paid role outside the field appears only where the example resume for this reader lists one, and then as one line: its heading and one bullet; with no example to follow, leave it off. The most recent technical role gets three or four bullets led by analytics dashboards, data handling and API integrations, ending with a \"- Stack:\" line. Cloud identity or directory set-up and OCR stay off unless the ad is an IT, software or security role.",
      "PROJECTS: five to eight, the analysis and machine-learning work first and then the ones the argument for this role turns on, each with one or two bullets giving the data, the method and the measure, then a line naming its tools.",
    ],
  },
  {
    id: "software",
    label: "Software engineering",
    sectionOrder: ["PROFESSIONAL SUMMARY", "EXPERIENCE", "PROJECTS", "SKILLS", "EDUCATION"],
    lead: [
      "paid engineering work first, however short, with what was built, migrated or maintained",
      "shipped projects next: deployed, tested, used, each with its stack named in the entry",
      "tests, deployment and operations evidence, which separates built software from demos",
      "the stack the ad names, shown inside an entry rather than only in SKILLS",
    ],
    skillGroups: ["Languages", "Frontend", "Backend & data", "Cloud & DevOps", "Testing"],
    vocabulary: ["built", "shipped", "deployed", "migrated", "integrated", "maintained", "tested", "automated", "API", "service", "pipeline"],
    failure:
      "A list of technologies with no statement of what was built with them. Every entry should name the thing " +
      "built and the tools it was built with, so a reader can ask about either.",
    letter:
      "Lead with the one system most like the one in the ad: what it did, the stack, and a detail only somebody " +
      "who built it would know. A software reader discounts adjectives and reads nouns.",
    pagePlan: [
      "Two pages when the record fills them; never pad to reach a second.",
      "EXPERIENCE: only the paid roles in software or technology, most recent first, and the most recent paid role of any kind, which the document check requires; every other paid role is left off. The most recent engineering role gets three or four bullets on the platforms built, the integrations and the deployment, ending with a \"- Stack:\" line; each other technology role gets one or two bullets.",
      "PROJECTS: five to eight shipped or deployed projects, the one most like the ad first and then the ones the argument for this role turns on, each with one or two bullets on what it does and how it was built and tested, then a line naming its tools.",
      "No LEADERSHIP section: leave it off unless the section order above lists it, which it does only for a graduate programme.",
    ],
  },
  // Added 16 October 2026. Three of danny's nine positive replies came from
  // entry-level sales and client roles (a sales development representative, an
  // asset-finance broker, a sales cadetship), and he chose to send them. They
  // were operations until then, which put an SDR's reader beside a pick
  // packer's, or no family at all, which let a software track send a
  // recruitment consultant. Retail floor work stays operations.
  {
    id: "client",
    label: "Sales & client service",
    sectionOrder: ["PROFESSIONAL SUMMARY", "EXPERIENCE", "SKILLS", "EDUCATION", "PROJECTS"],
    lead: [
      "customer-facing and sales work first, with volumes, targets met, conversion and service figures exactly as recorded",
      "who the conversations were with and what came of them: what was sold, resolved, arranged or retained",
      "the systems used with customers (CRM, ticketing, phone and chat tools, point of sale), shown inside the work",
      "languages spoken with customers, where the record states them",
      "analytical or technical skill once, as something that made the customer work faster or more accurate",
    ],
    skillGroups: ["Customer & sales", "Communication & languages", "Systems & tools"],
    vocabulary: ["sold", "served", "resolved", "advised", "prospected", "booked", "converted", "retained", "targets", "pipeline", "customers", "clients", "relationships", "CRM"],
    failure:
      "Leading with technical projects the ad does not ask for, or implying sales targets, quotas, commission " +
      "results or a client book the record does not state. This reader looks for evidence of talking to " +
      "customers and owning an outcome, and a page of software reads as somebody passing through.",
    letter:
      "Lead with the customer-facing work and what came of it, with its figures: what was sold, resolved or " +
      "arranged, and for whom. Mention technical or analytical skill once, as something that serves the customer.",
    pagePlan: [
      "One page.",
      "EXPERIENCE: every paid role, most recent first. Three to five bullets for the customer-facing and sales roles, one or two for the rest.",
      "PROJECTS: one or two at most, one bullet each, or none; this page plan replaces the five to eight projects of a two-page resume. A project earns its place here only where it shows working with users or customers.",
    ],
  },
  {
    id: "operations",
    label: "Operations, retail & administration",
    sectionOrder: ["PROFESSIONAL SUMMARY", "EXPERIENCE", "SKILLS", "EDUCATION", "PROJECTS"],
    lead: [
      "volume, speed, accuracy and customer outcomes, with the figures exactly as recorded",
      "team size and training others",
      "systems and tools used in the work, including any process that was improved",
      "languages spoken with customers, where the record states them",
    ],
    skillGroups: ["Customer & communication", "Operations & tools", "Languages"],
    vocabulary: ["served", "resolved", "processed", "coordinated", "trained", "improved", "targets", "customers", "throughput", "accuracy"],
    failure:
      "Burying the customer-facing and operations roles under technical projects the ad does not ask for. This " +
      "reader wants to see the job done at volume, and a page of software reads as somebody passing through.",
    letter:
      "Lead with the operational or customer work and its figures. Mention technical skill once, as something " +
      "that makes the work faster or more accurate, not as the main case.",
    pagePlan: [
      "One page.",
      "EXPERIENCE: every paid role, most recent first. Three to five bullets for the customer-facing and operations roles; a technical role gets one line: its heading and one bullet on what it involved.",
      "PROJECTS: one or two at most, one bullet each, or none; this page plan replaces the five to eight projects of a two-page resume. A page of software reads to this reader as somebody passing through.",
    ],
  },
];

export const INDUSTRIES: Industry[] = [
  {
    id: "banking-finance",
    label: "Bank or financial services employer",
    pattern: /\b(bank|banking|commbank|westpac|nab|anz|macquarie|financial\s+services|wealth|superannuation\s+fund|asset\s+management|apra[\s-]regulated)\b/i,
    note:
      "Regulated employer. Prefer evidence of testing, security, documentation and accuracy, and leave out any " +
      "project a compliance-minded reader could read as a terms-of-service or legal question.",
  },
  {
    id: "insurance",
    label: "Insurer",
    pattern: /\b(insur\w*|underwrit\w*|reinsur\w*|claims|actuar\w*|iag|suncorp|allianz|zurich|qbe|tal|aia|hollard|youi|budget\s+direct)\b/i,
    note:
      "Insurer. Risk, pricing and statistics evidence carries further than usual; leave out any project a " +
      "compliance-minded reader could read as a terms-of-service or legal question.",
  },
  {
    id: "government",
    label: "Government or defence employer",
    pattern: /\b(government|department\s+of|council|agency|defence|defense|public\s+service|aps\s*\d|state\s+of\s+nsw|nsw\s+government|commonwealth)\b/i,
    note:
      "Public sector. Selection criteria are often scored line by line, so each requirement the record answers " +
      "should be answered in the ad's own words; leave out any project that could read as a terms-of-service " +
      "or legal question.",
  },
];

/**
 * Which family a title belongs to, tried in this order and first match wins.
 *
 * Every pattern names a FUNCTION, never a bare generic word. The first version
 * matched "coordinator", "officer", "develop*", "portfolio" and a bare "AI", and
 * a run over the 1,288 raw ads on a marketing profile put "Marketing & Brand
 * Coordinator" under operations, "Brand Development Manager" under software,
 * "Multi-Brand Portfolio" under finance and "AI Photography Creative Director"
 * under data -- guidance for the wrong reader on a profile whose discipline is
 * none of these. A title that names no function here gets no family, which the
 * header says is the better outcome.
 *
 * The order: an actuarial or claims noun decides first; then an unmistakable
 * software noun, so "Software Engineer - Machine Learning" and "Software
 * Engineer (AI + .NET)" are software roles; then finance, then data, then
 * sales and client service; then the weaker technology nouns ("Systems
 * Engineer", "Service Desk Analyst"); and operations last.
 *
 * Client sits above the weak technology nouns so "Customer Service & Helpdesk
 * Coordinator Trainee" is a client role while "IT Service Desk Analyst" stays
 * software, and below finance and data so "Sales Trader" and "Customer
 * Insights Analyst" keep the reader they had (16 October 2026).
 */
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
 * A sales or service title on a shop floor. Danny's choice of 16 October 2026
 * sends entry-level sales and client roles and keeps retail floor work out, so
 * a client title carrying one of these words is operations. "Retail" in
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

/**
 * A title naming sales work: selling, business development, account management,
 * telesales and the like. Read only by the autopilot's `sales_title` gate, when
 * the policy sets `skipSalesTitles` (Danny, 3 November 2026: "apply to
 * everything that isn't sales"), never by `classifyRole`, so no title's family or
 * reader moves.
 *
 * The title only, never the body, as every matcher here. Left out on purpose:
 * work beside a sales team rather than selling ("Sales Operations Coordinator",
 * "Sales Support", "Sales Administrator", "Sales Performance & Insights
 * Analyst"), a markets "Sales Trader", and the shop-floor "Sales Assistant" and
 * "Sales Associate", which are operations by his choice of 28 October 2026.
 * Customer service, broking and recruitment are client work and not sales here.
 * On the Pi's 20,251 evaluations of 3 November 2026 it named 1,730 titles.
 */
export const SALES_TITLE =
  /\b(business\s+development|sales\s+development|sdr|bdr|bdm|key\s+account|account\s+(executive|manager|director)|tele[\s-]?sales|telemarket\w*|lead\s+generation|appointment\s+setter|salesperson|sales\s*(wo)?man|(inside|internal|outbound|inbound|b2b|telephone|field|channel|direct|door[\s-]to[\s-]door|new\s+business)\s+sales|sales(?!\s+((and|&)\s+\w+\s+)?(operations?|ops|support|admin\w*|analyst|analytics|enablement|assistant|associate|coordinator|co-?ordinator|reporting|planner|planning|order\w*|data|performance|insights?|trader|trading|tax)\b))\b/i;

/** Whether a title names sales work (`SALES_TITLE`). */
export function isSalesTitle(title: string): boolean {
  return SALES_TITLE.test(title);
}

export const MATCHERS: Matcher[] = [
  {
    family: "insurance",
    pattern:
      /\b(actuar\w*|underwrit\w*|reinsur\w*|claims?\s+(officer|consultant|assessor|analyst|specialist|handler|adviser|advisor|manager|coordinator)|superannuation|pension\w*|reserving|natural\s+perils|catastrophe|cat\s+model\w*|(personal|commercial)\s+lines)\b/i,
  },
  // "Pricing Analyst" is actuarial work at Suncorp, Hollard, Zurich and TAL and
  // commercial pricing at Kennards Hire, Electrolux and Pet Circle: of the live
  // titles on 16 October 2026 about half were each. So it is insurance only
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
  // Hospitality and the rest of the floor, added 28 October 2026 when Danny
  // asked for work outside his fields ("I just need money and I wouldn't mind
  // different work") and chose retail, customer service, warehouse and
  // hospitality. In no family these titles met the autopilot's floor-work rule
  // and were never sent, whatever the policy chose. Chefs, cooks, cleaners and
  // drivers stay in none: he did not choose them, and a chef is a trade.
  {
    family: "operations",
    pattern:
      /\b(barista|waiter|waitress|wait\s*staff|bartender|bar\s+attendant|kitchen\s+hand|food\s+(and|&)\s+beverage|f&b|front\s+of\s+house|all[\s-]?rounder|hospitality\s+(attendant|assistant|team\s+member|staff|crew)|crew\s+member|team\s+member|cashier|checkout|merchandiser|forklift\s+(driver|operator)|process\s+worker)\b/i,
  },
];

export interface RoleContext {
  family: RoleFamily | null;
  industries: Industry[];
  earlyCareer: boolean;
  /** True when this family's reader weighs coursework first for this title. */
  educationFirst: boolean;
  /** True when the title names a programme, an internship or an intake (PROGRAMME_TITLE), not a job. */
  programme: boolean;
  /** An ad placed by a recruitment agency for a client. See `recruiterPosted`. */
  recruiter: boolean;
}

/**
 * Agency names and the words agencies trade under. Matched against the
 * company an ad was posted by, never against the title: "Talent Acquisition
 * Specialist" is a role at an employer, not an agency.
 */
const RECRUITER_COMPANY =
  /\b(recruit\w*|talent|staffing|personnel|labou?r\s*hire|labourpower|workforce|employment\s+(?:services|solutions|agency|group)|resourcing|placements?|headhunt\w*|search\s+(?:partners|group|consultants)|hays|randstad|hudson|adecco|manpower|robert\s+(?:walters|half)|michael\s+page|page\s+(?:personnel|group)|peoplebank|paxus|talenza|chandler\s+macleod|programmed|kelly\s+services|drake\s+international|finite|austcorp|katz|m&t\s+resources|west\s+recruitment|devision|earlywork\s+careers|ambition|sharp\s+&\s+carter|fourquarters|godfrey\s+group|recruitment\s+studio)\b|\bpeople\s*$/i;

/** The words an agency's ad uses for the employer it is hiding. */
const RECRUITER_BODY = /\b(our client|on behalf of (?:our|a|the) client|my client|the client is|a client of ours|for (?:our|a) client)\b/i;

/**
 * Whether an ad was placed by a recruitment agency for a client.
 *
 * Measured on danny's applications to 8 October 2026: of the nine that got past
 * a first screen, three were agencies' ads (Labourpower, Earlywork Careers,
 * Recruit Australia for E-FRAN), and the two recruiters who phoned him were
 * reached through SEEK ads too. An agency reads an application against a client
 * brief and forwards a short list, which is a different first screen from an
 * employer's, so the kind is told apart: `outcome-lessons.ts` counts how these
 * ads fared, and the autopilot considers them after early-career roles under
 * `preferEarlyCareer`. Nothing here sends an application that the policy's
 * floors would not.
 */
export function recruiterPosted(company: string, body = ""): boolean {
  return RECRUITER_COMPANY.test(company.trim()) || RECRUITER_BODY.test(body);
}

/**
 * Classify an ad by its title, with the company and the start of the body as
 * context for the industry. See MATCHERS for the order and why it is that one.
 */
/**
 * Whether a technical professional summary belongs on this role's resume.
 *
 * The recorded summary is about building software and analysing data. On a
 * packing, retail, trade-counter or admin resume it is the first thing a hiring
 * manager reads and it says "this person is passing through" (reviewed with
 * Danny on 1 October 2026). Those roles fall in no technical family, so their
 * resumes go without it; nothing composes a replacement.
 */
export function technicalSummaryFits(title: string, company = "", body = ""): boolean {
  const family = classifyRole(title, company, body).family?.id;
  return family === "software" || family === "data" || family === "finance" || family === "insurance";
}

export function classifyRole(title: string, company = "", body = ""): RoleContext {
  const matched = MATCHERS.find(
    (m) =>
      m.pattern.test(title) &&
      !(m.unless?.test(title) ?? false) &&
      (m.when?.test(title) ?? true) &&
      (m.employer?.test(`${title} ${company}`) ?? true),
  );
  const family = matched === undefined ? null : (FAMILIES.find((f) => f.id === matched.family) ?? null);
  const context = `${title} ${company} ${body.slice(0, 1500)}`;
  const industries = INDUSTRIES.filter((i) => i.pattern.test(context));
  const earlyCareer = EARLY_CAREER.test(title) || /\bgraduate\s+(program|programme|intake)\b/i.test(body.slice(0, 3000));
  const educationFirst = earlyCareer || (family?.educationFirstWhen?.test(title) ?? false);
  const recruiter = recruiterPosted(company, body);
  return { family, industries, earlyCareer, educationFirst, programme: PROGRAMME_TITLE.test(title), recruiter };
}

/**
 * How a document for an agency's reader differs. Candidate-neutral, like every
 * line in this file: it says which recorded facts to put first, never supplies one.
 */
export const RECRUITER_GUIDANCE = {
  resume:
    "This ad was placed by a recruitment agency for a client. The first reader matches the resume to a " +
    "client brief by title, tools and years before reading a sentence: keep line 2 the ad's own title, put " +
    "the tools the ad names in the first bullets where a block holds them, and leave out nothing the brief " +
    "asks for that the record has.",
  letter:
    "This ad was placed by a recruitment agency for a client. The reader forwards a short list to the " +
    "client, so the letter is a brief: the role as the ad names it, the two recorded facts that match the " +
    "brief, and an offer to talk. Nothing about the agency itself, and nothing the brief did not ask for.",
};

/** How an early-career document differs, whatever the family. */
export const EARLY_CAREER_GUIDANCE = [
  "EDUCATION goes directly under the summary: the education lines exactly as given, which carry the degree, dates, result and the courses that bear on this role.",
  // "Any job as evidence of reliability" kept every paid role at full length,
  // and on 14 of 20 sent resumes page one went to packing and retail bullets
  // (16 October 2026, W6). The job stays; its length follows the page plan. On
  // 18 October 2026 the plan decides which roles appear at all: his software
  // resumes list only the technology roles, so this no longer says "still".
  "Paid work goes under EXPERIENCE as the page plan for this reader says. A graduate reader reads any job as evidence of reliability, so where the plan keeps every paid role, one outside the field is one line, its heading and one bullet, and page one carries the evidence this reader asked for; where the plan leaves roles outside the field off, they stay off.",
  "Projects and coursework are the main technical evidence and stay under PROJECTS, each naming its course or marked as a personal project. Where the section order puts PROJECTS before EXPERIENCE, that is so they land on page one.",
  "Student-society and volunteer work belongs under LEADERSHIP, marked unpaid, and only where the section order for this reader lists LEADERSHIP; where it does not, leave it off. Graduate programmes score it; other readers mostly do not.",
  // This said "One page, strictly" until 14 October 2026, two days after Danny
  // reversed the one-page rule everywhere else. Most of his roles are graduate,
  // junior or intern roles, so most resumes were still told one page.
  "Length follows the page plan for this reader. A graduate's second page is for projects and leadership the reader weighs, never padding; cut the weakest entry rather than shrink every entry.",
];

/**
 * What a programme or internship reader changes in a family's page plan: such a
 * reader reads the whole record, so the plan's "leave it off" lines do not apply.
 * Candidate-neutral like the rest of this file.
 */
export const PROGRAMME_GUIDANCE =
  "This is a graduate programme or internship. Its reader reads any job as evidence of reliability and scores student-society and volunteer work, so here every paid role stays on (one outside the field is one line: its heading and one bullet) and LEADERSHIP, marked unpaid, stays on where the section order above lists it. This replaces any page-plan line that leaves a paid role off.";

/**
 * The guidance block handed to a model writing a resume or a letter.
 *
 * Returns an empty string when nothing is known about the role, so a caller can
 * append it unconditionally.
 */
export function roleGuidance(context: RoleContext, kind: "resume" | "letter"): string {
  const { family, industries, earlyCareer, educationFirst, recruiter } = context;
  if (family === null && industries.length === 0 && !earlyCareer && !recruiter) return "";
  const out: string[] = ["WHO WILL READ THIS", ""];
  if (family !== null) {
    out.push(`This is a ${family.label.toLowerCase()} role.`);
    if (kind === "resume") {
      const order = resumeSectionOrder(context) ?? family.sectionOrder;
      out.push(
        `Section order for this reader: ${order.join(", ")}. This order replaces the one in the layout ` +
          "below; the line formats there still apply exactly. Leave out any section you have nothing for.",
      );
      out.push("This reader weighs, in order:");
      for (const item of family.lead) out.push(`- ${item}`);
      // Two or three plain lines with no labels (18 October 2026): his own
      // resumes list the skills a reader scans for, not five labelled groups.
      out.push(`SKILLS: two or three plain lines; lead with: ${family.skillGroups.join("; ")} (drop what the record does not hold).`);
      out.push(`Words this reader scans for, to use only where a block supports them: ${family.vocabulary.join(", ")}.`);
      out.push("The page, for this reader:");
      for (const item of family.pagePlan) out.push(`- ${item}`);
    } else {
      out.push(family.letter);
    }
    out.push(`How it goes wrong for this reader: ${family.failure}`);
  }
  if (earlyCareer) {
    out.push("", "This is an early-career role.");
    if (kind === "resume") for (const line of EARLY_CAREER_GUIDANCE) out.push(`- ${line}`);
    else out.push("Coursework and projects are the evidence here; say which course or that it was a personal project, every time.");
  }
  if (context.programme && family !== null && kind === "resume") out.push("", PROGRAMME_GUIDANCE);
  for (const industry of industries) out.push("", industry.note);
  if (recruiter) out.push("", RECRUITER_GUIDANCE[kind]);
  out.push(
    "",
    "None of this is evidence. It says which of the blocks above to put first. A block that does not exist is a gap, and it stays one.",
  );
  return out.join("\n");
}

/**
 * The section order a resume for this role takes, or null when the role has no
 * family to say. Shared by roleGuidance and the deterministic builder, so both
 * routes put the same thing on page one.
 */
export function resumeSectionOrder(context: RoleContext): string[] | null {
  const { family, earlyCareer, educationFirst } = context;
  if (family === null) return null;
  return educationFirst ? educationFirstOrder(family.sectionOrder, earlyCareer, family.id, context.programme) : family.sectionOrder;
}

/**
 * Families whose early-career reader asks for project evidence before jobs. A
 * graduate data, finance or actuarial ad asks for the modelling and analysis
 * work, which is in PROJECTS; with EXPERIENCE first it started at or past the
 * page break on 10 of 13 two-page resumes sent (16 October 2026, W6). A family
 * not listed here, including one added later, keeps EXPERIENCE before PROJECTS.
 */
const PROJECTS_FIRST_WHEN_EARLY = new Set<string>(["data", "finance", "insurance"]);

/**
 * Education moves up for an early-career or coursework-first reader, and an
 * early-career reader also gets a LEADERSHIP section, except a software reader
 * hiring for a job rather than a programme: his software resumes carry none
 * (18 October 2026), while his graduate programme ones do. An early-career
 * data, finance or insurance reader also gets PROJECTS before EXPERIENCE.
 * Nothing else moves.
 */
function educationFirstOrder(order: string[], earlyCareer: boolean, familyId: string, programme: boolean): string[] {
  let rest = order.filter((s) => s !== "PROFESSIONAL SUMMARY" && s !== "EDUCATION");
  if (earlyCareer && PROJECTS_FIRST_WHEN_EARLY.has(familyId) && rest.includes("PROJECTS")) {
    rest = ["PROJECTS", ...rest.filter((s) => s !== "PROJECTS")];
  }
  const leadershipFits = earlyCareer && (familyId !== "software" || programme);
  const withLeadership = !leadershipFits || rest.includes("LEADERSHIP") ? rest : [...rest, "LEADERSHIP"];
  return ["PROFESSIONAL SUMMARY", "EDUCATION", ...withLeadership];
}

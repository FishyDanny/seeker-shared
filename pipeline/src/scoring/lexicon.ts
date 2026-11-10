// The vocabulary the deterministic scorer reads job ads with.
//
// Step 3 is the one step that used to need a language model. Replacing it means
// answering, mechanically, the question the model was answering: what does this
// ad demand, and how much of that does the Source of Truth actually cover?
//
// The first half of that is this file. It is deliberately a *general* lexicon
// rather than one built from the profile's own tags — that distinction is the
// whole reason gap analysis works. A vocabulary derived from USER.md can only
// ever find things the candidate has, so every ad would score 100% coverage and
// no requirement would ever be missing. The terms an ad demands and the profile
// cannot meet have to be nameable before they can be reported as gaps.
//
// It does not need to be exhaustive, because it is not the only extractor:
// `requirements.ts` also pulls phrases out of the ad by the grammar employers
// use to state a demand ("experience with X", "proficiency in Y"). Those catch
// what the list below misses and land in the requirement set as unmatched, which
// is the safe direction to be wrong in — an unrecognised requirement lowers the
// score and shows up as a gap, rather than being silently ignored.

/** One concept, plus every surface form an ad might spell it with. */
export interface LexiconEntry {
  /** Canonical name, as it should appear in ad_keywords_matched. */
  term: string;
  /**
   * Lowercase surface forms. Matched on token boundaries, so "r" and "go" are
   * safe to list — they will not fire inside "react" or "algorithm".
   */
  aliases: string[];
}

/**
 * Terms that name a skill, tool, or practice an employer can demand.
 *
 * Two disciplines are covered because two profiles use this pipeline: software
 * engineering and creative/marketing. A term belongs here if an ad could
 * reasonably list it as a requirement — not if it is merely a word that appears
 * in ads.
 */
export const LEXICON: LexiconEntry[] = [
  // ---- languages
  { term: "Python", aliases: ["python", "python3"] },
  { term: "JavaScript", aliases: ["javascript", "js", "es6", "ecmascript"] },
  { term: "TypeScript", aliases: ["typescript", "ts"] },
  { term: "Java", aliases: ["java"] },
  { term: "C#", aliases: ["c#", "csharp", "c sharp"] },
  { term: "C++", aliases: ["c++", "cpp"] },
  { term: "C", aliases: ["c"] },
  { term: "Go", aliases: ["go", "golang"] },
  { term: "Rust", aliases: ["rust"] },
  { term: "Ruby", aliases: ["ruby"] },
  { term: "PHP", aliases: ["php"] },
  { term: "Swift", aliases: ["swift"] },
  { term: "Kotlin", aliases: ["kotlin"] },
  { term: "Scala", aliases: ["scala"] },
  { term: "R", aliases: ["r"] },
  { term: "MATLAB", aliases: ["matlab"] },
  { term: "Shell scripting", aliases: ["bash", "shell scripting", "powershell", "zsh"] },
  { term: "SQL", aliases: ["sql", "t-sql", "pl/sql"] },

  // ---- frontend
  { term: "React", aliases: ["react", "react.js", "reactjs"] },
  { term: "Next.js", aliases: ["next.js", "nextjs"] },
  { term: "Vue", aliases: ["vue", "vue.js", "vuejs"] },
  { term: "Angular", aliases: ["angular", "angularjs"] },
  { term: "Svelte", aliases: ["svelte", "sveltekit"] },
  { term: "HTML/CSS", aliases: ["html", "css", "html5", "css3", "scss", "sass"] },
  { term: "Tailwind CSS", aliases: ["tailwind", "tailwind css"] },
  { term: "Responsive design", aliases: ["responsive design", "mobile-first", "cross-browser"] },
  { term: "Accessibility", aliases: ["accessibility", "wcag", "a11y"] },

  // ---- backend and APIs
  { term: "Node.js", aliases: ["node", "node.js", "nodejs"] },
  { term: "Express", aliases: ["express", "express.js"] },
  { term: "Django", aliases: ["django"] },
  { term: "Flask", aliases: ["flask"] },
  { term: "FastAPI", aliases: ["fastapi"] },
  { term: "Spring", aliases: ["spring", "spring boot"] },
  { term: ".NET", aliases: [".net", "dotnet", "asp.net"] },
  { term: "Rails", aliases: ["rails", "ruby on rails"] },
  { term: "REST APIs", aliases: ["rest", "rest api", "restful", "rest apis", "api development"] },
  { term: "GraphQL", aliases: ["graphql"] },
  { term: "gRPC", aliases: ["grpc"] },
  { term: "Microservices", aliases: ["microservices", "microservice"] },
  { term: "API integration", aliases: ["api integration", "third-party apis", "integrations"] },
  { term: "Authentication", aliases: ["authentication", "oauth", "sso", "jwt", "authorisation", "authorization"] },

  // ---- data stores
  { term: "PostgreSQL", aliases: ["postgresql", "postgres"] },
  { term: "MySQL", aliases: ["mysql", "mariadb"] },
  { term: "SQL Server", aliases: ["sql server", "mssql"] },
  { term: "Oracle", aliases: ["oracle db", "oracle database"] },
  { term: "MongoDB", aliases: ["mongodb", "mongo"] },
  { term: "Redis", aliases: ["redis"] },
  { term: "Elasticsearch", aliases: ["elasticsearch", "opensearch"] },
  { term: "Snowflake", aliases: ["snowflake"] },
  { term: "BigQuery", aliases: ["bigquery"] },
  { term: "Databricks", aliases: ["databricks"] },
  { term: "Supabase", aliases: ["supabase"] },
  { term: "Firebase", aliases: ["firebase"] },
  { term: "Database design", aliases: ["database design", "data modelling", "data modeling", "schema design"] },

  // ---- cloud, infra, devops
  { term: "AWS", aliases: ["aws", "amazon web services", "ec2", "s3", "lambda"] },
  { term: "Azure", aliases: ["azure"] },
  { term: "GCP", aliases: ["gcp", "google cloud"] },
  { term: "Docker", aliases: ["docker", "containers", "containerisation", "containerization"] },
  { term: "Kubernetes", aliases: ["kubernetes", "k8s"] },
  { term: "Terraform", aliases: ["terraform", "infrastructure as code", "iac"] },
  { term: "CI/CD", aliases: ["ci/cd", "cicd", "continuous integration", "continuous delivery", "github actions", "jenkins", "gitlab ci"] },
  { term: "Linux", aliases: ["linux", "unix"] },
  { term: "Monitoring", aliases: ["monitoring", "observability", "datadog", "grafana", "prometheus", "sentry"] },
  { term: "Networking", aliases: ["networking", "tcp/ip", "dns", "load balancing"] },

  // ---- data and ML
  { term: "Pandas/NumPy", aliases: ["pandas", "numpy"] },
  { term: "Scikit-learn", aliases: ["scikit-learn", "sklearn", "scikit learn"] },
  { term: "TensorFlow", aliases: ["tensorflow", "keras"] },
  { term: "PyTorch", aliases: ["pytorch"] },
  { term: "Machine learning", aliases: ["machine learning", "ml", "predictive modelling", "predictive modeling"] },
  { term: "Deep learning", aliases: ["deep learning", "neural networks", "neural network"] },
  { term: "NLP", aliases: ["nlp", "natural language processing"] },
  { term: "Computer vision", aliases: ["computer vision", "image recognition"] },
  { term: "LLMs", aliases: ["llm", "llms", "large language model", "large language models", "generative ai", "genai"] },
  { term: "Gradient boosting", aliases: ["gradient boosting", "xgboost", "lightgbm", "catboost"] },
  { term: "Forecasting", aliases: ["forecasting", "time series", "time-series"] },
  { term: "Anomaly detection", aliases: ["anomaly detection", "fault detection", "outlier detection"] },
  { term: "MLOps", aliases: ["mlops", "model deployment", "model serving", "model monitoring", "drift detection", "model versioning"] },
  { term: "Data pipelines", aliases: ["data pipeline", "data pipelines", "etl", "elt", "airflow", "dbt", "data engineering"] },
  { term: "Data analysis", aliases: ["data analysis", "data analytics", "analytics", "statistical analysis", "statistics"] },
  { term: "Data visualisation", aliases: ["data visualisation", "data visualization", "tableau", "power bi", "looker"] },
  { term: "Experimentation", aliases: ["a/b testing", "ab testing", "experimentation", "split testing"] },

  // ---- engineering practice
  { term: "Git", aliases: ["git", "github", "gitlab", "bitbucket", "version control"] },
  { term: "Testing", aliases: ["testing", "unit testing", "unit tests", "integration testing", "test automation", "jest", "pytest", "vitest", "cypress", "selenium", "playwright"] },
  { term: "Agile", aliases: ["agile", "scrum", "kanban", "sprint"] },
  { term: "Code review", aliases: ["code review", "code reviews", "pair programming"] },
  { term: "System design", aliases: ["system design", "software architecture", "solution architecture", "distributed systems"] },
  { term: "Debugging", aliases: ["debugging", "troubleshooting", "root cause analysis"] },
  { term: "Performance optimisation", aliases: ["performance optimisation", "performance optimization", "performance tuning", "scalability"] },
  { term: "Security", aliases: ["security", "cyber security", "cybersecurity", "penetration testing", "vulnerability"] },
  { term: "Documentation", aliases: ["documentation", "technical writing", "technical documentation"] },
  { term: "Automation", aliases: ["automation", "scripting", "workflow automation", "rpa"] },
  { term: "Web scraping", aliases: ["web scraping", "scraping", "crawler"] },

  // ---- marketing and growth
  { term: "Social media", aliases: ["social media", "social media marketing", "instagram", "tiktok", "linkedin", "facebook", "community management"] },
  { term: "Content creation", aliases: ["content creation", "content production", "content marketing", "content strategy", "copywriting", "copy writing"] },
  { term: "SEO", aliases: ["seo", "search engine optimisation", "search engine optimization"] },
  { term: "SEM", aliases: ["sem", "google ads", "paid search", "ppc", "adwords"] },
  { term: "Paid social", aliases: ["paid social", "meta ads", "facebook ads", "performance marketing"] },
  { term: "Email marketing", aliases: ["email marketing", "edm", "mailchimp", "klaviyo", "newsletter"] },
  { term: "CRM", aliases: ["crm", "hubspot", "salesforce"] },
  { term: "Google Analytics", aliases: ["google analytics", "ga4", "google tag manager", "gtm"] },
  { term: "Campaign management", aliases: ["campaign management", "campaign delivery", "campaigns", "go-to-market"] },
  { term: "Brand", aliases: ["brand", "branding", "brand identity", "brand guidelines"] },
  { term: "Ecommerce", aliases: ["ecommerce", "e-commerce", "shopify", "woocommerce"] },
  { term: "CMS", aliases: ["cms", "wordpress", "webflow", "squarespace", "contentful"] },
  { term: "Influencer marketing", aliases: ["influencer", "influencers", "influencer marketing", "ugc"] },
  { term: "Events", aliases: ["events", "event management", "event coordination", "activations"] },
  { term: "Public relations", aliases: ["public relations", "pr", "media relations"] },
  { term: "Market research", aliases: ["market research", "customer research", "competitor analysis", "audience insights"] },
  { term: "Reporting", aliases: ["reporting", "performance reporting", "kpi", "kpis", "dashboards"] },

  // ---- design and production
  { term: "Adobe Creative Suite", aliases: ["adobe", "photoshop", "illustrator", "indesign", "creative suite", "creative cloud"] },
  { term: "Premiere Pro", aliases: ["premiere", "premiere pro"] },
  { term: "After Effects", aliases: ["after effects"] },
  { term: "Figma", aliases: ["figma", "sketch", "adobe xd"] },
  { term: "Canva", aliases: ["canva"] },
  { term: "Video production", aliases: ["video production", "video editing", "videography", "filming", "video content"] },
  { term: "Photography", aliases: ["photography", "photo editing", "photoshoot"] },
  { term: "Motion graphics", aliases: ["motion graphics", "animation", "3d", "blender"] },
  { term: "Graphic design", aliases: ["graphic design", "visual design", "layout design"] },
  { term: "Illustration", aliases: ["illustration", "illustrator artwork", "digital art", "procreate", "drawing"] },
  { term: "Creative direction", aliases: ["creative direction", "art direction", "creative lead"] },
  { term: "Storytelling", aliases: ["storytelling", "narrative", "scriptwriting", "script writing", "copy direction"] },
  { term: "Short-form video", aliases: ["short-form video", "short form video", "reels", "tiktoks", "shorts"] },
  { term: "Pre-production", aliases: ["pre-production", "preproduction", "storyboarding", "production planning", "shot list"] },
  { term: "Lighting", aliases: ["lighting", "studio lighting", "lighting setup"] },
  { term: "Visual merchandising", aliases: ["visual merchandising", "merchandising", "window display"] },
  { term: "Product photography", aliases: ["product photography", "product shoot", "flat lay"] },
  { term: "Content calendar", aliases: ["content calendar", "content scheduling", "editorial calendar", "publishing schedule"] },
  { term: "Retail", aliases: ["retail", "in-store", "point of sale", "pos"] },
  { term: "Tutoring", aliases: ["tutoring", "teaching", "instruction"] },
  { term: "Bilingual", aliases: ["bilingual", "mandarin", "cantonese", "chinese", "second language"] },
  { term: "UI/UX", aliases: ["ui", "ux", "ui/ux", "user experience", "user interface", "wireframing", "prototyping"] },

  // ---- ways of working
  { term: "Stakeholder management", aliases: ["stakeholder management", "stakeholder engagement", "stakeholders"] },
  { term: "Project management", aliases: ["project management", "project coordination", "asana", "jira", "trello", "monday.com"] },
  { term: "Communication", aliases: ["communication skills", "written communication", "verbal communication", "presentation skills"] },
  { term: "Collaboration", aliases: ["collaboration", "cross-functional", "teamwork"] },
  { term: "Attention to detail", aliases: ["attention to detail", "detail-oriented", "meticulous"] },
  { term: "Problem solving", aliases: ["problem solving", "problem-solving", "analytical thinking", "critical thinking"] },
  { term: "Time management", aliases: ["time management", "prioritisation", "prioritization", "deadlines"] },
  { term: "Mentoring", aliases: ["mentoring", "coaching", "training others"] },
  { term: "Customer service", aliases: ["customer service", "customer-facing", "client-facing", "account management"] },
  { term: "Budget management", aliases: ["budget management", "budgeting", "budget"] },
  { term: "Process improvement", aliases: ["process improvement", "process optimisation", "process optimization", "continuous improvement"] },
  { term: "Excel", aliases: ["excel", "spreadsheets", "google sheets", "vlookup", "pivot tables"] },
];

/**
 * Words that look like requirements but are noise in every ad.
 *
 * Kept separate from the lexicon rather than simply omitted, because the cue
 * extractor in `requirements.ts` would otherwise pull them in: "experience in a
 * fast-paced environment" is a real grammatical match for a requirement phrase
 * and a meaningless one to score against a Source of Truth.
 */
export const STOP_REQUIREMENTS = new Set([
  "a fast-paced environment",
  "a similar role",
  "a related field",
  "a relevant field",
  "the role",
  "the team",
  "our team",
  "the business",
  "the company",
  "this role",
  "your career",
  "the industry",
  "a team environment",
  "a degree",
  "a relevant degree",
  "tertiary qualifications",
  "written and verbal communication",
  "both written and verbal",
  "working autonomously",
  "a can-do attitude",
  "a positive attitude",
  "a strong work ethic",
  "the following",
  "more",
  "us",
  "you",
  "it",
]);

/**
 * Tags that describe a block's provenance rather than a skill.
 *
 * `Tags:` mixes two things: what the work demonstrated ("copywriting") and what
 * kind of record it is ("internship", "short-tenure", "volunteer"). Only the
 * first is a capability an employer can ask for. Promoting the second into the
 * lexicon would let an ad that says "part-time" match a tag that means "this was
 * a part-time job", which is coverage of nothing.
 */
export const META_TAGS = new Set([
  "professional-experience",
  "self-employed",
  "self-directed",
  "self-taught",
  "part-time",
  "full-time",
  "casual",
  "short-tenure",
  "volunteer",
  "unpaid",
  "internship",
  "intern",
  "coursework",
  "education",
  "study",
  "reliability",
  "provenance",
  "current",
  "recent",
]);

/** Tokens ignored when comparing phrases for overlap. */
export const STOP_WORDS = new Set([
  "a", "an", "and", "or", "the", "to", "of", "in", "on", "for", "with", "at",
  "by", "from", "as", "is", "are", "be", "been", "being", "was", "were", "that",
  "this", "these", "those", "it", "its", "you", "your", "we", "our", "us",
  "they", "their", "will", "can", "have", "has", "had", "not", "but", "if",
  "into", "about", "across", "within", "using", "use", "used", "including",
  "such", "other", "any", "all", "more", "most", "very", "strong", "good",
  "excellent", "great", "solid", "proven", "demonstrated", "ability", "able",
  "skills", "skill", "experience", "experienced", "knowledge", "understanding",
  "work", "working", "role", "team", "teams", "years", "year", "plus", "well",
]);

/**
 * One entry per alias, longest first.
 *
 * Longest-first matters: "machine learning" has to be consumed before the bare
 * "ml" alias and before "learning" can be picked up by anything else, or one
 * requirement is counted as two.
 */
export interface AliasIndexEntry {
  alias: string;
  term: string;
  /** Word count, used to prefer the longest match at a position. */
  length: number;
}

/**
 * Lowercase and reduce to the characters that carry meaning in a skill name.
 *
 * The survivors beyond alphanumerics are the ones that distinguish real terms:
 * `.` for Node.js, `#` for C#, `+` for C++, `/` for CI/CD and UI/UX, `-` for
 * front-end and e-commerce.
 */
export function normaliseForMatch(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9.#+/-]+/g, " ");
}

/**
 * The forms a phrase has to be searched in to be found reliably.
 *
 * Hyphenation is not a convention anybody follows consistently. USER.md writes
 * tags as `api-integration` and `data-analysis`; the lexicon and job ads write
 * "api integration" and "data analysis". Searching only the hyphen-preserving
 * form meant every hyphenated tag in the Source of Truth failed to match its own
 * lexicon entry, so skills the candidate demonstrably had were reported as gaps
 * — the single largest source of wrong answers in the first benchmark run.
 *
 * Both forms are returned rather than collapsing hyphens outright, because the
 * hyphen is load-bearing in "e-commerce" and "front-end", which appear in the
 * alias lists exactly that way.
 */
export function matchHaystacks(text: string): string[] {
  const kept = ` ${normaliseForMatch(text)} `;
  const split = kept.replace(/-/g, " ");
  return split === kept ? [kept] : [kept, split];
}

export function buildAliasIndex(extra: LexiconEntry[] = []): AliasIndexEntry[] {
  const entries: AliasIndexEntry[] = [];
  const seen = new Set<string>();
  for (const entry of [...LEXICON, ...extra]) {
    for (const alias of entry.aliases) {
      const normalised = alias.toLowerCase().trim();
      if (normalised === "" || seen.has(normalised)) continue;
      seen.add(normalised);
      entries.push({
        alias: normalised,
        term: entry.term,
        length: normalised.split(/\s+/).length,
      });
    }
  }
  return entries.sort((a, b) => b.alias.length - a.alias.length);
}

#!/usr/bin/env node
// Seeker MCP server.
//
// Lets your own Claude — Claude Code, or Claude Desktop, on your own machine and
// your own subscription — do the two steps of the Seeker pipeline that need
// judgement: scoring an ad against your verified experience, and writing a cover
// letter. Everything else runs as ordinary code on the server and needs no model
// at all.
//
//   SEEKER_URL=http://seeker-host.local:8082 \
//   SEEKER_TOKEN=seeker_pat_... \
//   node seeker-mcp.mjs
//
// ## Why this is one file with no dependencies
//
// Because the people running it are not going to clone a repository and run an
// install. MCP over stdio is JSON-RPC 2.0 with newline-delimited framing and
// three methods that matter, so the whole protocol surface fits in this file.
// A downloaded file that runs under whatever Node they already have is the
// difference between somebody setting this up and somebody meaning to.
//
// It also means there is no SDK version to drift, and nothing here can quietly
// gain a transitive dependency that reads the token out of the environment.
//
// ## What it deliberately cannot do
//
// It cannot write a resume, an evaluation or a cover letter to disk. It posts a
// batch to the server, and the server hands that batch to the same scripts a
// person runs by hand — which check the thresholds, check that every number
// appears in the Source of Truth, check guardrail 8 placement, stamp the block
// hashes, and refuse a batch containing anything on the AI-tells list.
//
// When a batch is refused, this returns the refusal verbatim and writes nothing.
// It does not retry, does not edit the batch, and does not paraphrase around a
// check. That is not a limitation to work around: a repair pass would run after
// every guardrail had already judged the content, which is precisely where one
// must not run.

import { createInterface } from "node:readline";
import process from "node:process";

const VERSION = "1.1.0";
const PROTOCOL_VERSION = "2024-11-05";

const BASE = (process.env.SEEKER_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.SEEKER_TOKEN ?? "";

if (BASE === "" || TOKEN === "") {
  // stderr, never stdout: stdout is the JSON-RPC channel and a stray line on it
  // makes the client report a protocol error rather than a configuration one.
  process.stderr.write(
    "seeker-mcp: SEEKER_URL and SEEKER_TOKEN must both be set.\n" +
      "  SEEKER_URL   the dashboard address, e.g. http://seeker-host.local:8082\n" +
      "  SEEKER_TOKEN an access token from the dashboard's Setup page\n",
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Talking to Seeker
// ---------------------------------------------------------------------------

async function api(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      accept: "application/json",
      ...(options.headers ?? {}),
    },
  });

  const text = await res.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 2000) };
    }
  }

  if (!res.ok) {
    const detail = body?.detail ?? body?.error ?? `HTTP ${res.status}`;
    const err = new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

function profileQuery(args, extra = "") {
  const profile = typeof args?.profile === "string" ? args.profile.trim() : "";
  const base = profile === "" ? "" : `?profile=${encodeURIComponent(profile)}`;
  if (extra === "") return base;
  return base === "" ? `?${extra}` : `${base}&${extra}`;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const PROFILE_ARG = {
  profile: {
    type: "string",
    description:
      "Profile slug. Omit it if your account owns exactly one profile — the server uses yours.",
  },
};

const TOOLS = [
  {
    name: "seeker_profiles",
    description:
      "List the Seeker profiles this token can reach. Start here: every other tool takes one of these slugs, and an account usually owns exactly one.",
    inputSchema: { type: "object", properties: {} },
    handler: () => api("/api/profiles"),
  },

  {
    name: "seeker_source_of_truth",
    description:
      "Read a profile's USER.md — the ONLY sanctioned source of facts about this person. Every claim in anything you write must trace to a block in here. Read it in full before scoring or writing: it carries cautions, disputed fields and blockquoted instructions that decide what may be said.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/sot${profileQuery(args)}`),
  },

  {
    name: "seeker_setup_status",
    description:
      "What is still missing from a profile before it can generate honest documents, as a guided checklist. Use this when somebody asks how to set their profile up, or when scoring produces thin results.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/setup${profileQuery(args)}`),
  },

  {
    name: "seeker_last_night",
    description:
      "What last night's run did for a profile and, when nothing was sent, the one reason why: the run's counts, the steps that failed or were skipped, how many applications went out, how many are waiting for a cover letter, and whether the SEEK session was alive when last checked. Use this when somebody asks what happened overnight or why nothing was sent.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/night${profileQuery(args)}`),
  },

  {
    name: "seeker_queue",
    description:
      "Job ads that passed the offline pre-filter and have not been scored yet, with their full body text. This is the input to scoring.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        limit: { type: "number", description: "How many ads to return. Default 25, maximum 200." },
      },
    },
    handler: (args) => {
      const limit = Number.isFinite(args?.limit) ? `limit=${Math.floor(args.limit)}` : "";
      return api(`/api/queue${profileQuery(args, limit)}`);
    },
  },

  {
    name: "seeker_jobs",
    description: "Ads that have already been scored, with their fitness score and status.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/jobs${profileQuery(args)}`),
  },

  {
    name: "seeker_job",
    description: "One scored role in full: the evaluation, the original ad, and its timeline.",
    inputSchema: {
      type: "object",
      properties: { ...PROFILE_ARG, id: { type: "string", description: "The job id." } },
      required: ["id"],
    },
    handler: (args) => api(`/api/jobs/${encodeURIComponent(args.id)}${profileQuery(args)}`),
  },

  {
    name: "seeker_special_requests",
    description:
      "Special requests: searches the job boards do not cover (for example AI companies' own career pages), typed on the dashboard and waiting for you. " +
      "Each has a status of pending, done or withdrawn; done ones carry the roles found. Doing a pending one needs a shell on the host that holds " +
      "this profile's data (for the live site, the Pi): ingest each ad there with `npm run ingest-url`, score with the seek-intelligence skill, " +
      "land with write-evaluations and write-cover-letters, render, then record the result with `npm run special-request` or " +
      "seeker_record_special_request. Over this connection alone you can read requests and record a result only for roles already scored on " +
      "the server: no tool here puts a new ad on the server. docs/special-requests.md in the Seeker repository has the full procedure.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/special-requests${profileQuery(args)}`),
  },

  {
    name: "seeker_record_special_request",
    description:
      "Record what a special request found. Every job id must already have an evaluation on the server, so land the evaluations first. " +
      "`notes` holds a catch worth knowing about a role (an internship for current students, a start date that has passed). " +
      "`not_read` lists sources that could not be read, each with a web address, so the person can look themselves. " +
      "If it refuses, nothing is written and you get every reason. Recording again replaces the previous result.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        id: { type: "string", description: "The request id, r-<yyyymmdd>-<words>." },
        summary: { type: "string", description: "What was searched and how, in a few plain sentences." },
        job_ids: { type: "array", items: { type: "string" }, description: "Every scored role the search found." },
        notes: { type: "object", description: "Job id to a one-line caveat about that role." },
        not_read: {
          type: "array",
          items: { type: "object" },
          description: "Sources that could not be read: { source, url, reason }.",
        },
        queued: { type: "number", description: "Roles ingested for this request and not yet scored." },
      },
      required: ["id", "summary", "job_ids"],
    },
    handler: (args) => {
      const { id, profile: _profile, ...result } = args ?? {};
      return api(`/api/special-requests/${encodeURIComponent(id)}/result${profileQuery(args)}`, {
        method: "POST",
        body: JSON.stringify(result),
      });
    },
  },

  {
    name: "seeker_write_evaluations",
    description:
      "Land a batch of scored evaluations. Each entry is { job, resume? } — `resume` ONLY where the score reaches the tailoring threshold. " +
      "The server hands this to the pipeline's own writer, which checks the thresholds, checks every number against USER.md, checks that coursework is not placed under an employment heading, and stamps the Source of Truth block hashes. " +
      "If it refuses, nothing is written and you get the reason. Fix the batch and send it again — never work around a refusal.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        evaluations: {
          type: "array",
          description: "Array of { job: JobOpportunity, resume?: string }.",
          items: { type: "object" },
        },
      },
      required: ["evaluations"],
    },
    handler: (args) =>
      api(`/api/evaluations${profileQuery(args)}`, {
        method: "POST",
        body: JSON.stringify({ evaluations: args.evaluations }),
      }),
  },

  {
    name: "seeker_write_cover_letters",
    description:
      "Land a batch of cover letters. Each records the Source of Truth blocks it cites and the letter shape it was written to. " +
      "The writer refuses a batch containing any phrase on the fixed AI-tells list — stated excitement, 'I am writing to express my interest', delve, leverage, seamless, proven track record, sentence-initial Furthermore, 'not only… but also'. " +
      "If it refuses, rewrite the sentence. Do not paraphrase around the check.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        letters: { type: "array", description: "Array of letter objects.", items: { type: "object" } },
      },
      required: ["letters"],
    },
    handler: (args) =>
      api(`/api/cover-letters${profileQuery(args)}`, {
        method: "POST",
        body: JSON.stringify({ letters: args.letters }),
      }),
  },

  {
    name: "seeker_steps",
    description:
      "List the pipeline steps that can be started, and the state of any that have run since the server last restarted. Call this first if you are asked to run the search: it names what exists rather than guessing at a step name.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/run${profileQuery(args)}`),
  },

  {
    name: "seeker_run_step",
    description:
      "Start one pipeline step. Returns as soon as it has started -- these take minutes -- so poll seeker_steps for the output.\n\n" +
      "The order is: the board sweeps this profile has enabled, then prefilter, then dedupe, then read seeker_queue and score what it returns with seeker_write_evaluations, then render_resumes, then validate.\n\n" +
      "Prefilter comes BEFORE dedupe -- it decides which ads are worth looking at, and dedupe groups what survives. This said the opposite until 24 August 2026. Prefer seeker_run_sequence: it runs them in the right order and is the same list the dashboard uses.\n\n" +
      "Nothing here applies for anybody. There is deliberately no step that submits an application: that requires an authorisation the operator records against a specific plan, in the dashboard, and it is not reachable from a tool call.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        step: {
          type: "string",
          description: "One of the ids from seeker_steps, e.g. scrape_seek, prefilter, validate.",
        },
      },
      required: ["step"],
    },
    handler: (args) =>
      api(`/api/run/${encodeURIComponent(String(args.step))}${profileQuery(args)}`, {
        method: "POST",
      }),
  },

  {
    name: "seeker_run_sequence",
    description:
      "Run a whole named sequence of steps, in the right order. Returns as soon as it has started -- these take minutes -- so poll seeker_steps for the output.\n\n" +
      "`find_jobs` sweeps every board this profile has enabled, then sorts, groups and scores what came back. `score_found` does everything except the sweeping, for ads already gathered.\n\n" +
      "Note that these score WITHOUT a model -- quoting the profile rather than judging against it. To score with judgement, read seeker_queue and write evaluations yourself with seeker_write_evaluations. Every evaluation records which of the two produced it, and they are not the same measurement.\n\n" +
      "Nothing here applies for anybody, and no sequence may contain a step that does.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        sequence: { type: "string", description: "One of: find_jobs, score_found." },
      },
      required: ["sequence"],
    },
    handler: (args) =>
      api(`/api/run/sequence/${encodeURIComponent(String(args?.sequence ?? ""))}${profileQuery(args)}`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
  },
  {
    name: "seeker_search_settings",
    description:
      "What this profile is searching for: the job titles and words, where, which boards, and every track when the person is looking for more than one kind of work. Read this before scoring -- a role that looks like a poor fit may be from a second discipline.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/search-config${profileQuery(args)}`),
  },

  {
    name: "seeker_uploads",
    description:
      "Documents the person has uploaded about themselves -- usually an existing resume -- as plain text.\n\n" +
      "This is the ONE case where facts may come from outside USER.md, and only in one direction: you may READ this to see what they have already written about their own career, and then help them put it into USER.md. You may not write a resume or a letter from it. Everything Seeker generates still cites a block id in USER.md, and a fact that is only in an upload is a fact that has not been recorded yet.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/uploads${profileQuery(args)}`),
  },

  {
    name: "seeker_append_blocks",
    description:
      "Append achievement blocks to a profile's USER.md.\n\n" +
      "Use this ONLY to record what the person has told you or what an uploaded document of theirs already says, and show them the exact text first. Everything in USER.md is that person's own account of their own career: you are transcribing it, never composing it. If a block would need a number, a date or a company you do not have from them, leave the bracketed placeholder in and say so -- an unfilled placeholder pauses an application, an invented value is a false statement to an employer.\n\n" +
      "Existing content is never touched: this only appends, and the server refuses anything that would alter a line already there.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        markdown: {
          type: "string",
          description:
            "The blocks to append, as markdown, in the same shape as the ones already in the file: an id, a section, a Role or Course line, and Metrics (VERIFIED) where there are numbers.",
        },
      },
      required: ["markdown"],
    },
    handler: (args) =>
      api(`/api/sot/append${profileQuery(args)}`, {
        method: "POST",
        body: JSON.stringify({ markdown: args.markdown }),
      }),
  },

  {
    name: "seeker_apply_limits",
    description:
      "The standing auto-apply policy for a profile: whether applying is on, how many applications a day, how long the pause between them, the score floor, how many forms one run may read, which role families it sends and in what order, whether it skips roles in another discipline, and how many days it leaves an employer alone after applying to it.\n\n" +
      "Read this before proposing a change, and quote `effectiveDailyCap` rather than `dailyCap` when saying how many can still go out -- the autopilot enforces the smaller of the daily cap and the per-board one, so those two numbers can differ and only the first is what happens.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/settings/policy${profileQuery(args)}`),
  },

  {
    name: "seeker_set_apply_limits",
    description:
      "Change how many applications a day this profile may send, how long it waits between them, and the other limits in the standing policy.\n\n" +
      "This cannot turn applying on. `enabled` and the consent record are deliberately not fields here and must not be added: switching unattended applying on needs a person reading what it means and typing a phrase on the website, and a tool that could do it from a chat would be that act performed by somebody who read four words. Everything this DOES write is a limit, and raising a limit removes a stop rather than causing an application that `enabled` was not already authorising.\n\n" +
      "`dailyCap` counts applications SENT today, read from the submission ledger, so a cap of 8 with 5 already sent leaves 3. Raise it to the total the day should end on, not to the number wanted next.\n\n" +
      "Say what changed and what it means in wall-clock time: ten applications at a 240-1500 second pause is several hours.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        dailyCap: {
          type: "integer",
          description:
            "Applications this profile may send in one day, counted from the ledger. 0-100. The per-board ceiling is raised to match unless perBoardDailyCap says otherwise, because the smaller of the two is what binds and a raise that moved only this one would do nothing.",
        },
        perBoardDailyCap: {
          type: "object",
          description:
            'A per-board ceiling underneath dailyCap, as {"seek": 8}. Supply it only to hold one board lower than the rest; omit it and it follows dailyCap.',
        },
        betweenApplicationsSeconds: {
          type: "object",
          description:
            'The pause between two applications, as {"min": 90, "max": 300}. The driver picks a random value in the range each time. 0-86400 seconds, and min may not exceed max. A short pause makes a run finish sooner and makes it read less like a person.',
          properties: { min: { type: "integer" }, max: { type: "integer" } },
        },
        maxFormReadsPerRun: {
          type: "integer",
          description:
            "Forms one run may open, 1-200. Counted separately from applications sent, because a role skipped after its form was read still cost a walk through somebody's apply wizard and consumed no daily slot. Raising dailyCap without raising this stops the run on the wrong limit.",
        },
        minScore: {
          type: "integer",
          description:
            "The score floor, 0-100. Lowering it is a different kind of decision from raising a cap -- it changes which roles count as a fit rather than how many go out -- so change it only when that is what was asked for.",
        },
        minScoreOtherLevels: {
          type: ["integer", "null"],
          description:
            "A higher score floor for roles that are not graduate, junior or intern level. Must be above minScore; null removes it. It can only stop applications.",
        },
        preferEarlyCareer: {
          type: "boolean",
          description: "Consider graduate, junior and intern roles first in each run, then ads placed by a recruitment agency. Ordering only.",
        },
        holdAdsWithInstructions: {
          type: "boolean",
          description:
            "Hold an ad that sets its own application test (a word to include, a link in the letter, selection criteria to address) instead of sending it the same form fill as every other ad. The role stays on the board for a person to apply to. It can only stop applications.",
        },
        onlyFamilies: {
          type: "array",
          items: {
            type: "string",
            enum: ["software", "data", "finance", "insurance", "client", "operations"],
          },
          description:
            "Send only roles in these families, and read them in this order: the first family is read first, and a run that stops at its time budget has spent it there. An empty list sends every family. A role left out stays on the board for a person to apply to. It can only stop applications.",
        },
        skipOtherDisciplines: {
          type: "boolean",
          description:
            "Skip a role whose title names another discipline whose degree the person lacks, such as an accountant or nursing role for a software graduate. The role stays on the board. It can only stop applications.",
        },
        skipSalesTitles: {
          type: "boolean",
          description:
            "Skip a role whose title names sales work: selling, business development, account management, telesales. Customer service, sales operations and shop-floor sales assistant roles are not skipped, and prepare stops writing for skipped roles too. The role stays on the board. It can only stop applications.",
        },
        duplicateCooldownDays: {
          type: "integer",
          description: "Days before the same employer and role may be applied to again. 0-3650.",
        },
        employerCooldownDays: {
          type: "integer",
          description:
            "Days after applying to an employer before another role at that employer may be applied to. 0-3650; 0 turns it off. One agency advertising ten roles was applied to ten times in a row, which reads as mass-applying. It can only stop applications.",
        },
        maxDaysSinceFirstSeen: {
          type: "integer",
          description:
            "Days after an ad was first seen that it may still take a slot, 0-3650; 0 turns it off. Measured from first seen whatever has confirmed the ad open since, and prepare stops writing for those roles too. It can only stop applications.",
        },
        employerBlocklist: {
          type: "array",
          items: { type: "string" },
          description: "Employers never to apply to. Replaces the whole list.",
        },
      },
    },
    handler: (args) => {
      const body = {};
      const fields = [
        "dailyCap",
        "perBoardDailyCap",
        "betweenApplicationsSeconds",
        "maxFormReadsPerRun",
        "minScore",
        "minScoreOtherLevels",
        "preferEarlyCareer",
        "holdAdsWithInstructions",
        "onlyFamilies",
        "skipOtherDisciplines",
        "skipSalesTitles",
        "duplicateCooldownDays",
        "employerCooldownDays",
        "maxDaysSinceFirstSeen",
        "employerBlocklist",
      ];
      for (const field of fields) {
        if (args?.[field] !== undefined) body[field] = args[field];
      }
      // A raise that moves only `dailyCap` is the failure this tool exists to
      // avoid: the autopilot takes the smaller of the two, so the visible cap
      // would move and the real one would not. Raising both is what a caller
      // asking for a higher cap meant; one that meant otherwise names
      // `perBoardDailyCap` itself and this leaves it alone.
      if (body.dailyCap !== undefined && body.perBoardDailyCap === undefined) {
        body.perBoardDailyCap = { seek: body.dailyCap };
      }
      return api(`/api/settings/policy${profileQuery(args)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
    },
  },

  {
    name: "seeker_validate",
    description:
      "Run the guardrail check over everything this profile has generated: every number in a resume must appear in USER.md, and nothing may be placed under a heading that misrepresents what it is.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    handler: (args) => api(`/api/validate${profileQuery(args)}`, { method: "POST" }),
  },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

// ---------------------------------------------------------------------------
// JSON-RPC over stdio
// ---------------------------------------------------------------------------

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}

function failure(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

/** Tool results are content blocks. Everything here is JSON, rendered as text. */
function textResult(id, payload, isError = false) {
  result(id, {
    content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }],
    isError,
  });
}

async function handle(message) {
  const { id, method, params } = message;

  // Notifications carry no id and expect no reply. Answering one is a protocol
  // error, so they are handled before anything else.
  if (id === undefined || id === null) return;

  switch (method) {
    case "initialize":
      result(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "seeker", version: VERSION },
        instructions:
          "Seeker writes job applications that can only say things a person's verified profile " +
          "already records. Read seeker_source_of_truth before scoring or writing anything, and " +
          "treat a refused batch as a fact about the batch rather than an obstacle: nothing here " +
          "repairs prose after the guardrails have judged it.",
      });
      return;

    case "tools/list":
      result(id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
      return;

    case "tools/call": {
      const tool = BY_NAME.get(params?.name);
      if (!tool) {
        failure(id, -32602, `No such tool: ${params?.name}`);
        return;
      }
      try {
        textResult(id, await tool.handler(params?.arguments ?? {}));
      } catch (err) {
        // Returned as a tool error rather than a protocol error, so the model
        // sees the refusal text and can act on it. A -32603 would surface to the
        // user as "the server broke", which is wrong when the server has in fact
        // correctly declined to write something.
        const detail = err?.body?.detail ?? err?.message ?? String(err);
        const note = err?.body?.note ? `\n\n${err.body.note}` : "";
        textResult(id, `${detail}${note}`, true);
      }
      return;
    }

    case "ping":
      result(id, {});
      return;

    default:
      failure(id, -32601, `Method not implemented: ${method}`);
  }
}

const lines = createInterface({ input: process.stdin });

lines.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    // No id is recoverable from an unparseable line, so there is nobody to tell.
    process.stderr.write(`seeker-mcp: ignoring unparseable line\n`);
    return;
  }
  void handle(message).catch((err) => {
    process.stderr.write(`seeker-mcp: ${err?.message ?? String(err)}\n`);
  });
});

lines.on("close", () => process.exit(0));

process.stderr.write(`seeker-mcp ${VERSION} ready, talking to ${BASE}\n`);

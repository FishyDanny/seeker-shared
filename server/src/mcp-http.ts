// Talking MCP over HTTP, so connecting Claude is a URL and a token.
//
// ## What this replaces
//
// The existing route is a file: download `seeker-mcp.mjs`, put it somewhere,
// mint a token, and write a config block naming an absolute path to it. That
// works, and every step of it is a step somebody can get wrong — the wrong path,
// the wrong Node, a file in Downloads that gets tidied away six weeks later and
// takes the integration with it.
//
// The same protocol runs perfectly well over HTTP. This server already
// authenticates, already owns the data, and already refuses what it should, so
// the endpoint is a transport and nothing else.
//
// ## The stdio bridge stays
//
// It is what people already have configured, it needs no reachable URL, and it
// works over a tailnet where this server is not published. Nothing about it
// changes.
//
// **The two tool tables must stay identical**, which is the arrangement
// `blockIds` already has with `parseBlocks`: the same list, written twice,
// because neither side can import the other. `mcp.drift.test.ts` compares them
// and fails when one gains a tool the other has not.
//
// ## Every tool is a call this server already answers
//
// Deliberately, and it is the whole safety argument. A tool here is a method and
// a path; the handler behind it is the one a browser session reaches, with the
// same ownership check in `resolveDirs` and the same refusals. There is no code
// path from MCP to a profile's files that a signed-in person does not also have,
// so this adds a transport and not a permission.
//
// Requests are made back to this server over loopback rather than by calling
// handlers directly. That costs one hop and buys the guarantee above outright:
// there is no way to accidentally bypass a middleware by wiring a handler in by
// hand, because nothing here holds a handler.

import type { Request, Response } from "express";
import { FAMILY_IDS } from "./role-family.js";

/** One tool, as MCP describes it, plus how to answer it. */
interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Method and path against this server's own API. */
  call: (args: Record<string, unknown>) => { method: string; path: string; body?: unknown };
}

const PROFILE_ARG = {
  profile: {
    type: "string",
    description: "Profile slug. Omit when the account owns exactly one.",
  },
};

/** `?profile=…`, plus anything else the caller wants appended. */
function q(args: Record<string, unknown>, extra = ""): string {
  const parts: string[] = [];
  const profile = typeof args.profile === "string" ? args.profile.trim() : "";
  if (profile !== "") parts.push(`profile=${encodeURIComponent(profile)}`);
  if (extra !== "") parts.push(extra);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

/**
 * The tools, mirroring `mcp/seeker-mcp.mjs`.
 *
 * Kept in the same order as that file so the two can be read side by side, which
 * is the only thing making a mirrored list maintainable at all.
 */
export const HTTP_TOOLS: McpTool[] = [
  {
    name: "seeker_profiles",
    description:
      "List the Seeker profiles this token can reach. Start here: every other tool takes one of these slugs, and an account usually owns exactly one.",
    inputSchema: { type: "object", properties: {} },
    call: () => ({ method: "GET", path: "/api/profiles" }),
  },
  {
    name: "seeker_source_of_truth",
    description:
      "Read a profile's USER.md — the ONLY sanctioned source of facts about this person. Every claim in anything you write must trace to a block in here.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "GET", path: `/api/sot${q(a)}` }),
  },
  {
    name: "seeker_setup_status",
    description:
      "What is still missing from a profile before it can generate honest documents, as a guided checklist.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "GET", path: `/api/setup${q(a)}` }),
  },
  {
    name: "seeker_last_night",
    description:
      "What last night's run did for a profile and, when nothing was sent, the one reason why: the run's counts, the steps that failed or were skipped, how many applications went out, how many are waiting for a cover letter, and whether the SEEK session was alive when last checked. Use this when somebody asks what happened overnight or why nothing was sent.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "GET", path: `/api/night${q(a)}` }),
  },
  {
    name: "seeker_queue",
    description:
      "Job ads that passed the offline pre-filter and have not been scored yet, with their full body text. This is the input to scoring. NOTE: a search run through seeker_run_sequence ends by scoring what it found with the deterministic scorer, so straight after a search this is usually empty — pass rescore: true to get those ads back and judge them properly. Your score replaces a keyword match, which is the most useful thing you can do here.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        limit: { type: "number", description: "How many ads to return. Default 25, maximum 200." },
        rescore: {
          type: "boolean",
          description:
            "Include ads that already carry a score. Use this to replace a deterministic score with your own judgement.",
        },
      },
    },
    call: (a) => ({
      method: "GET",
      path: `/api/queue${q(
        a,
        [
          typeof a.limit === "number" ? `limit=${String(Math.floor(a.limit))}` : "",
          a.rescore === true ? "rescore=1" : "",
        ]
          .filter((part) => part !== "")
          .join("&"),
      )}`,
    }),
  },
  {
    name: "seeker_jobs",
    description:
      "Ads that have already been scored, highest first: id, title, company, score, who scored it, and status. Returns the top 50 by default — a real board runs to thousands and the whole list is not readable.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        limit: { type: "number", description: "How many to return, highest score first. Default 50." },
        min_score: { type: "number", description: "Only roles at or above this score." },
      },
    },
    call: (a) => ({ method: "GET", path: `/api/jobs${q(a)}` }),
  },
  {
    name: "seeker_job",
    description: "One scored role in full: the evaluation, the original ad, and its timeline.",
    inputSchema: {
      type: "object",
      properties: { ...PROFILE_ARG, id: { type: "string", description: "The job id." } },
      required: ["id"],
    },
    call: (a) => ({
      method: "GET",
      path: `/api/jobs/${encodeURIComponent(String(a.id ?? ""))}${q(a)}`,
    }),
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
    call: (a) => ({ method: "GET", path: `/api/special-requests${q(a)}` }),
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
    call: (a) => ({
      method: "POST",
      path: `/api/special-requests/${encodeURIComponent(String(a.id ?? ""))}/result${q(a)}`,
      body: { summary: a.summary, job_ids: a.job_ids, notes: a.notes, not_read: a.not_read, queued: a.queued, completed_by: a.completed_by },
    }),
  },
  {
    name: "seeker_write_evaluations",
    description:
      "Write scored evaluations. The batch is checked against the Source of Truth and refused whole if any claim is unsupported — a 422 is the guardrails working, and nothing repairs a refused batch.",
    inputSchema: {
      type: "object",
      properties: { ...PROFILE_ARG, evaluations: { type: "array", items: { type: "object" } } },
      required: ["evaluations"],
    },
    call: (a) => ({
      method: "POST",
      path: `/api/evaluations${q(a)}`,
      body: { evaluations: a.evaluations },
    }),
  },
  {
    name: "seeker_write_cover_letters",
    description:
      "Write cover letters. Refused whole if any paragraph is unsupported or reads as machine-written.",
    inputSchema: {
      type: "object",
      properties: { ...PROFILE_ARG, letters: { type: "array", items: { type: "object" } } },
      required: ["letters"],
    },
    call: (a) => ({ method: "POST", path: `/api/cover-letters${q(a)}`, body: { letters: a.letters } }),
  },
  {
    name: "seeker_steps",
    description: "Which pipeline steps and sequences this server will run.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "GET", path: `/api/run${q(a)}` }),
  },
  {
    name: "seeker_run_step",
    description: "Run one pipeline step. Nothing that applies to a job can be run this way.",
    inputSchema: {
      type: "object",
      properties: { ...PROFILE_ARG, step: { type: "string" } },
      required: ["step"],
    },
    call: (a) => ({
      method: "POST",
      path: `/api/run/${encodeURIComponent(String(a.step ?? ""))}${q(a)}`,
    }),
  },
  {
    name: "seeker_run_sequence",
    description: "Run a named sequence of steps, such as a whole search.",
    inputSchema: {
      type: "object",
      properties: { ...PROFILE_ARG, sequence: { type: "string" } },
      required: ["sequence"],
    },
    call: (a) => ({
      method: "POST",
      path: `/api/run/sequence/${encodeURIComponent(String(a.sequence ?? ""))}${q(a)}`,
    }),
  },
  {
    name: "seeker_search_settings",
    description: "What this profile is searching for, and on which boards.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "GET", path: `/api/search-config${q(a)}` }),
  },
  {
    name: "seeker_uploads",
    description:
      "The person's own uploaded documents, as text. Read them to help write USER.md. Nothing generated may quote one: a fact that is only here has not been recorded yet.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "GET", path: `/api/uploads${q(a)}` }),
  },
  {
    name: "seeker_append_blocks",
    description:
      "Append achievement blocks to a profile's USER.md. Only ever appends. Show the person the exact text first; leave [PLACEHOLDER] rather than inventing a value.",
    inputSchema: {
      type: "object",
      properties: { ...PROFILE_ARG, markdown: { type: "string" } },
      required: ["markdown"],
    },
    call: (a) => ({ method: "POST", path: `/api/sot/append${q(a)}`, body: { markdown: a.markdown } }),
  },
  {
    name: "seeker_apply_limits",
    description:
      "The standing auto-apply policy: whether applying is on, how many a day, the pause between them, the score floor, how many forms a run may read, which role families it sends and in what order, whether it skips roles in another discipline, and how long it leaves an employer alone after applying. Quote `effectiveDailyCap`, not `dailyCap` -- the autopilot enforces the smaller of the daily and per-board caps.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "GET", path: `/api/settings/policy${q(a)}` }),
  },
  {
    name: "seeker_set_apply_limits",
    description:
      "Change the limits in the standing policy: applications a day, the pause between them, forms per run, the score floor. It cannot turn applying on -- `enabled` and consent are not fields here and must not be added, because that act needs a person reading what it means on the website. Everything here is a limit, and raising one removes a stop rather than causing an application. `dailyCap` is the total for the day and counts what has already been sent.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_ARG,
        dailyCap: { type: "integer", description: "Applications a day, 0-100, counted from the ledger." },
        perBoardDailyCap: {
          type: "object",
          description: 'Per-board ceiling under dailyCap, as {"seek": 8}. Omit it and it follows dailyCap.',
        },
        betweenApplicationsSeconds: {
          type: "object",
          description: 'The pause between applications, as {"min": 90, "max": 300}. 0-86400, min <= max.',
          properties: { min: { type: "integer" }, max: { type: "integer" } },
        },
        maxFormReadsPerRun: {
          type: "integer",
          description:
            "Forms one run may open, 1-200. A skipped role still costs a read and no daily slot, so raising dailyCap alone stops the run on the wrong limit.",
        },
        minScore: { type: "integer", description: "Score floor, 0-100." },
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
            "Hold an ad that sets its own application test (a word to include, a link in the letter, selection criteria) instead of sending it. The role stays on the board for a person. It can only stop applications.",
        },
        onlyFamilies: {
          type: "array",
          items: { type: "string", enum: [...FAMILY_IDS] },
          description:
            "Send only roles in these families, and read them in this order (the first is read first). An empty list sends every family. A role left out stays on the board for a person. It can only stop applications.",
        },
        skipOtherDisciplines: {
          type: "boolean",
          description:
            "Skip a role in another discipline whose degree the person lacks, such as an accountant role for a software graduate. The role stays on the board. It can only stop applications.",
        },
        skipSalesTitles: {
          type: "boolean",
          description:
            "Skip a role whose title names sales work: selling, business development, account management, telesales. Customer service, sales operations and shop-floor sales assistant roles are not skipped, and prepare stops writing for skipped roles too. The role stays on the board. It can only stop applications.",
        },
        duplicateCooldownDays: { type: "integer", description: "Days before re-applying, 0-3650." },
        employerCooldownDays: {
          type: "integer",
          description:
            "Days after applying to an employer before another role there may be applied to, 0-3650; 0 turns it off. Stops one agency being applied to ten times in a row. It can only stop applications.",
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
    call: (a) => {
      const body: Record<string, unknown> = {};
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
        if (a[field] !== undefined) body[field] = a[field];
      }
      // The autopilot enforces `min(dailyCap, perBoardDailyCap.seek)`, so a
      // request that moved only the first would raise a number on screen and
      // change nothing at all. Kept identical to the stdio bridge.
      if (body.dailyCap !== undefined && body.perBoardDailyCap === undefined) {
        body.perBoardDailyCap = { seek: body.dailyCap };
      }
      return { method: "PUT", path: `/api/settings/policy${q(a)}`, body };
    },
  },
  {
    name: "seeker_validate",
    description: "Run the guardrail checks over everything written for a profile.",
    inputSchema: { type: "object", properties: { ...PROFILE_ARG } },
    call: (a) => ({ method: "POST", path: `/api/validate${q(a)}` }),
  },
];

const BY_NAME = new Map(HTTP_TOOLS.map((t) => [t.name, t]));

/** The protocol version this speaks. */
const PROTOCOL = "2024-11-05";

interface JsonRpc {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

/**
 * Answer one MCP request.
 *
 * The token arrives as `x-api-key`, which is what a hosted MCP client sends, and
 * is passed straight back to this server's own API as a bearer token — so the
 * caller reaches exactly the profiles their account owns and nothing else. It is
 * never inspected here: whether it is valid is the auth layer's answer, and
 * duplicating that judgement is how the two come to disagree.
 */
export async function postMcp(req: Request, res: Response): Promise<void> {
  const message = (req.body ?? {}) as JsonRpc;
  const id = message.id ?? null;
  const key =
    (req.header("x-api-key") ?? req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "").trim();

  const reply = (result: unknown): void => {
    res.json({ jsonrpc: "2.0", id, result });
  };

  switch (message.method) {
    case "initialize":
      reply({
        protocolVersion: PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: "seeker", version: "1.0.0" },
      });
      return;

    // Notifications carry no id and expect no answer. Replying to one puts a
    // response with a null id on the wire, which some clients treat as a
    // protocol error against a request they never made.
    case "notifications/initialized":
      res.status(202).end();
      return;

    case "tools/list":
      reply({
        tools: HTTP_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
      return;

    case "tools/call": {
      const tool = BY_NAME.get(message.params?.name ?? "");
      if (!tool) {
        res.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `No such tool: ${String(message.params?.name)}` },
        });
        return;
      }
      if (key === "") {
        // A tool error rather than a protocol one, so the model reads it and can
        // say what is wrong instead of reporting that the server broke.
        reply({
          content: [
            {
              type: "text",
              text: "No token. Send your Seeker access token as an x-api-key header.",
            },
          ],
          isError: true,
        });
        return;
      }

      const args = message.params?.arguments ?? {};
      const { method, path, body } = tool.call(args);
      try {
        const port = process.env.PORT ?? "8082";
        const upstream = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${key}`,
            accept: "application/json",
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await upstream.text();
        let formattedText = text;
        // The board, cut down to something a model can actually read.
        //
        // `/api/jobs` answers with every field of every evaluation, which is what
        // the dashboard wants and is unusable here: measured on a real account it
        // came back as 85,184 characters on one line, over the tool-result limit,
        // and the model fell back to shell tricks to parse a spilled file. On
        // danny's board it would be several megabytes.
        //
        // Sorted by score and capped rather than truncated arbitrarily, because
        // the first thing anybody asks this for is "what is worth looking at",
        // and the total is reported so a caller cannot mistake the top 50 for the
        // whole board -- the same rule `seeker_queue` already follows with
        // `returned` and `total_pending`.
        if (tool.name === "seeker_jobs" && upstream.ok) {
          try {
            const parsed: unknown = JSON.parse(text);
            const rows = Array.isArray(parsed)
              ? (parsed as Array<Record<string, unknown>>)
              : ((parsed as { jobs?: Array<Record<string, unknown>> }).jobs ?? null);
            if (rows !== null) {
              const min = typeof args.min_score === "number" ? args.min_score : -1;
              const limit =
                typeof args.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : 50;
              const eligible = rows.filter(
                (j) => typeof j.fitness_score !== "number" || j.fitness_score >= min,
              );
              const compact = eligible
                .slice()
                .sort((a, b) => Number(b.fitness_score ?? 0) - Number(a.fitness_score ?? 0))
                .slice(0, limit)
                .map((j) => ({
                  id: j.id,
                  job_title: j.job_title,
                  company: j.company,
                  fitness_score: j.fitness_score,
                  scored_by: j.scored_by ?? null,
                  status: j.status,
                  date_found: j.date_found,
                }));
              formattedText = JSON.stringify(
                {
                  returned: compact.length,
                  total_on_board: rows.length,
                  matching_filter: eligible.length,
                  jobs: compact,
                },
                null,
                2,
              );
            }
          } catch {
            // Keep the original text. A board that cannot be parsed is still
            // better handed over whole than replaced with a guess about it.
          }
        }
        // A refusal is content, not a failure. A 422 from the write endpoints is
        // the guardrails working, and the model needs to read the reason — see
        // CLAUDE.md on why nothing may repair a refused batch.
        reply({
          content: [{ type: "text", text: formattedText === "" ? String(upstream.status) : formattedText }],
          isError: !upstream.ok,
        });
      } catch (err) {
        reply({
          content: [
            { type: "text", text: err instanceof Error ? err.message : String(err) },
          ],
          isError: true,
        });
      }
      return;
    }

    default:
      res.json({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not implemented: ${String(message.method)}` },
      });
  }
}

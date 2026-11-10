// A stand-in for the `claude` CLI, for tests of the claude-cli route.
//
// `fakeClaude` returns a spawn function with the shape of `child_process.spawn`
// and records every call: the command, each argv entry as it was passed, the
// spawn options, and what was written to stdin. The child it hands back is an
// EventEmitter with PassThrough streams, so the code under test reads it exactly
// as it reads a real process: stdout, stderr, then `close` with an exit code.
//
// The test's handler sees the call once stdin has ended (the prompt is complete)
// and says what the CLI printed and how it exited. `hang` leaves the child
// running until it is killed, for the timeout; `startError` makes the spawn fail
// the way a missing binary does.
//
// No runtime import of anything under src/: a test sets SEEKER_ROOT before it
// imports the pipeline, and a module imported here would fix the paths first.

import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

export interface FakeCall {
  command: string;
  args: string[];
  options: SpawnOptions;
  /** What the code under test wrote to stdin: the prompt. */
  stdin: string;
  /** Whether the code under test killed the child. */
  killed: boolean;
  /** The value of a flag, or undefined when it was not passed. */
  flag: (name: string) => string | undefined;
  /** Whether a flag was passed at all. */
  has: (name: string) => boolean;
}

export interface FakeReply {
  stdout?: string;
  stderr?: string;
  code?: number;
  /** Never exit on its own: only a kill ends it. */
  hang?: boolean;
  /** Fail to start, as `spawn` does for a binary that is not there. */
  startError?: string;
}

export type FakeSpawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/** The JSON `claude -p --output-format json` prints, with the fields a test cares about. */
export function cliResult(fields: {
  result: string;
  is_error?: boolean;
  subtype?: string;
  usage?: Record<string, unknown>;
  api_error_status?: number | null;
  num_turns?: number;
}): string {
  return JSON.stringify({
    type: "result",
    subtype: fields.subtype ?? "success",
    is_error: fields.is_error ?? false,
    result: fields.result,
    num_turns: fields.num_turns ?? 1,
    total_cost_usd: 0.42,
    api_error_status: fields.api_error_status ?? null,
    usage: fields.usage ?? {
      input_tokens: 10,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 200,
      output_tokens: 300,
      server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
    },
  });
}

export function fakeClaude(handler: (call: FakeCall) => FakeReply): { spawn: FakeSpawn; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const spawn: FakeSpawn = (command, args, options) => {
    const argv = [...args];
    const call: FakeCall = {
      command,
      args: argv,
      options,
      stdin: "",
      killed: false,
      flag: (name) => {
        const i = argv.indexOf(name);
        return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
      },
      has: (name) => argv.includes(name),
    };
    calls.push(call);

    const child = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      kill: (signal?: NodeJS.Signals | number) => boolean;
      pid: number;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 4242;
    let closed = false;
    const close = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (closed) return;
      closed = true;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit("close", code, signal));
    };
    child.kill = (signal?: NodeJS.Signals | number): boolean => {
      call.killed = true;
      close(null, typeof signal === "string" ? signal : "SIGTERM");
      return true;
    };

    let input = "";
    child.stdin.on("data", (chunk: Buffer) => {
      input += chunk.toString();
    });
    child.stdin.on("finish", () => {
      call.stdin = input;
      const reply = handler(call);
      if (reply.startError !== undefined) {
        const err = Object.assign(new Error(`spawn ${command} ${reply.startError}`), { code: reply.startError });
        setImmediate(() => child.emit("error", err));
        return;
      }
      if (reply.hang === true) return;
      if (reply.stdout !== undefined) child.stdout.write(reply.stdout);
      if (reply.stderr !== undefined) child.stderr.write(reply.stderr);
      close(reply.code ?? 0, null);
    });
    return child as unknown as ChildProcess;
  };
  return { spawn, calls };
}

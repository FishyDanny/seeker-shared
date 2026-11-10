// Trying a flaky call again before giving up, and saying what went wrong.
//
// Added for the mailbox scan. On 15 October 2026 the 07:15 scan exited with
// "could not read the mailbox" and an error cut off at 200 characters -- the
// command line, with nothing of what Himalaya said. The same listing run by
// hand twenty minutes later took ten seconds and returned 2,052 messages. One
// refused connection cost the whole scan, and a phone-screen invitation that
// arrived at 05:52 waited for the next one.

/** How long to wait before each further attempt. Two delays mean three attempts. */
export interface RetryOptions {
  delaysMs: number[];
  /** Told about each failure that will be retried, with the wait before the next attempt. */
  onRetry?: (failedAttempt: number, err: unknown, waitMs: number) => void;
  /** Replaced by tests, so they do not wait. */
  sleep?: (ms: number) => Promise<void>;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run `work`, retrying after each listed delay; the last failure is thrown as it was. */
export async function withRetries<T>(work: () => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? wait;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (err) {
      const delay = options.delaysMs[attempt - 1];
      if (delay === undefined) throw err;
      options.onRetry?.(attempt, err, delay);
      await sleep(delay);
    }
  }
}

/** The part of a failed `execFile` this reads. */
interface ExecFailure extends Error {
  stderr?: string | Buffer;
}

/** The longest stretch of a command's own error output worth printing. */
const STDERR_LIMIT = 1200;

/**
 * A failed command, described by what it said rather than only by what was run.
 *
 * Node's message for a failed `execFile` starts with "Command failed:" and the
 * whole command line, so cutting it short keeps the command and drops the
 * reason. The command's stderr is the reason, and its end is where a tool says
 * what finally went wrong.
 */
export function describeExecError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const stderr = (err as ExecFailure).stderr;
  const said = (typeof stderr === "string" ? stderr : stderr?.toString("utf8") ?? "").trim();
  if (said === "") return err.message;
  const command = err.message.split(/\r?\n/)[0] ?? err.message;
  const tail = said.length > STDERR_LIMIT ? `...${said.slice(-STDERR_LIMIT)}` : said;
  return `${command}\n  ${tail.replace(/\r?\n/g, "\n  ")}`;
}

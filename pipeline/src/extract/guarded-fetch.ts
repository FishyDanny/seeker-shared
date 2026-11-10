// The one fetch for pages nobody on this install chose, and the robots.txt check
// that goes with it.
//
// Research reads pages an advertisement linked and pages a model cited. Both
// came out of text this install did not write, so the address in them cannot be
// trusted to be a public one: a link can name a host that answers with a LAN
// address, or redirect into one, and a server that fetched it would be reading
// the operator's own network on a stranger's say-so.
//
// So every hop is resolved and checked before it is requested, a private
// address is refused, and a redirect chain is bounded at four hops. This was
// `guardedFetch` in `research-company.ts`; it lives here so the research step's
// quote verification (`research/verify.ts`) uses the very same function rather
// than a copy that could drift.
//
// ## The address checked is the address connected to
//
// Checking a name and then fetching the name is two resolutions, and a name with
// a short TTL can answer a public address to the first and a LAN address to the
// second (DNS rebinding). The check in `guardedFetch` is therefore only the
// first line: the default `fetch` is a request built on `node:http` and
// `node:https` that resolves the name itself, once, through `guardedLookup`,
// refuses any private answer, and hands the socket the very addresses it
// checked. The TLS server name and the Host header stay the host name, so
// certificates still verify and virtual hosts still answer. An address typed as
// the host never reaches a resolver, so it is checked directly.
//
// The resolver and the fetch are parameters (`FetchDeps`) so a test can say what
// a name resolves to and what a URL answers without touching the network.

import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import { pipeline, type Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isDisallowed, parseRobots } from "./getro.js";
import { USER_AGENT } from "./http.js";

/** What a fetch needs from the outside world. The defaults are the real ones. */
export interface FetchDeps {
  lookup: (host: string) => Promise<Array<{ address: string }>>;
  fetch: typeof fetch;
}

export type GuardedResult = { ok: true; text: string; finalUrl: string } | { ok: false; why: string };

/** The most requests made for one URL, the redirects it leads to included. */
const MAX_HOPS = 4;

/**
 * The most body bytes read from one response, after any decompression.
 *
 * `guardedFetch` keeps a million characters, and a character is at most four
 * bytes, so this is never less than it keeps. It exists so that a hostile server
 * (or a gzip bomb) is cut off at the cap and not read into memory whole.
 */
const MAX_BODY_BYTES = 4_000_000;

/** For a request made with no deadline of its own; `guardedFetch` always sets 15 s. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Whether four IPv4 octets are on a private, loopback, link-local, shared or multicast network. */
function privateV4(a: number, b: number): boolean {
  return (
    a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  );
}

/**
 * An IPv6 address as its eight 16-bit groups, or null when it is not one. A
 * zone index (`%eth0`) is dropped, and a dotted IPv4 tail is two groups, so
 * every way of writing one address reads as the same eight numbers.
 */
function ipv6Groups(address: string): number[] | null {
  // The zone is taken off before `isIP` is asked: some Node versions answer 6
  // for a zoned address and some 0, and this way the answer is the same.
  const bare = address.split("%")[0] ?? "";
  if (isIP(bare) !== 6) return null;
  let head = bare;
  const tail: number[] = [];
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (dotted !== null) {
    const [a, b, c, d] = dotted.slice(1, 5).map(Number) as [number, number, number, number];
    tail.push((a << 8) | b, (c << 8) | d);
    head = bare.slice(0, bare.length - dotted[0].length);
    if (head.endsWith(":") && !head.endsWith("::")) head = head.slice(0, -1);
  }
  const halves = head.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (text: string): number[] => (text === "" ? [] : text.split(":").map((g) => Number.parseInt(g, 16)));
  const left = groupsOf(halves[0] ?? "");
  const right = halves.length === 2 ? groupsOf(halves[1] ?? "") : [];
  const fill = 8 - tail.length - left.length - right.length;
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return null;
  const groups = [...left, ...new Array<number>(halves.length === 2 ? fill : 0).fill(0), ...right, ...tail];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** Whether eight IPv6 groups are on a network a fetch must never reach. */
function privateV6(g: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const v4 = (): boolean => privateV4(g6 >> 8, g6 & 0xff);
  const zeroTo = (n: number): boolean => g.slice(0, n).every((x) => x === 0);
  if (zeroTo(8)) return true; // ::
  if (zeroTo(7) && g7 === 1) return true; // ::1
  if (zeroTo(5) && g5 === 0xffff) return true; // ::ffff:a.b.c.d, IPv4-mapped: never fetched as IPv6
  if (zeroTo(6)) return true; // ::a.b.c.d, IPv4-compatible (deprecated), and nothing public lives there
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10, link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10, site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8, multicast
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true; // 64:ff9b:1::/48, local-use NAT64
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return v4(); // 64:ff9b::/96, NAT64
  if (g0 === 0x2002) return privateV4(g1 >> 8, g1 & 0xff); // 2002::/16, 6to4: the IPv4 address is in the second and third groups
  return false;
}

/** The addresses this host itself answers on, read at most once a minute. */
let ownAddresses: { at: number; v4: Set<string>; v6: Set<string> } | null = null;

function ownAddress(address: string, groups: readonly number[] | null): boolean {
  const now = Date.now();
  if (ownAddresses === null || now - ownAddresses.at > 60_000) {
    const v4 = new Set<string>();
    const v6 = new Set<string>();
    for (const entry of Object.values(networkInterfaces()).flat()) {
      if (entry === undefined || entry === null) continue;
      if (isIP(entry.address) === 4) v4.add(entry.address);
      const own = ipv6Groups(entry.address);
      if (own !== null) v6.add(own.join(":"));
    }
    ownAddresses = { at: now, v4, v6 };
  }
  return groups === null ? ownAddresses.v4.has(address) : ownAddresses.v6.has(groups.join(":"));
}

/**
 * Whether an address is one a fetch of a page nobody on this install chose must
 * never reach: a private, loopback, link-local, shared or multicast network, an
 * IPv6 address that carries a private IPv4 one (mapped, compatible, NAT64,
 * 6to4), or an address of this host itself.
 *
 * Until 22 October 2026 the IPv6 half compared the text, so `fe90::1` (still
 * link-local), `0:0:0:0:0:0:0:1` (loopback written in full), site-local,
 * NAT64 and 6to4 to a LAN address all passed, and so did the host's own global
 * address, which no blocklisted range holds (final review A, finding 16). The
 * address is read as numbers now. The host's own addresses come from its
 * interfaces: inside a container that is the container's own, not the Pi's,
 * whose bridge network gives it no global IPv6 route to reach in any case.
 * Text that is not an address keeps the old textual test, so nothing that was
 * refused before is let through.
 */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    return privateV4(a, b) || ownAddress(address, null);
  }
  const groups = ipv6Groups(address);
  if (groups !== null) return privateV6(groups) || ownAddress(address, groups);
  const l = address.toLowerCase();
  return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80") || l.startsWith("::ffff:");
}

// --- the request that connects to the address it checked -------------------------

function refusal(message: string, code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(message);
  error.code = code;
  return error;
}

/**
 * A `lookup` for a socket that answers only with addresses it has checked.
 *
 * The socket connects to what this hands back, so there is no second
 * resolution to rebind. It refuses when the resolver fails, answers nothing,
 * answers something that is not an IP address, or answers with any private
 * address among its answers (one is enough: a socket trying each in turn would
 * reach it). It answers in whichever shape the caller asked for, because Node's
 * connection code asks for the full list when it tries both address families.
 */
export function guardedLookup(resolve: FetchDeps["lookup"]): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (answers) => {
        if (answers.length === 0 || answers.some((a) => isIP(a.address) === 0)) {
          callback(refusal(`${hostname} does not resolve`, "ENOTFOUND"), "");
          return;
        }
        if (answers.some((a) => isPrivateAddress(a.address))) {
          callback(refusal(`${hostname} resolves to a private address`, "EACCES"), "");
          return;
        }
        const wantedFamily = options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : options.family;
        const usable = answers
          .map((a) => ({ address: a.address, family: isIP(a.address) }))
          .filter((a) => (wantedFamily === 4 || wantedFamily === 6 ? a.family === wantedFamily : true));
        const first = usable[0];
        if (first === undefined) {
          callback(refusal(`${hostname} has no address of the family asked for`, "ENOTFOUND"), "");
          return;
        }
        if (options.all === true) callback(null, usable);
        else callback(null, first.address, first.family);
      },
      (err: unknown) => {
        callback(err instanceof Error ? err : refusal(String(err), "ENOTFOUND"), "");
      },
    );
  };
}

/** Responses with no body by definition, whatever the server sends after the headers. */
const NO_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/** Take the bytes of a body, stopping at `maxBytes`; a short read is an error, a long one is cut. */
function collect(source: Readable, response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      response.destroy();
      if (error === undefined) resolve(Buffer.concat(chunks));
      else reject(error);
    };
    source.on("data", (chunk: Buffer) => {
      if (size + chunk.length >= maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - size));
        size = maxBytes;
        source.destroy();
        finish();
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    source.on("end", () => finish());
    source.on("error", (error) => finish(error));
    // A connection that closes before the body ends (an abort, a reset) emits
    // 'close' without 'end', and without this it would never settle.
    source.on("close", () => finish(new Error("the connection closed before the body ended")));
  });
}

/**
 * A Node HTTP response as a fetch `Response`.
 *
 * A redirect (and any status that has no body) is returned without reading one:
 * only its headers are wanted. Anything else is read up to `maxBytes`, after
 * gzip, deflate or brotli is undone, and cut there if longer. A coding it cannot
 * undo is an error rather than text that looks like a page.
 */
export async function responseFromNode(res: IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<Response> {
  const status = res.statusCode ?? 0;
  const headers = new Headers();
  for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
    try {
      headers.append(res.rawHeaders[i] as string, res.rawHeaders[i + 1] as string);
    } catch {
      // A header a Response cannot carry. None is needed to follow a redirect or read a page.
    }
  }
  const statusText = res.statusMessage ?? "";

  if ((status >= 300 && status < 400) || NO_BODY_STATUSES.has(status)) {
    res.destroy();
    return new Response(null, { status, statusText, headers });
  }

  const encoding = (res.headers["content-encoding"] ?? "").trim().toLowerCase();
  let source: Readable = res;
  if (encoding !== "" && encoding !== "identity") {
    const decoder =
      encoding === "gzip" || encoding === "x-gzip"
        ? createGunzip()
        : encoding === "deflate"
          ? createInflate()
          : encoding === "br"
            ? createBrotliDecompress()
            : null;
    if (decoder === null) {
      res.destroy();
      throw new Error(`unsupported content-encoding: ${encoding.slice(0, 40)}`);
    }
    // pipeline, not pipe: an error or an abort on the response has to reach the
    // decoder, or the read below never ends.
    pipeline(res, decoder, () => undefined);
    source = decoder;
    headers.delete("content-encoding");
    headers.delete("content-length");
  }

  const body = await collect(source, res, maxBytes);
  return new Response(new Uint8Array(body), { status, statusText, headers });
}

/**
 * A GET that connects only to addresses `resolve` answered and this module
 * checked. See the header: this is what closes the gap between checking a name
 * and connecting to it.
 *
 * It is a transport for `guardedFetch`, so it is GET (and HEAD) only, follows no
 * redirect (`guardedFetch` does, hop by hop), sends no credentials and refuses a
 * URL that carries any.
 */
export function createPinnedFetch(resolve: FetchDeps["lookup"] = (host) => dnsLookup(host, { all: true })): typeof fetch {
  const lookup = guardedLookup(resolve);
  return (input, init) =>
    new Promise<Response>((done, fail) => {
      let url: URL;
      try {
        url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      } catch {
        fail(new TypeError("not a URL"));
        return;
      }
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        fail(new TypeError("not http"));
        return;
      }
      if (method !== "GET" && method !== "HEAD") {
        fail(new TypeError(`${method} is not sent by the pinned fetch`));
        return;
      }
      if (init?.body !== undefined && init.body !== null) {
        fail(new TypeError("a body is not sent by the pinned fetch"));
        return;
      }
      if (url.username !== "" || url.password !== "") {
        fail(new TypeError("a URL with credentials is not fetched"));
        return;
      }

      // An address typed as the host is never looked up, so the lookup that
      // refuses a private answer would never see it.
      const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
      const isLiteral = isIP(hostname) !== 0;
      if (isLiteral && isPrivateAddress(hostname)) {
        fail(refusal(`${hostname} is a private address`, "EACCES"));
        return;
      }

      const headers: Record<string, string> = {};
      try {
        new Headers(init?.headers).forEach((value, name) => {
          headers[name] = value;
        });
      } catch (err: unknown) {
        fail(err instanceof Error ? err : new TypeError("bad headers"));
        return;
      }
      // Asked for, and undone in responseFromNode: a server may compress whatever
      // it likes when told nothing, and fetch always asked.
      headers["accept-encoding"] = "gzip, deflate, br";
      headers.connection = "close";

      const options: RequestOptions = {
        protocol: url.protocol,
        hostname,
        port: url.port === "" ? undefined : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        lookup,
        // One connection for one request: nothing pooled, nothing left open.
        agent: false,
        signal: init?.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        // The name, as the server expects to see it, for SNI and certificate
        // checks. A server name is never an address.
        ...(isLiteral ? {} : { servername: hostname }),
      };
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = send(options, (res) => {
        responseFromNode(res).then(done, fail);
      });
      req.on("error", fail);
      req.end();
    });
}

const DEFAULT_DEPS: FetchDeps = {
  lookup: (host) => dnsLookup(host, { all: true }),
  fetch: createPinnedFetch(),
};

// --- the guarded fetch ------------------------------------------------------------

/**
 * Fetch a page, refusing what must not be fetched.
 *
 * Every hop is resolved and checked before it is requested: a public name
 * that answers with a private address, or a redirect into the LAN, is refused.
 * The answer is a result, never a throw, so a caller that forgets a try block
 * does not lose a night's run to one bad link.
 */
export async function guardedFetch(url: string, deps: FetchDeps = DEFAULT_DEPS): Promise<GuardedResult> {
  let current = url;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return { ok: false, why: "not a URL" };
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, why: "not http" };
    if (parsed.username !== "" || parsed.password !== "") return { ok: false, why: "a URL with credentials is not fetched" };
    try {
      const addresses = await deps.lookup(parsed.hostname);
      if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
        return { ok: false, why: `${parsed.hostname} resolves to a private address` };
      }
    } catch {
      return { ok: false, why: `${parsed.hostname} does not resolve` };
    }
    let response: Response;
    try {
      response = await deps.fetch(current, {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": USER_AGENT, accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
      });
    } catch (err: unknown) {
      return { ok: false, why: `request failed: ${String(err).slice(0, 80)}` };
    }
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (next === null || next === "") return { ok: false, why: `redirect with no location (${String(response.status)})` };
      try {
        current = new URL(next, current).toString();
      } catch {
        return { ok: false, why: "redirect to a location that is not a URL" };
      }
      continue;
    }
    if (!response.ok) return { ok: false, why: `HTTP ${String(response.status)}` };
    let text: string;
    try {
      text = (await response.text()).slice(0, 1_000_000);
    } catch (err: unknown) {
      return { ok: false, why: `body unreadable: ${String(err).slice(0, 80)}` };
    }
    return { ok: true, text, finalUrl: current };
  }
  return { ok: false, why: "too many redirects" };
}

/**
 * Whether robots.txt lets this install read a page.
 *
 * Only the wildcard group is consulted, as everywhere else in the pipeline
 * (`parseRobots`), and an `Allow:` line is not, so a path both disallowed and
 * re-allowed reads as disallowed. A site with no robots.txt (404 or 410) permits
 * everything. Any other failure to read it refuses: an answer that is neither
 * "yes" nor "there is no file" is not permission, and a host that cannot be
 * reached for its robots.txt should not then be asked for its pages.
 *
 * robots.txt is fetched through `guardedFetch`, so it gets the same address
 * checks as the page it guards.
 */
export async function robotsAllow(url: string, deps: FetchDeps = DEFAULT_DEPS): Promise<{ ok: boolean; why: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, why: "not a URL" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, why: "not http" };
  const robots = await guardedFetch(`${parsed.origin}/robots.txt`, deps);
  if (!robots.ok) {
    if (/^HTTP (404|410)$/.test(robots.why)) return { ok: true, why: "no robots.txt" };
    return { ok: false, why: `robots.txt unreadable (${robots.why})` };
  }
  // The path and the query string together: that is what a rule such as
  // "Disallow: /*?session=" is written against.
  const target = `${parsed.pathname}${parsed.search}`;
  if (isDisallowed(target, parseRobots(robots.text))) {
    return { ok: false, why: `robots.txt disallows ${parsed.pathname === "/" ? "the homepage" : parsed.pathname}` };
  }
  return { ok: true, why: "robots.txt allows it" };
}

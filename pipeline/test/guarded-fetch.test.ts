// The one guarded fetch, and the robots.txt check that goes with it.
//
// Research reads pages a model or an advertisement pointed at, so everything
// that fetches for it goes through one function that resolves every hop before
// requesting it and refuses a private address: a public name that answers with
// a LAN address, or a redirect into one, must not reach the network. robots.txt
// is read first and a refusal to read it is a refusal to fetch.
//
// Nothing here touches the network. `FetchDeps` is injected, and the fake
// records every URL it was asked for so a test can say what was never requested.

import type { IncomingMessage } from "node:http";
import net from "node:net";
import { Readable } from "node:stream";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import type { FetchDeps } from "../src/extract/guarded-fetch.js";
import { networkInterfaces } from "node:os";
import { createPinnedFetch, guardedFetch, guardedLookup, isPrivateAddress, responseFromNode, robotsAllow } from "../src/extract/guarded-fetch.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, extra = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` -- ${extra}` : ""}`);
  }
}

/** A reply: a status and a body, or for a 3xx the Location to send. */
type Reply = [status: number, bodyOrLocation: string];

interface Fake {
  deps: FetchDeps;
  /** Every URL the fake fetch was asked for, in order. */
  fetched: string[];
}

/**
 * Hosts map to the address they resolve to (several allowed). A host not listed
 * does not resolve. A URL not listed answers 404 with nothing in it.
 */
function makeDeps(hosts: Record<string, string | string[]>, replies: Record<string, Reply> = {}): Fake {
  const fetched: string[] = [];
  const deps: FetchDeps = {
    lookup: async (host) => {
      const address = hosts[host];
      if (address === undefined) throw new Error(`ENOTFOUND ${host}`);
      return (Array.isArray(address) ? address : [address]).map((a) => ({ address: a }));
    },
    fetch: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetched.push(url);
      const [status, body] = replies[url] ?? [404, ""];
      if (status >= 300 && status < 400) return new Response(null, { status, headers: { location: body } });
      return new Response(body, { status });
    },
  };
  return { deps, fetched };
}

const publicHosts = { "ok.example": "93.184.216.34" };

console.log("\nA public name that resolves privately, or redirects there, is never requested\n");
{
  const evil = makeDeps({ "evil.example": "10.0.0.5" });
  const result = await guardedFetch("https://evil.example/", evil.deps);
  check("a public name resolving privately is refused", !result.ok && /private address/.test(result.why), JSON.stringify(result));
  check("and nothing was requested", evil.fetched.length === 0, evil.fetched.join(","));

  const lan = makeDeps(
    { "ok.example": "93.184.216.34", "lan.example": "192.168.1.2" },
    { "https://ok.example/a": [302, "https://lan.example/"] },
  );
  const redirected = await guardedFetch("https://ok.example/a", lan.deps);
  check("a redirect into the LAN is refused", !redirected.ok && /lan\.example/.test(redirected.why), JSON.stringify(redirected));
  check("the LAN host was never requested", !lan.fetched.some((u) => u.includes("lan.example")), lan.fetched.join(","));
  check("the first hop was", lan.fetched[0] === "https://ok.example/a");

  const mixed = makeDeps({ "split.example": ["93.184.216.34", "127.0.0.1"] });
  check("a name with any private address among its answers is refused", !(await guardedFetch("https://split.example/", mixed.deps)).ok);

  const nowhere = makeDeps({});
  const gone = await guardedFetch("https://nowhere.example/", nowhere.deps);
  check("a name that does not resolve is refused", !gone.ok && /does not resolve/.test(gone.why), JSON.stringify(gone));

  const empty = makeDeps({ "empty.example": [] });
  check("a name that resolves to nothing is refused, not read as public", !(await guardedFetch("https://empty.example/", empty.deps)).ok);

  const literal = makeDeps({ "127.0.0.1": "127.0.0.1" });
  check("an address typed as the host is checked like any other", !(await guardedFetch("http://127.0.0.1/", literal.deps)).ok);
}

console.log("\nProtocols, redirects and failures are results, not exceptions\n");
{
  const files = makeDeps({ "ok.example": "93.184.216.34" });
  check("a file: URL is refused", !(await guardedFetch("file:///etc/passwd", files.deps)).ok);
  check("an ftp: URL is refused", !(await guardedFetch("ftp://ok.example/x", files.deps)).ok);
  check("a string that is not a URL is refused", !(await guardedFetch("not a url", files.deps)).ok);
  check("and none of them were requested", files.fetched.length === 0);

  const hop = makeDeps(publicHosts, {
    "https://ok.example/a": [301, "/b"],
    "https://ok.example/b": [302, "https://ok.example/c"],
    "https://ok.example/c": [200, "arrived"],
  });
  const followed = await guardedFetch("https://ok.example/a", hop.deps);
  check("a public redirect chain is followed, relative locations included", followed.ok && followed.text === "arrived", JSON.stringify(followed));
  check("and the final URL is reported", followed.ok && followed.finalUrl === "https://ok.example/c");

  const loop = makeDeps(publicHosts, {
    "https://ok.example/1": [302, "/2"],
    "https://ok.example/2": [302, "/3"],
    "https://ok.example/3": [302, "/4"],
    "https://ok.example/4": [302, "/5"],
    "https://ok.example/5": [200, "too late"],
  });
  const tooMany = await guardedFetch("https://ok.example/1", loop.deps);
  check("four hops are allowed and a fifth is not", !tooMany.ok && /too many redirects/.test(tooMany.why), JSON.stringify(tooMany));
  check("so the fifth URL was never requested", !loop.fetched.includes("https://ok.example/5"));

  const bare = makeDeps(publicHosts, { "https://ok.example/a": [302, ""] });
  const noLocation = await guardedFetch("https://ok.example/a", bare.deps);
  check("a redirect with no Location is a refusal", !noLocation.ok && /no location/.test(noLocation.why), JSON.stringify(noLocation));

  const broken = makeDeps(publicHosts, { "https://ok.example/a": [302, "http://[bad"] });
  let threw = false;
  let brokenResult: Awaited<ReturnType<typeof guardedFetch>> | null = null;
  try {
    brokenResult = await guardedFetch("https://ok.example/a", broken.deps);
  } catch {
    threw = true;
  }
  check("a Location that is not a URL is a refusal, not a throw", !threw && brokenResult !== null && !brokenResult.ok);

  const down = makeDeps(publicHosts, { "https://ok.example/a": [500, "boom"] });
  const serverError = await guardedFetch("https://ok.example/a", down.deps);
  check("an error status is reported as one", !serverError.ok && serverError.why === "HTTP 500", JSON.stringify(serverError));

  const refusingDeps: FetchDeps = {
    lookup: async () => [{ address: "93.184.216.34" }],
    fetch: async () => {
      throw new Error("socket hang up");
    },
  };
  const dropped = await guardedFetch("https://ok.example/a", refusingDeps);
  check("a request that throws is a refusal", !dropped.ok && /request failed/.test(dropped.why), JSON.stringify(dropped));

  const big = makeDeps(publicHosts, { "https://ok.example/big": [200, "x".repeat(1_200_000)] });
  const bigResult = await guardedFetch("https://ok.example/big", big.deps);
  check("a body is cut at a million characters", bigResult.ok && bigResult.text.length === 1_000_000);
}

console.log("\nrobots.txt is read first, and a page it disallows is not read\n");
{
  const disallowed = makeDeps(publicHosts, { "https://ok.example/robots.txt": [200, "User-agent: *\nDisallow: /news/"] });
  const blocked = await robotsAllow("https://ok.example/news/x", disallowed.deps);
  check("a disallowed path is not read", !blocked.ok && /robots\.txt disallows/.test(blocked.why), JSON.stringify(blocked));
  check("robots.txt came from the origin, not from the page's folder", disallowed.fetched[0] === "https://ok.example/robots.txt", disallowed.fetched.join(","));
  check("and the page itself was never requested", !disallowed.fetched.includes("https://ok.example/news/x"));
  check("another path on the same site is allowed", (await robotsAllow("https://ok.example/about", disallowed.deps)).ok);

  const everything = makeDeps(publicHosts, { "https://ok.example/robots.txt": [200, "User-agent: *\nDisallow: /"] });
  const homepage = await robotsAllow("https://ok.example/", everything.deps);
  check("Disallow: / refuses the homepage", !homepage.ok);
  // research-company.ts files this under the employer's research as
  // "<why>; not read", and the wording it has always had must not move.
  check("and says it in the words research has always logged", homepage.why === "robots.txt disallows the homepage", homepage.why);

  const queryRule = makeDeps(publicHosts, { "https://ok.example/robots.txt": [200, "User-agent: *\nDisallow: /*?session="] });
  check("a rule on the query string applies to it", !(await robotsAllow("https://ok.example/p?session=1", queryRule.deps)).ok);
  check("and not to the same page without it", (await robotsAllow("https://ok.example/p", queryRule.deps)).ok);

  const named = makeDeps(publicHosts, { "https://ok.example/robots.txt": [200, "User-agent: Googlebot\nDisallow: /"] });
  check("a rule for another agent does not bind this one", (await robotsAllow("https://ok.example/", named.deps)).ok);

  const missing = makeDeps(publicHosts, { "https://ok.example/robots.txt": [404, ""] });
  check("a 404 robots.txt permits", (await robotsAllow("https://ok.example/x", missing.deps)).ok);
  const gone = makeDeps(publicHosts, { "https://ok.example/robots.txt": [410, ""] });
  check("a 410 robots.txt permits", (await robotsAllow("https://ok.example/x", gone.deps)).ok);

  const failing = makeDeps(publicHosts, { "https://ok.example/robots.txt": [500, "boom"] });
  const unreadable = await robotsAllow("https://ok.example/x", failing.deps);
  check("a robots.txt that errors refuses", !unreadable.ok && unreadable.why === "robots.txt unreadable (HTTP 500)", JSON.stringify(unreadable));
  const forbidden = makeDeps(publicHosts, { "https://ok.example/robots.txt": [403, ""] });
  check("so does a 403, which is not a 404", !(await robotsAllow("https://ok.example/x", forbidden.deps)).ok);

  const unresolved = makeDeps({});
  check("a host that does not resolve refuses", !(await robotsAllow("https://nowhere.example/x", unresolved.deps)).ok);
  const privateHost = makeDeps({ "intranet.example": "10.1.2.3" });
  const privateResult = await robotsAllow("https://intranet.example/x", privateHost.deps);
  check("a private host refuses, and is not asked for anything", !privateResult.ok && privateHost.fetched.length === 0, JSON.stringify(privateResult));

  check("a URL that is not one refuses", !(await robotsAllow("not a url", missing.deps)).ok);
  check("so does a protocol that is not http", !(await robotsAllow("ftp://ok.example/x", missing.deps)).ok);
}

console.log("\nThe socket connects to the address that was checked, not to the name\n");
{
  type Lookup = ReturnType<typeof guardedLookup>;
  interface LookupResult {
    error: NodeJS.ErrnoException | null;
    address: unknown;
    family: number | undefined;
  }

  /** Run the lookup the socket is given and wait for what it calls back with. */
  function runLookup(lookup: Lookup, host: string, options: Parameters<Lookup>[1]): Promise<LookupResult> {
    return new Promise((done) => {
      lookup(host, options, (error, address, family) => done({ error, address, family }));
    });
  }

  const answering = (...addresses: string[]) => async () => addresses.map((address) => ({ address }));

  // The lookup hands the socket exactly what it checked: this is the line that
  // makes the address checked the address connected to.
  const single = await runLookup(guardedLookup(answering("93.184.216.34")), "ok.example", {});
  check("a public answer is handed to the socket as it was checked", single.error === null && single.address === "93.184.216.34" && single.family === 4, JSON.stringify(single));
  const many = await runLookup(guardedLookup(answering("93.184.216.34", "2606:4700::1")), "ok.example", { all: true });
  check(
    "and in the list shape when the socket asks for every address",
    many.error === null && JSON.stringify(many.address) === JSON.stringify([{ address: "93.184.216.34", family: 4 }, { address: "2606:4700::1", family: 6 }]),
    JSON.stringify(many),
  );
  const v6only = await runLookup(guardedLookup(answering("93.184.216.34", "2606:4700::1")), "ok.example", { family: 6, all: true });
  check("a family the socket asked for is the only one returned", JSON.stringify(v6only.address) === JSON.stringify([{ address: "2606:4700::1", family: 6 }]), JSON.stringify(v6only));
  const wrongFamily = await runLookup(guardedLookup(answering("93.184.216.34")), "ok.example", { family: 6 });
  check("and none of that family is a refusal", wrongFamily.error !== null);

  let resolutions = 0;
  const counting = guardedLookup(async () => {
    resolutions += 1;
    return [{ address: "93.184.216.34" }];
  });
  await runLookup(counting, "ok.example", { all: true });
  check("a lookup resolves once, so there is no second answer to differ from the first", resolutions === 1, String(resolutions));

  for (const bad of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "192.168.1.2", "172.16.0.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:192.168.0.1", "::ffff:7f00:1"]) {
    const result = await runLookup(guardedLookup(answering(bad)), "evil.example", { all: true });
    check(`${bad} is refused`, result.error !== null && /private address/.test(result.error.message), JSON.stringify(result.error?.message));
  }
  const oneBad = await runLookup(guardedLookup(answering("93.184.216.34", "10.0.0.5")), "split.example", { all: true });
  check("one private answer among public ones refuses them all", oneBad.error !== null && /private address/.test(oneBad.error.message));
  const none = await runLookup(guardedLookup(answering()), "empty.example", {});
  check("no answer is a refusal", none.error !== null);
  const notAnAddress = await runLookup(guardedLookup(answering("not-an-ip")), "odd.example", {});
  check("an answer that is not an address is a refusal", notAnAddress.error !== null);
  const broken = await runLookup(
    guardedLookup(async () => {
      throw new Error("SERVFAIL");
    }),
    "down.example",
    {},
  );
  check("a resolver that fails is a refusal", broken.error !== null && /SERVFAIL/.test(broken.error.message));
}

console.log("\nA name that answers public to the check and private to the connection is refused\n");
{
  // Record what the socket layer is asked to do. A connect that was refused at
  // the lookup never emits 'connect'; these two spies are how the test can say
  // the request reached the socket, and that no connection was made.
  const connectCalls: Array<{ host: unknown; hasLookup: boolean }> = [];
  const connectedEvents: string[] = [];
  const realConnect = net.Socket.prototype.connect;
  const realEmit = net.Socket.prototype.emit;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]): net.Socket {
    // Node passes the options bare from tls, and wrapped in a one-element
    // array (with the callback) from net.createConnection, which http uses.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = (first ?? {}) as { host?: unknown; lookup?: unknown };
    connectCalls.push({ host: options.host, hasLookup: typeof options.lookup === "function" });
    return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;
  net.Socket.prototype.emit = function (this: net.Socket, event: string | symbol, ...args: unknown[]): boolean {
    if (event === "connect") connectedEvents.push(String(this.remoteAddress));
    return (realEmit as (...a: unknown[]) => boolean).call(this, event, ...args);
  } as typeof net.Socket.prototype.emit;

  try {
    for (const scheme of ["http", "https"]) {
      // 192.0.2.1 is documentation space: public as far as the check can tell, and
      // routed nowhere, so even a bug here would not reach a real host.
      const answersGiven: string[] = [];
      const rebinding = async (): Promise<Array<{ address: string }>> => {
        const address = answersGiven.length === 0 ? "192.0.2.1" : "10.0.0.5";
        answersGiven.push(address);
        return [{ address }];
      };
      const deps: FetchDeps = { lookup: rebinding, fetch: createPinnedFetch(rebinding) };
      connectCalls.length = 0;
      const result = await guardedFetch(`${scheme}://rebind.example/page`, deps);
      check(`${scheme}: the page is refused`, !result.ok && /private address/.test(result.why), JSON.stringify(result));
      check(`${scheme}: the name was resolved for the check and again for the connection`, answersGiven.join(",") === "192.0.2.1,10.0.0.5", answersGiven.join(","));
      check(
        `${scheme}: the request reached the socket layer, with the guarded lookup in it`,
        connectCalls.length >= 1 && connectCalls.every((c) => c.host === "rebind.example" && c.hasLookup),
        JSON.stringify(connectCalls),
      );
      check(`${scheme}: and no connection was ever made`, connectedEvents.length === 0, connectedEvents.join(","));
    }

    // The same name when the first answer is private: refused by the check, and
    // the connection layer is never reached.
    let privateAnswers = 0;
    const privateFirst = async (): Promise<Array<{ address: string }>> => {
      privateAnswers += 1;
      return [{ address: "10.0.0.5" }];
    };
    connectCalls.length = 0;
    const refusedEarly = await guardedFetch("http://lan.example/", { lookup: privateFirst, fetch: createPinnedFetch(privateFirst) });
    check("a private first answer is refused at the check", !refusedEarly.ok && privateAnswers === 1 && connectCalls.length === 0);

    // An address typed as the host is never looked up, so it is checked directly.
    const asked: string[] = [];
    const pinned = createPinnedFetch(async (host) => {
      asked.push(host);
      return [{ address: "192.0.2.1" }];
    });
    connectCalls.length = 0;
    for (const literal of ["http://127.0.0.1:9/", "http://[::1]:9/", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.5/", "http://[::ffff:7f00:1]/", "http://2130706433/"]) {
      let message = "";
      try {
        await pinned(literal);
      } catch (err: unknown) {
        message = String(err);
      }
      check(`${literal} is refused before any connection`, /private address/.test(message), message);
    }
    check("without ever being resolved or connected", asked.length === 0 && connectCalls.length === 0 && connectedEvents.length === 0, `${String(asked.length)} ${String(connectCalls.length)} ${String(connectedEvents.length)}`);
  } finally {
    net.Socket.prototype.connect = realConnect;
    net.Socket.prototype.emit = realEmit;
  }
}

console.log("\nThe pinned fetch sends a GET and nothing else\n");
{
  const fetchPinned = createPinnedFetch(async () => [{ address: "192.0.2.1" }]);
  const refuses = async (work: () => Promise<Response>): Promise<boolean> => {
    try {
      await work();
      return false;
    } catch {
      return true;
    }
  };
  check("a POST is refused", await refuses(() => fetchPinned("https://ok.example/", { method: "POST" })));
  check("a body is refused", await refuses(() => fetchPinned("https://ok.example/", { body: "x" })));
  check("a URL with credentials is refused", await refuses(() => fetchPinned("https://user:pass@ok.example/")));
  check("a protocol that is not http is refused", await refuses(() => fetchPinned("ftp://ok.example/")));
  check("a string that is not a URL is refused", await refuses(() => fetchPinned("not a url")));

  const creds = makeDeps(publicHosts, { "https://ok.example/": [200, "x"] });
  const withCreds = await guardedFetch("https://user:pass@ok.example/", creds.deps);
  check("guardedFetch refuses a URL with credentials, and says so", !withCreds.ok && /credentials/.test(withCreds.why) && creds.fetched.length === 0, JSON.stringify(withCreds));

  const unreadable: FetchDeps = {
    lookup: async () => [{ address: "93.184.216.34" }],
    fetch: async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error("socket reset"));
        },
      });
      return new Response(body, { status: 200 });
    },
  };
  const failedBody = await guardedFetch("https://ok.example/", unreadable);
  check("a body that fails to read is a refusal, not a throw", !failedBody.ok && /unreadable/.test(failedBody.why), JSON.stringify(failedBody));
}

console.log("\nA Node response becomes a Response, bounded\n");
{
  /** A stand-in for the response Node hands a request: a readable with the fields we use. */
  function fakeNodeResponse(status: number, headers: Record<string, string>, body: Buffer | null, then?: (stream: Readable) => void): IncomingMessage {
    const stream = new Readable({ read() {} });
    if (body !== null) stream.push(body);
    if (then === undefined) stream.push(null);
    else setImmediate(() => then(stream));
    const lower: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value;
    return Object.assign(stream, {
      statusCode: status,
      statusMessage: "Test",
      headers: lower,
      rawHeaders: Object.entries(headers).flat(),
    }) as unknown as IncomingMessage;
  }
  const rejects = async (work: Promise<unknown>): Promise<boolean> => {
    try {
      await work;
      return false;
    } catch {
      return true;
    }
  };
  const page = "<p>You cannot govern AI without first governing your data.</p>";

  const plain = await responseFromNode(fakeNodeResponse(200, { "Content-Type": "text/html" }, Buffer.from(page)));
  check("a plain page is its text, with its status and headers", plain.status === 200 && plain.ok && (await plain.text()) === page && plain.headers.get("content-type") === "text/html");

  const gz = await responseFromNode(fakeNodeResponse(200, { "Content-Encoding": "gzip" }, gzipSync(page)));
  check("gzip is undone, and the header that said so is dropped", (await gz.text()) === page && gz.headers.get("content-encoding") === null);
  const df = await responseFromNode(fakeNodeResponse(200, { "Content-Encoding": "deflate" }, deflateSync(page)));
  check("deflate is undone", (await df.text()) === page);
  const br = await responseFromNode(fakeNodeResponse(200, { "Content-Encoding": "br" }, brotliCompressSync(page)));
  check("brotli is undone", (await br.text()) === page);
  check("a coding it cannot undo is an error, not text that looks like a page", await rejects(responseFromNode(fakeNodeResponse(200, { "Content-Encoding": "zstd" }, Buffer.from("x")))));
  check("a corrupt gzip body is an error", await rejects(responseFromNode(fakeNodeResponse(200, { "Content-Encoding": "gzip" }, Buffer.from("this is not gzip")))));

  const long = await responseFromNode(fakeNodeResponse(200, {}, Buffer.alloc(5000, "a")), 1000);
  check("a body longer than the cap is cut at it", (await long.text()).length === 1000);
  const started = Date.now();
  const bomb = await responseFromNode(fakeNodeResponse(200, { "Content-Encoding": "gzip" }, gzipSync(Buffer.alloc(50_000_000, "a"))), 1000);
  check("so is a gzip body that expands past it, and it is not read whole", (await bomb.text()).length === 1000 && Date.now() - started < 5000, `${String(Date.now() - started)} ms`);

  const moved = await responseFromNode(fakeNodeResponse(301, { Location: "https://ok.example/new" }, Buffer.from("moved")));
  check("a redirect keeps its Location and carries no body", moved.status === 301 && moved.headers.get("location") === "https://ok.example/new" && moved.body === null);
  const noContent = await responseFromNode(fakeNodeResponse(204, {}, null));
  check("a 204 has no body", noContent.status === 204 && noContent.body === null);
  const notModified = await responseFromNode(fakeNodeResponse(304, {}, null));
  check("nor has a 304", notModified.status === 304 && notModified.body === null);
  const missing = await responseFromNode(fakeNodeResponse(404, {}, Buffer.from("gone")));
  check("an error status is a Response that is not ok", missing.status === 404 && !missing.ok);

  check("a connection reset mid-body is an error", await rejects(responseFromNode(fakeNodeResponse(200, {}, Buffer.from("par"), (s) => s.destroy(new Error("reset"))))));
  check("a connection closed before the body ends is an error", await rejects(responseFromNode(fakeNodeResponse(200, {}, Buffer.from("par"), (s) => s.destroy()))));
  check("a status a Response cannot have is an error", await rejects(responseFromNode(fakeNodeResponse(600, {}, Buffer.from("x")))));
}

console.log("\nThe address test is the one research-company.ts always had\n");
{
  check("a LAN address is private", isPrivateAddress("192.168.1.50") && isPrivateAddress("10.0.0.1") && isPrivateAddress("172.20.1.1"));
  check("loopback, link-local and Tailscale are private", isPrivateAddress("127.0.0.1") && isPrivateAddress("169.254.1.1") && isPrivateAddress("100.101.102.103"));
  check("IPv6 local and mapped addresses are private", isPrivateAddress("::1") && isPrivateAddress("fd00::1") && isPrivateAddress("::ffff:192.168.0.1"));
  check("a public address is not", !isPrivateAddress("104.16.0.1") && !isPrivateAddress("2606:4700::1"));

  // Final review A, finding 16, and the IPv6 ranges parked before it (22
  // October 2026). A test on the text of an address missed every one of these.
  const v6 = (address: string): boolean => isPrivateAddress(address);
  check("all of link-local fe80::/10 is private, not only fe80::", v6("fe90::1") && v6("fea0::1") && v6("febf:ffff::1") && v6("FE80::1"));
  check("site-local fec0::/10 is private", v6("fec0::1") && v6("feff::1"));
  check("unique local fc00::/7 is private however it is written", v6("fc00::1") && v6("FD12:3456::1") && v6("fd00:0:0:0:0:0:0:1"));
  check("loopback and unspecified written in full are private", v6("0:0:0:0:0:0:0:1") && v6("0000:0000:0000:0000:0000:0000:0000:0001") && v6("0::0"));
  check("an IPv4-mapped address is private", v6("::ffff:192.168.0.1") && v6("::ffff:c0a8:0001") && v6("0:0:0:0:0:ffff:8.8.8.8"));
  check("an IPv4-compatible address is private", v6("::192.168.0.1") && v6("::10.0.0.1"));
  check("NAT64 to a private IPv4 address is private", v6("64:ff9b::192.168.0.1") && v6("64:ff9b::c0a8:1") && v6("64:ff9b::7f00:1"));
  check("NAT64 to a public one is not", !v6("64:ff9b::8.8.8.8") && !v6("64:ff9b::808:808"));
  check("the local-use NAT64 prefix is private", v6("64:ff9b:1::8.8.8.8"));
  check("6to4 of a private IPv4 address is private", v6("2002:c0a8:0001::1") && v6("2002:0a00:0001::") && v6("2002:7f00:1::1"));
  check("6to4 of a public one is not", !v6("2002:0808:0808::1"));
  check("multicast is private", v6("ff02::1") && v6("ff05::2"));
  check("a zone index does not hide link-local", v6("fe80::1%eth0") && v6("fe90::1%2"));
  check("ordinary global addresses are not", !v6("2001:4860:4860::8888") && !v6("2606:4700:4700::1111") && !v6("2400:cb00::1"));
  check("something that is not an address is not called private or public by accident", isPrivateAddress("not-an-address") === false);

  // The host's own addresses, from its interfaces: an internal service with a
  // global IPv6 address (the Pi's SLAAC one) is in no blocklisted range.
  const own = Object.values(networkInterfaces())
    .flat()
    .filter((i): i is NonNullable<typeof i> => i !== undefined && i !== null)
    .map((i) => i.address);
  check("every address this host has is private to it", own.length > 0 && own.every((a) => isPrivateAddress(a)), own.join(", "));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

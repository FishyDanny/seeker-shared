// Which address a request is rate-limited by.
//
// Behind the Cloudflare tunnel every request arrives from the tunnel container,
// so `req.ip` was the same string for the whole internet: thirty failed
// sign-ins from anyone locked everyone out, and five signups anywhere froze
// registration for everyone. cloudflared puts the visitor's address in
// `CF-Connecting-IP`; this reads it, but only when the socket peer is a private
// or loopback address, because a header from a public peer is a claim anybody
// can type. Each case below pairs a refusal with the ordinary path succeeding.

import express from "express";

const { clientAddress } = await import("../src/throttle.js");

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

const app = express();
app.get("/who", (req, res) => {
  res.json({ address: clientAddress(req) });
});
const server = app.listen(0);
const address = server.address();
if (address === null || typeof address === "string") throw new Error("no port");
const base = `http://127.0.0.1:${address.port}`;

async function who(headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(`${base}/who`, { headers });
  return ((await res.json()) as { address: string }).address;
}

{
  const plain = await who();
  check("with no header the socket address is used", /127\.0\.0\.1|::1/.test(plain), plain);
}
{
  const forwarded = await who({ "cf-connecting-ip": "203.0.113.9" });
  check("from a loopback peer, CF-Connecting-IP is the client", forwarded === "203.0.113.9", forwarded);
}
{
  const v6 = await who({ "cf-connecting-ip": "2001:db8::1" });
  check("an IPv6 visitor address is accepted", v6 === "2001:db8::1", v6);
}
{
  const junk = await who({ "cf-connecting-ip": "not an address; drop table" });
  check("a header that is not an address falls back to the socket", /127\.0\.0\.1|::1/.test(junk), junk);
}
{
  const xff = await who({ "x-forwarded-for": "198.51.100.7" });
  check("X-Forwarded-For alone is not trusted", /127\.0\.0\.1|::1/.test(xff), xff);
}

server.close();
console.log(`\n${passed} passed, ${failed} failed`);
// Not process.exit: on Windows, exiting while the listener is still closing
// trips a libuv assertion after the results are printed, which reads as a
// crash. Let the event loop drain instead.
process.exitCode = failed === 0 ? 0 : 1;

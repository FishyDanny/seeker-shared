// Which browser origins may make credentialed requests.
//
// Any `http://localhost:<port>` or `http://127.0.0.1:<port>` was allowed, so
// every local app and dev server on the host was a trusted origin that could
// call this API with the person's cookie. The dev server is one known port,
// and everything else has to be named in SEEKER_DASHBOARD_URL.

const { originAllowed } = await import("../src/cors-origins.js");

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

const allowed = new Set(["https://seeker.example.net", "http://seeker-host:8082"]);

check("a configured origin is allowed", originAllowed("https://seeker.example.net", allowed));
check("the second configured origin too", originAllowed("http://seeker-host:8082", allowed));
check("the Vite dev server is allowed", originAllowed("http://localhost:5173", allowed));
check("and on 127.0.0.1", originAllowed("http://127.0.0.1:5173", allowed));
check("the server's own local port is allowed", originAllowed("http://localhost:4321", allowed));
check("an arbitrary localhost port is not", !originAllowed("http://localhost:3000", allowed));
check("nor an arbitrary 127.0.0.1 port", !originAllowed("http://127.0.0.1:8000", allowed));
check("nor a stranger", !originAllowed("https://evil.example", allowed));
check("nor a lookalike", !originAllowed("https://seeker.example.net.evil.example", allowed));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

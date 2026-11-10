import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import type { ProxyOptions } from "vite";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Where the dev server sends /api. Defaults to the local backend so a checkout
// with no configuration behaves exactly as it did before.
//
// Set SEEKER_API_TARGET to the Pi (http://seeker-host:8082 -- the tailnet name,
// because the LAN address does not answer on that port; see the README) and the local
// dashboard reads and writes the Pi's sync directory directly. That is the whole
// sync story: there is nothing to reconcile because there is only one copy of
// the operator's record. The alternative -- two servers writing two copies of
// status-overrides.json and a script moving files between them -- is the
// arrangement scripts/sync-pi.mjs exists to clean up after, and it can only ever
// report an operator-owned conflict, never resolve one.
//
// The value lives in dashboard/.env.local (gitignored) or the environment; see
// .env.example. It is read here in the Vite config, which runs in Node, so it is
// never bundled into the client and the browser still only talks to one origin.
const DEFAULT_TARGET = "http://localhost:4321";

// Resolved from this file rather than process.cwd() so .env.local is found
// wherever the dev server was launched from. A cwd-relative lookup silently
// finds nothing when Vite is started from the repo root or an IDE task, and
// silently falling back to the local backend is the failure the banner below
// exists to catch -- but only for someone who reads it.
const CONFIG_DIR = dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  // Empty prefix: this value is consumed by the dev server, not the client, so
  // it deliberately does not carry Vite's VITE_ prefix and would be invisible to
  // loadEnv's default filter.
  const env = loadEnv(mode, CONFIG_DIR, "");
  const target = env.SEEKER_API_TARGET?.trim() || DEFAULT_TARGET;
  const remote = target !== DEFAULT_TARGET;

  // Printed on every start because the two backends serve the same UI over
  // different records. Advancing a status is a write, and a write to the wrong
  // one is invisible until the records disagree.
  // ASCII only: PowerShell's default console encoding renders an em dash here as
  // mojibake, and the whole point of this line is that it is read at a glance.
  console.log(
    `\n  seeker: /api -> ${target}${remote ? "  (remote - writes land there)" : "  (local)"}\n`,
  );

  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    // A Pi that is asleep, off the LAN, or waiting on Tailscale otherwise
    // surfaces as a bare 500 with no hint of which host failed.
    configure: (proxyServer) => {
      proxyServer.on("error", (err, _req, res) => {
        const message = `seeker: cannot reach ${target} (${err.message})`;
        console.error(`  ${message}`);
        if ("writeHead" in res && !res.headersSent) {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: message }));
        }
      });
    },
  };

  return {
    plugins: [react()],
    server: {
      port: 5173,
      // Fail rather than quietly moving to 5174.
      //
      // Vite's default on a busy port is to pick the next one and print a line
      // nobody reads. That produced two dashboards a click apart on one machine:
      // 5173 still proxying to the Pi through a dev server that had outlived the
      // command which started it, and 5174 reading local data. They render
      // identically, and every write — a status, a note, a closing date, an
      // authorisation — lands on whichever host that instance happened to point
      // at. A write to the wrong one is invisible until the two records disagree,
      // and sync-pi.mjs can report an operator-owned conflict but never resolve
      // one.
      strictPort: true,
      // Proxy API + resume requests to the backend so the browser only talks to
      // one origin in dev. In production, build the dashboard and serve it behind
      // the same Express server, or reverse-proxy /api to it.
      proxy: { "/api": proxy },
    },
  };
});

# Smoke tests

Two scripts that exercise the auth wall and the MCP surface against a running
server. They are not unit tests — they drive the real HTTP API and the real stdio
protocol, because what they are checking is a boundary, and a boundary mocked is a
boundary untested.

## Why these exist at all

This repository had no tests before 19 August 2026, and that was a defensible
position for a pipeline whose output a person reads before sending. It stops being
defensible for an access-control check: per-user isolation is invisible when it
works and invisible when it does not, right up until somebody opens a URL and
reads a stranger's employment history.

The specific thing they defend is recorded in `docs/multi-user.md`: ownership is
enforced in `resolveDirs` and nowhere else. A route that resolves its own
directories from a slug would pass every existing check, look correct in the
dashboard, and be a hole. `another user's profile is NOT readable` is the
assertion that catches it.

## Running them

They need a server on a spare port, and fixtures that must not be run over a real
installation — `fixtures.ts up` refuses if `config/users.json` already exists,
because a fixture that overwrote it would delete people's logins to prove logins
work.

```bash
cd server

npx tsx test/fixtures.ts up
PORT=4399 npx tsx src/index.ts &

BASE=http://127.0.0.1:4399 node test/auth.smoke.mjs

# The MCP test needs a token from the account the fixtures created.
SEEKER_URL=http://127.0.0.1:4399 SEEKER_TOKEN=<token> \
  node test/mcp.smoke.mjs ../mcp/seeker-mcp.mjs

npx tsx test/fixtures.ts down
```

`fixtures.ts down` removes both profiles, both sync directories, `users.json` and
`session-secret` — leaving the checkout in bootstrap mode, which is the state a
fresh deploy is in and the state this repository ships in.

## What they cover

**`auth.smoke.mjs`** — 27 assertions. Health answers unauthenticated; every data
endpoint refuses; a wrong password and an unknown username give the same refusal;
the cookie is HttpOnly; only granted profiles are listed; another account's
profile, readiness report, Operator Profile and variants all 404; a traversal slug
is refused; an omitted `?profile=` resolves to the caller's own rather than an
installation default; tokens are returned once and never listed; a token is bound
to the same profiles and cannot change a password; a non-admin cannot list users;
bootstrap is closed once accounts exist.

**`mcp.smoke.mjs`** — 18 assertions. The stdio protocol handshake; tools are listed
with schemas; the write tools are present; the tools reach the server; a token
cannot read another account's Source of Truth; and — the one worth keeping — a
malformed batch comes back as a **tool error carrying the refusal text**, not as a
protocol failure, and the refusal says nothing was written.

That last one matters because the alternative failure mode is silent: a refusal
surfacing as "the server broke" invites a retry, and a retry against a guardrail
is exactly the loop nothing here is allowed to have.

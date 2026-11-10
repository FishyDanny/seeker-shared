# Running Seeker for more than one person

Until 19 August 2026 this was a single-person tool on a private network. Every
endpoint was open, `?profile=<slug>` was the only thing separating one person's
job search from another's, and that was defensible because one person owned every
profile on the disk.

It stops being defensible the moment somebody else's `USER.md` is on the same
disk. That file is their entire employment history — every job, every date, every
figure, every note about which title is disputed. This document records what was
built to make that safe, and, more usefully, what was deliberately *not* built.

---

## The shape

Three principals. They are not interchangeable and the distinctions are
load-bearing.

| Principal | Proves it with | Sees |
|---|---|---|
| **user** | a session cookie, or a personal access token | exactly the profiles listed against their account |
| **service** | `SEEKER_SERVICE_TOKEN` | every profile — and every request is logged |
| **none** | — | `/api/health` and the auth endpoints |

`server/src/auth.ts` holds all of it. `requireAuth` is registered before any
route, so a handler added later is behind the wall by default rather than by
somebody remembering.

### Ownership is enforced in exactly one place

`resolveDirs` in `server/src/index.ts` is the only function that turns a slug into
directories. Forty-one handlers call it; one line reads `req.query.profile`;
`profileDirs` is called once in the whole server. That is what makes per-user
isolation a property of the server rather than a property of every handler
checking.

**Do not resolve directories from a slug anywhere else.** A route that builds its
own paths is a hole with no other symptom — the dashboard looks right, the tests
pass, and one person can read another's file by editing a query string.

An unowned profile returns **404, not 403**. A 403 confirms the profile exists,
and "which of my friends uses this" is not a question to answer to somebody who
is not in it.

### Admin does not mean "can read everything"

An administrator can create and remove accounts. The flag does **not** grant them
anybody else's profile. Those are different powers, and conflating them would
mean whoever runs the install quietly reads their friends' Source of Truth by
opening a dropdown. An admin who needs a profile adds it to their own account —
a visible act, recorded in `config/users.json`.

### Viewing as somebody else

Added 19 August 2026. An administrator can press **View as** on the Accounts
table and see the dashboard exactly as that account sees it: their profile, their
matches, their resumes and letters, their Source of Truth.

Be clear about what that is. It is a reversal of the reading half of the rule
directly above, and it was made on purpose. The alternative was diagnosing "it
says there's nothing here" over text messages, against a screen only the other
person can see, and the realistic outcome of that is the friend gives up. The
cost is real: the thing being read is somebody's entire employment history.

Four properties are what make the trade defensible, and none of them is
decoration.

**It is a second cookie, not a re-minted session.** `seeker_viewing_as` carries
the administrator's own id, and every request checks that the session cookie
presented alongside it resolves to that same account and that the account is
still an administrator. On its own the cookie is inert — it is not a bearer
credential for somebody else's profile, and it cannot outlive the admin signing
out. Their own session is never touched, so stopping is deleting one cookie and
there is no state in which somebody is stranded as somebody else.

**It is read-only, and that is enforced in one place.** `requireAuth` refuses any
non-GET request while impersonating, so a route added next month is refused by
default rather than by whoever adds it remembering. The reason is the same one
that keeps `status-overrides.json` and the rest on the operator-owned list: a
status advanced, a note written or an application authorised from inside somebody
else's account lands in their record indistinguishable from one they made, and
there is no field that could say otherwise afterwards.

Three things are refused whatever the method, because read-only alone would not
cover them:

| Refused | Why |
|---|---|
| `POST /api/auth/password` | Otherwise this is account takeover with a friendlier name |
| `/api/auth/tokens` | A token minted in their name keeps reading long after the hour is up. The list is refused too — it is the first half of quietly revoking one |
| `/api/admin/*` | Viewing an account that happens to be an admin must not confer admin |

**It lasts an hour and is re-checked every request.** A session lasts thirty days
because signing in daily is what makes people turn a login off; neither half of
that argument applies to looking at somebody else's account. Revoking admin,
deleting the account or the admin changing their password ends it at the next
request rather than at expiry.

**It is announced and it is logged.** A banner naming both accounts sits at the
top of every page for as long as it lasts, and every request prints
`admin viewing as target` — the same treatment the service token gets, for the
same reason: these are the only two principals that read a profile their account
does not own, so the log is the only place that fact survives.

Two deliberate omissions. There is no quiet mode, and there is no write path for
fixing something on their behalf. The first turns a window into surveillance; the
second turns it into an unattributable edit of somebody's own record. If a friend
needs something changed, change it as yourself with a profile grant, or tell them
what to click.

The person being viewed **can see that it happened**. Their Setup page carries a
"who has opened your profile" section, built from the same audit log, collapsing
requests into sessions on a one-hour gap so it reads as *Danny, Tuesday, eleven
minutes* rather than four hundred lines.

That is after the fact rather than at the time — there is no notification while
it is happening — so it is still worth saying out loud to anybody you hand an
account to. What it is not is a record only the person doing the viewing can
read, which is what it was until the Setup panel landed.

---

## First run refuses; it does not open

With no `config/users.json`, the server serves the first-run page and answers
**503** to every data endpoint. It does not fall back to open access.

This is the same rule CLAUDE.md already records about `modelAccess`: an absent
field defaulting to the permissive value is how a safety control switches itself
off quietly. "No users configured" looks identical whether the cause is a fresh
install or a bind mount that failed to attach — and one of those is a disk full
of other people's employment records.

Two ways to create the first account:

```
# On the host. Recommended: nothing travels over the network.
cd server && npm run user -- add --username danny --name "Sam Example" --profile danny
```

or open the dashboard and use the **first-run code** printed to the server log at
startup (`docker compose logs seeker`). The code regenerates every restart. It
exists because a bootstrap endpoint taking no secret means whoever reaches the
LAN first owns the installation.

Once one account exists, `POST /api/auth/bootstrap` answers **409 Gone** forever.

---

## Adding somebody

From the dashboard, **Setup → Accounts**, or from the host:

```
cd pipeline && npm run profile-new -- --slug friend --name "Pat Example" --discipline "content and marketing"
cd ../server && npm run user -- add --username friend --name "Pat Example" --profile friend
```

The dashboard route does both in one step. Either way:

- The password an administrator sets flags the account `must_change_password`,
  and **nothing else loads until it is replaced**. A password two people know is
  not a password.
- Removing an account **does not delete their profile or their sync output**.
  Deleting somebody's career record as a side effect of removing a login would be
  irreversible and unasked for. The directories stay; a person removes them.

---

## Passwords and sessions

- **scrypt** from `node:crypto`. No dependency. The cost parameters are stored
  beside each hash, so raising them later affects new passwords only and never
  locks an existing account out.
- **Sessions are signed, not stored.** The cookie is
  `<userId>.<expiry>.<passwordChangedAt>.<hmac>`, HttpOnly, SameSite=Lax. There is
  no session table to grow, leak, or lose on restart.
- `passwordChangedAt` is inside the signature, so **changing a password signs out
  every other session for that account** — which is what somebody changing a
  password after a scare expects, achieved without a session store.
- `Secure` is set only when the request arrived over HTTPS. Setting it
  unconditionally on a LAN install means the cookie is issued, never sent back,
  and the login page loops with nothing on screen to say why.
- Sign-in is throttled to 10 attempts per username-and-address per 15 minutes.
  It is a speed bump, not a boundary, and it says so in the code.

There is **no password reset by email**, and there is not going to be: this
install has no outbound mail path it controls, and adding one would mean a
credential, a deliverability problem, and a token in a URL — three new failure
modes to save one message.

What exists instead is a **single-use reset code**. An administrator mints one
from the Accounts table; it is shown once, never stored anywhere it can be read
back, and lasts thirty minutes. They send it over whatever chat app they were
going to use anyway, and the person types it on the sign-in screen and chooses
their own password.

The difference from the older "administrator sets a temporary password" is not
cryptographic. It is that what is left in the chat log afterwards is a string
that stopped working the moment it was used, and that the administrator never
learns the password. Setting one directly still works and is still there for the
case where somebody cannot receive a code.

Two details worth knowing:

- The code is consumed only **after** the new password is accepted. Somebody who
  typed the code correctly and then chose a password that was too short does not
  have to go and ask for another one.
- Redemption refuses identically for an unknown username, a wrong code and an
  expired one, compared in constant time. The endpoint needs no session, so a
  distinguishable refusal would make it an account-existence oracle.

Neither route revokes access tokens, for the reason CLAUDE.md already records: a
reset is somebody getting back in, and silently breaking their Claude setup as a
side effect would be a surprise.

---

## `SEEKER_SERVICE_TOKEN`

One machine calls this API: `pipeline/src/apply/autopilot.ts`, POSTing an
authorisation back to the app container. Gating `/api/` without giving it a
credential would have broken that silently, and
`sync/<slug>/apply-authorisations.json` is the operator's record of what they
approved — a silent failure there is the worst class of bug in this repository.

Set the same value on both compose services from the project's `.env`:

```
SEEKER_SERVICE_TOKEN=$(openssl rand -hex 32)
```

The app **says at startup** whether it is set, because the symptom of a missing
one is a run that reads every form, refuses every authorisation and looks exactly
like a night with no eligible roles.

Unset, the autopilot's POST is refused and **nothing is sent**. That is the
correct failure and it must not be worked around by writing the file directly: a
run that cannot record an authorisation must not act on one.

---

## What a deploy must never carry

`scripts/deploy-pi.mjs` already excludes `profiles/`, `config/` and `.env` from an
ordinary deploy. Two files are now excluded from `--push-profiles` and
`--pull-profiles` as well, in **both** directions:

- `config/users.json` — every account and password hash on the receiving host
- `config/session-secret` — signs that host's login cookies

Pushing the workstation's copies across would delete accounts belonging to other
people; pulling the Pi's across would do the same in reverse. They are per-host by
nature, the way `email-signals.json` is in `sync-pi.mjs`. There is no direction in
which copying one is right, so there is no flag that does it. Seeding a second
host is a deliberate one-off done by hand.

Both are gitignored.

---

## Tightening the network binding

`docker-compose.yml` binds 8082 to `0.0.0.0` — the whole LAN. That is deliberate
and it is a trade, not an oversight.

**Why it stays that way by default.** Everyone using this needs to reach it, and
the people it is for are friends with a laptop on the same wifi. Binding to
Tailscale means every one of them has to be on the tailnet *before they can see
the login page at all* — not before they can sign in, before there is anything on
screen. That converts "here is a link and a password" into "install this VPN,
accept my invite, then here is a link", and the most likely outcome is that they
do not bother. A tool nobody uses protects nothing.

The login is what stands in front of everybody's `USER.md` now. On the LAN, an
unauthenticated visitor reaches `/api/health`, the sign-in form, and nothing else.

**When to tighten it.** If the network stops being one you control — a shared
house, a flat with a landlord's router, guest wifi — the calculation changes, and
the one-line fix is:

```yaml
    ports:
      # Tailscale only. Nothing on the LAN reaches this.
      - "100.64.0.10:8082:8082"
```

## Letting people in who are not on the tailnet

Everything above assumes the reader can reach the machine. Where 8082 answers
only over Tailscale, the only route in is installing Tailscale and accepting an
invite before seeing anything at all. For a friend who was sent a link, that is the same
problem in a smaller shape.

`docker compose --profile public up -d cloudflared` puts a Cloudflare Tunnel in
front. No port is opened and no public IP is exposed — the tunnel dials out — and
the token lives in `.env` on the host, which `deploy-pi.mjs` carries in neither
direction.

**This is the opposite of what the section below recommends, done deliberately.**
Binding to the Tailscale address is the stronger position and it is still the
stronger position; it is also a tool nobody can use. What makes the trade
defensible rather than reckless:

- There is a login now, sessions are signed, and sign-in is rate-limited. None of
  that existed a week before this was written.
- **Cloudflare Access in front of the hostname.** Email one-time PIN, free, and
  it means a stranger never reaches the app at all. Two locks, and the inner one
  has had no adversarial exposure whatsoever.
- An install with no accounts serves the first-run page and needs a code printed
  to the container log, so an exposed empty install cannot be claimed by whoever
  finds it first.
- Signing up is by single-use invitation, so a public hostname is not an open
  door: no link, no account.

**What stops working the moment you do**, so this is not discovered afterwards:

- `http://seeker-host.local:8082` from anything not on the tailnet. That includes
  your own phone on wifi if Tailscale is off.
- `SEEKER_API_TARGET=http://seeker-host.local:8082` in `dashboard/.env.local`, which
  is how the workstation dashboard reads the Pi's record. It needs the Tailscale
  address instead.

  On some hosts that is already true by other means (a firewall above the
  container that filters the LAN port): check which address answers
  `/api/health` on yours.
- Every friend, until they are on your tailnet. Tell them before you change it,
  not after — from their side this looks exactly like the server being down.

Nothing inside the container changes, so **undoing it is the same one line
reversed and a `docker compose up -d`**. No data moves and no account is affected.

The compose service `SEEKER_API: http://seeker:8082` is untouched either way: the
pipeline container reaches the app over compose's own network, which is not the
host binding at all.

## Where everyone's data actually lives

Worth saying plainly, because it is the thing a friend would want to know and
would not think to ask:

**Everybody's profile sits on the machine running Seeker.** If that is the Pi,
then whoever has shell access to the Pi can read every `USER.md` and every
generated document on it. The auth wall stops one *account* reading another's; it
does not, and cannot, stop the person who administers the host.

That is a normal property of self-hosting and probably fine among friends. It
should still be said once rather than assumed.

---

## Connecting a model

See `docs/mcp.md`. In short: each person creates an access token, downloads a
single dependency-free file, and points their own Claude Code or Claude Desktop at
it. Their subscription does the judgement work; the server still runs every
guardrail on the way back in.

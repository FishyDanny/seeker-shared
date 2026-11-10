# Signing the desktop app

An unsigned app is not broken. Windows SmartScreen and macOS Gatekeeper will
both warn about it, and they are right to — they do not know who made it. For
friends who trust whoever sent them the link, "more info → run anyway" works, and
the download page says so honestly rather than talking somebody past it.

Signing is what stops that warning. It costs money and an identity check, per
platform, and it is the only part of this that cannot be done in code.

Everything below is already wired. When a certificate exists, `npm run dist:win`
or `dist:mac` picks it up from the environment and the build is signed; with no
certificate the same command produces the same unsigned output it does today.
**Nothing needs changing in the project when you buy one.**

---

## Windows

### What to buy

An **OV code-signing certificate** (~$200–400/yr) or an **EV certificate**
(~$300–600/yr, on a hardware token or in a cloud HSM).

The difference that matters is not cryptographic. SmartScreen builds reputation
per-publisher: an OV certificate starts with none, so early downloads still get
warned about until enough people have installed it. An EV certificate gets
SmartScreen reputation immediately. For an app a handful of friends will install,
OV means the warning persists for a long time — possibly forever, since
reputation needs volume. That is worth knowing before spending anything: for this
audience, **the warning may not go away even after paying**, and the honest
sentence on the download page may be the better answer.

Issuers: DigiCert, Sectigo, SSL.com. All require verifying that the entity named
on the certificate is real — a business registration, or for an individual, a
notarised identity check.

### Using it

```
set CSC_LINK=C:\path\to\certificate.pfx
set CSC_KEY_PASSWORD=...
npm run dist:win
```

`electron-builder` reads both. Never put either in the repository: `CSC_LINK` may
also be a base64 blob or an https URL, which is what CI uses.

For an EV certificate on a hardware token, signing cannot be automated with a
password — the token prompts. Sign on a machine with the token attached, or use a
cloud signing service (Azure Trusted Signing, SSL.com eSigner) which
`electron-builder` supports through its own options.

### The symlink failure on Windows

`electron-builder` may fail with:

```
Cannot create symbolic link : A required privilege is not held by the client
```

That is Windows refusing symlinks while extracting `winCodeSign`, not a problem
with this app. Either enable **Developer Mode** (Settings → System → For
developers), or run the build from an elevated terminal.

To sidestep it entirely and produce an unsigned portable build:

```
npx electron-builder --win zip --publish never
```

---

## macOS

### What to buy

An **Apple Developer Program** membership, $99/yr. That gets both certificates
you need: *Developer ID Application* for signing and *Developer ID Installer* if
you ship a `.pkg`.

Unlike Windows, this actually works: a signed and notarised app opens without a
warning, first time, for everybody. There is no reputation to build.

### Using it

```
export CSC_LINK=~/certs/developer-id.p12
export CSC_KEY_PASSWORD=...
export APPLE_ID=you@example.com
export APPLE_APP_SPECIFIC_PASSWORD=...      # appleid.apple.com → App-Specific Passwords
export APPLE_TEAM_ID=XXXXXXXXXX
npm run dist:mac
```

`electron-builder` signs, then submits to Apple for notarisation and staples the
result. Notarisation takes a few minutes and needs the machine online.

**It must be built on a Mac.** Signing and notarising both need Apple's tooling.

### The entitlements are not optional

`build/entitlements.mac.plist` is already written and referenced. Three of its
four entries exist for reasons that would otherwise show up as a crash rather
than a build failure:

- `allow-jit` and `allow-unsigned-executable-memory` — Electron needs both under
  the hardened runtime.
- `disable-library-validation` — **the one specific to this app.** It downloads
  Chromium itself, and Apple did not sign that. Without this entitlement the
  hardened runtime refuses to launch it, and every search fails on a machine
  where everything looks correctly installed.

---

## Linux

AppImages are not signed in any way users check. Nothing to buy and nothing to
configure.

---

## What signing does not do

It does not make the app trustworthy, and it does not change what the app can
do. It says who published it, so a warning can name somebody. Everything the
download page promises — that it cannot apply outside the limits set on the
website, that it never sees a password, that the record stays on the server — is
true of the unsigned build and stays exactly as true of a signed one.

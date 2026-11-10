// A mail transport that writes to a file instead of sending anything.
//
// `SEEKER_MAIL_COMMAND` names a program, hands it the recipient as its single
// argument, and writes the message to its stdin. That contract is the whole
// interface, so a program obeying it is a complete transport -- which is what
// makes the reset path testable end to end without a credential, a mail server,
// or an outbound connection from CI.
//
// Each message is appended as one JSON line to $SEEKER_MAIL_OUTBOX. A file
// rather than a socket so the test can read it after the fact, and one line per
// message so a test asserting "exactly one was sent" can count rather than
// pattern-match a blob.
//
// It is deliberately not clever. If this grew a queue or a retry it would start
// hiding the failures the real transport is supposed to surface.

import { appendFileSync, readFileSync } from "node:fs";

const outbox = process.env.SEEKER_MAIL_OUTBOX;
if (!outbox) {
  console.error("fake-mail: SEEKER_MAIL_OUTBOX is not set, so there is nowhere to put this");
  process.exit(1);
}

const to = process.argv[2] ?? "";
let raw = "";
try {
  raw = readFileSync(0, "utf8");
} catch {
  // An empty message is still a message that was attempted, and recording it as
  // one is what lets a test tell "nothing was sent" from "something was sent
  // and it was blank".
  raw = "";
}

// The sender writes `Subject: <line>\n\n<body>`, so split on the first blank
// line rather than parsing headers -- there is only ever the one.
const split = raw.indexOf("\n\n");
const header = split === -1 ? raw : raw.slice(0, split);
const body = split === -1 ? "" : raw.slice(split + 2);
const subject = header.replace(/^Subject:\s*/, "").trim();

appendFileSync(outbox, `${JSON.stringify({ to, subject, body })}\n`, "utf8");

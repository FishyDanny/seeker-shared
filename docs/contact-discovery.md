# Contact discovery

Finding the person to send a follow-up to, and being honest about how sure
anyone is.

Seeker scores an ad, writes a resume and drafts a cover letter, and then the
application goes into a queue with several hundred others. A short note to the
person actually hiring is the one lever left. This step finds that person's
address where it can, constructs a plausible one where it cannot, and — the part
that matters — never lets the second look like the first.

## The one rule

An address the employer printed in the ad and an address assembled from
`first.last@` are the same twenty characters on screen. They are not remotely the
same claim.

Every candidate therefore carries a `source` from the moment it is created to the
moment it is rendered, and nothing promotes one into another:

| Source | What it means |
|---|---|
| `ad` | Read verbatim out of the scraped ad body |
| `correspondence` | Has already written to you about this role |
| `operator` | You found it and typed it in |
| `provider` | A third-party lookup service returned it |
| `pattern` | Constructed from a name and a domain. **A guess.** |

The dashboard splits the list under two headings — *Known* and *Guesses* — rather
than sorting them into one, and every row shows the sentence or the convention it
came from. A guess is only promoted by you pressing **Confirm**, which records
that *you* established it, not that Seeker did.

This is the same constraint the resume guardrails impose, one layer out. A
fabricated achievement and a fabricated contact fail the same way: they look like
findings, so they get acted on.

## What runs

```
npm run contacts -- --profile danny <job id>     # one role
npm run contacts -- --profile danny --all        # every evaluated role
npm run contacts -- --verify jane@acme.com.au    # just re-check one address
```

The dashboard's **Find contacts** button runs the first form through the server.
Nothing runs on a schedule — it is a per-role action, not a sweep.

### 1. Read the ad

Addresses are pulled out of `sync/<slug>/raw/<id>.json` with the surrounding
sentence kept verbatim as evidence. Named contacts are pulled out too, but only
where the ad explicitly invites contact — "please contact Jane Smith",
"Attention: Jane Smith", a name immediately in front of a phone number. A name
mentioned in passing is left alone: an ad that names its CEO has not offered them
as the person to write to.

The patterns are case-sensitive on purpose. Run case-insensitively over 1,485 real
scraped ads, "attention to detail" harvests a contact called *to detail* from a
third of them.

**Note on SEEK.** SEEK redacts contact details in ad bodies — you will see
`************@abc.ne` and `04•• ••• 856` where an address and a phone number
were. Those redactions are correctly skipped, which means SEEK ads yield fewer
published addresses than Jora or Workforce Australia ads do. Across the 1,485 ads
in the `danny` profile, 39 published a usable address and 123 named a contact
person.

### 2. Resolve the domain

In order of strength:

- a domain from an address printed in the ad (confidence 95)
- a domain someone has already written to you from (90)
- a web address written into the ad that matches the company name (68)
- the same, where it does **not** match the company name (34)
- a domain constructed from the company name that DNS confirms accepts mail (42)

Domains are only constructed when nothing was observed — a company that printed
its own domain has answered the question, and adding alternatives to a known
answer creates only new ways to be wrong.

That 34 is doing real work. One Aged Care Quality and Safety Commission ad links
to `apsc.gov.au`, which is a real domain that accepts mail and belongs to a
different agency. Ranking it below the threshold for pattern generation is what
stops Seeker constructing staff addresses at somebody else's organisation.

Free mail providers (gmail, outlook, bigpond…) are never treated as company
domains. An address at one is a perfectly real contact — small employers and
independent recruiters use them constantly — but patterning other people's
addresses against `gmail.com` is guessing at strangers.

### 3. Construct addresses

For each named person at each qualifying domain, the usual conventions are tried
in order of how common they are: `first.last`, `first`, `flast`, `firstlast`,
`first_last`, `firstl`, and so on. `contacts.maxPatternCandidates` caps how many
survive per person.

Two things cut this down sharply:

- **A learned convention beats ten priors.** If the ad prints a real address AND
  names its owner — `Lisa.Duffy1@` next to "Lisa Duffy" — the convention is
  inferred and only the matching pattern is generated.
- **Nobody needs a guess at an address they already have.** A person whose
  address the ad published gets no constructed candidates at all. On the Aged
  Care ad this alone takes the result from 21 rows to the 2 that are real.

Shared mailboxes (`careers@`, `hr@`, `jobs@`…) are generated against the best
domain only, and not at all if the ad already published one. They are still
constructed, and still labelled so — but they claim nothing about a person, so
the worst case is mail nobody reads rather than mail addressed to someone who
does not exist.

### 4. Verify

`verifyAddress` does one cheap thing by default: ask DNS whether the domain
publishes MX records.

**MX is conclusive in one direction only.** No MX means every address at that
domain bounces, and those candidates are dropped. MX present means the domain
accepts mail and says *nothing* about any particular mailbox. The UI labels this
"domain accepts mail" rather than "verified" for exactly that reason — it is the
weakest useful check in the system and would otherwise carry the
strongest-sounding label on the screen.

An optional SMTP probe (`contacts.smtpProbe`) opens a conversation with the
receiving server and asks it to accept a recipient without sending anything. It
is **off by default and should usually stay off**:

- most residential connections cannot open port 25 at all
- Google and Microsoft host the majority of Australian employers, and both accept
  every recipient at the edge and bounce later

When it does run, it probes a random address first. If that is accepted the
server accepts everything, and the result is recorded as `catch_all` rather than
as acceptance — a server that accepts every recipient has told you nothing, and
recording that as a pass would fill the panel with green ticks that mean nothing.

### 5. Providers (optional)

A provider does the one thing Seeker structurally cannot: return addresses
observed in the wild, with the pages they were observed on.

Set `contacts.provider` to `"hunter"` in `config/seeker.json` and put the key in
the environment:

```powershell
$env:HUNTER_API_KEY = "..."
```

The key is never written to `config/seeker.json` — that file is committed. Same
arrangement the mail ingestion uses for its mailbox credentials.

The adapter calls `domain-search` filtered to HR, executive and management
departments, plus one `email-finder` call per person the ad named (capped at
three, because each is a metered request and a run over thirty roles would burn a
month's quota in an afternoon). Hunter's own confidence score is kept as-is
rather than rescaled — rescaling would make the number Seeker's opinion, and it
is not.

Provider results rank above constructed ones and below published ones. They are
somebody else's claim, so they are not `established` until you confirm one.

## Files

| Path | Owner | Regenerable |
|---|---|---|
| `sync/<slug>/contacts/<id>.json` | pipeline | yes — rewritten on every run |
| `sync/<slug>/contact-state.json` | dashboard | **no** — your verdicts and hand-typed addresses |

The split is the same one the cover letters use, for the same reason: re-running
discovery must never discard a contact you confirmed or an address you found
yourself.

The one exception is that the server writes a refreshed `verification` back into
a report when you press **Re-check**. A verification is an observation about an
address rather than a claim about who it belongs to, and the alternative is a
check the next page load forgets.

## The follow-up draft

`GET /api/jobs/:id/outreach` assembles a short email. It is generated prose about
a real person's real experience, so CLAUDE.md's guardrails bind it exactly as
they bind a resume — and it obeys them by construction rather than by care:

- every sentence that says anything about you is a talking point's `pitch`,
  reproduced **verbatim** from the evaluation
- each of those already cites its Source of Truth block, and the draft carries
  the union of those block ids
- the sentences the draft writes itself — greeting, which role, sign-off — make
  no claim about your experience, so none of them can invent one

Nothing is rewritten, summarised or joined together. Rephrasing is where a number
moves or a channel changes, and there is no reason to accept that risk for an
email you are going to edit anyway.

**Nothing sends.** The draft opens in your own mail client through a `mailto:`
link. Seeker has no outbox and should not get one: an automated cold email that
turns out to have been addressed to a constructed guess is a mistake nobody can
take back. The closing line says you *can send* your resume rather than that it
is attached, because a `mailto:` cannot carry an attachment.

The draft warns loudly when the address it is pointed at was constructed rather
than published.

## Configuration

```json
{
  "contacts": {
    "provider": "none",
    "smtpProbe": false,
    "maxPatternCandidates": 6
  }
}
```

`maxPatternCandidates` is a cap, not a completeness target. Every one of these is
a guess, and twenty guesses do not contain more truth than six — they just make
the real address above them harder to see.

## Etiquette and law

This is a person following up their own job application, which is ordinary and
expected. Two things worth keeping in mind anyway:

- **Volume.** One considered note to a named person is the point. A generated
  email to eight constructed addresses at the same company is spam, and it reads
  as spam.
- **Australian Spam Act 2003.** It governs *commercial* electronic messages. A
  follow-up on your own application generally is not one, but the Act's
  consent-and-identify posture is a good default regardless: write from a real
  address, say who you are, and stop if asked.

DNS lookups go to your own resolver. The SMTP probe, when enabled, connects
directly to the employer's mail server — one connection per address, and another
reason to leave it off unless you have a specific reason.

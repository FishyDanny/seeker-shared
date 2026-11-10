# Story bank

Copy this file to `profiles/<slug>/story-bank.md` and fill in the slots in your own words. Nothing writes
this file for you and nothing ever will: Seeker only reads it, and only to quote a story back to you.

**What happens to it.** When an employer asks you to an interview, an assessment or an offer, Seeker
writes a next-steps document for that role (`prep/<role>.md`, linked from the To do page). Under
"Questions to prepare", a story headed with the same question is quoted beneath it, exactly as you wrote
it. No score, resume, letter, form answer or review reads this file, so nothing here can end up in a
document sent to an employer.

**The format.**

- A line starting `## ` is the question. Everything under it, up to the next `## ` line, is the answer.
- A question with nothing under it is an empty slot. It is skipped, so leave slots empty until you have
  something true to put there.
- The question must be the one Seeker asks, word for word (capitals and punctuation do not matter). The
  slots below are the seven it always asks. It also asks "Tell me about a time you used X." for the
  tools an advertisement names: head a story `## Tell me about a time you used Python.` to have it
  quoted on any role that names Python.
- A story that matches no question is listed by its heading at the end of that section, so a misspelt
  heading shows up rather than vanishing.
- An HTML comment (written `<!-- like this -->`) is a note to yourself and is not quoted. Text above the first `## ` line
  is ignored.
- A `### ` sub-heading inside an answer is kept as part of the answer.

On the Pi, copy the file into `~/seeker/profiles/<slug>/` yourself. Deploys leave `profiles/` alone, and
`--push-profiles` replaces the whole directory.

## Tell me about yourself.

## Why do you want to work here?

## Why this role?

## Tell me about a time you worked in a team to deliver something.

## Tell me about a time something went wrong and what you did.

## Tell me about a time you had to learn something quickly.

## How do you prioritise when several things are due at once?

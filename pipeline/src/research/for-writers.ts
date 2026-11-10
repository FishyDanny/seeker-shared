// What a writer or the reviewer is handed from a role's research notes.
//
// The notes hold two kinds of thing. Some were read on a page by this install:
// each fact's quote, found on the page it cites. The rest a model wrote: the
// summary, the angle, the gaps, the interview preparation, and each fact's
// `claim`, which is the model's paraphrase of its quote. Danny reads all of it
// in Research notes.md.
//
// A writer and the reviewer are handed only the first kind, and the blocks the
// notes say to lead with. Final review A (22 October 2026) found the angle
// reaching the letter writer as "the one argument of the letter". The door it
// passes refused an angle only in the first person, naming the applicant or
// addressing them, so "the candidate has shipped payroll integrations at
// production scale" went through, and nothing at the letter door grounds an
// unnumbered claim against a block. A fact's `claim` was the same channel for
// the employer: nothing checks a paraphrase against its page.
//
// So this is a type and not a list of refused words. `WriterResearch` carries
// no angle, no claim, no summary, no gaps and no preparation, and it can only
// be made here: a prompt builder that takes one has nothing of the model's to
// put in a request, whatever it is asked to do later. A fact's `title` stays
// out too: on a web fact it is the search's own label, which is model text.
//
// Nor a quote with a figure in it (final review B, round 3, 22 October 2026).
// No employer figure enters a letter: the rule research-company.ts applied to
// the about-us sentences it hands a writer before research notes existed
// (`researchForWriter`), restored. Task 9 let one through in a sentence read as
// the employer's, and no pattern could say reliably whose sentence a figure was
// in; a writer never handed one cannot write one. A close on something the
// employer has done needs no number, and the reviewer, handed the same view,
// reads any figure about the employer as one nothing supports. The fact goes
// whole rather than cut to its figure-free sentences, so the quote a letter
// carries is still the quote its notes hold, word for word.

import { statesFigure } from "../land/letter-numbers.js";
import type { EmployerFact, RoleResearchNotes } from "./types.js";

/** Present only on a value `forWriters` made, so the notes themselves cannot stand in for one. */
declare const WRITER_VIEW: unique symbol;

/** A fact as a writer may read it: its id, the words on its page, and the page. */
export interface QuotedFact {
  id: string;
  quote: string;
  url: string;
}

/** The research a writer or the reviewer is handed. Made only by `forWriters`. */
export interface WriterResearch {
  readonly [WRITER_VIEW]: true;
  /** The notes' digest, which every document written from them carries. */
  readonly digest: string;
  /** False for an employer there was nothing to research: it then has no facts. */
  readonly researchable: boolean;
  /** The facts the notes cite (`angle_fact_ids`) whose quote states no figure, in the order the notes hold them. */
  readonly facts: readonly QuotedFact[];
  /** The blocks the notes say to lead with, most relevant first. */
  readonly lead_with: readonly string[];
}

/**
 * The notes as a writer may read them.
 *
 * The facts are the ones the notes cite whose quote states no figure, and none
 * for an employer that was not researched: the same facts a letter may rest on
 * and cite. A fresh object every time, so nothing else of the notes is carried
 * along at runtime either.
 */
export function forWriters(notes: RoleResearchNotes): WriterResearch {
  const cited: EmployerFact[] = notes.researchable
    ? notes.facts.filter((f) => notes.angle_fact_ids.includes(f.id) && !statesFigure(f.quote))
    : [];
  const view: Omit<WriterResearch, typeof WRITER_VIEW> = {
    digest: notes.digest,
    researchable: notes.researchable,
    facts: cited.map((f) => ({ id: f.id, quote: f.quote, url: f.url })),
    lead_with: [...notes.lead_with],
  };
  return view as WriterResearch;
}

/** `forWriters`, for notes that may be absent. */
export function forWritersOrNull(notes: RoleResearchNotes | null): WriterResearch | null {
  return notes === null ? null : forWriters(notes);
}

// What a model call costs, as the pipeline knows it.
//
// ## Why this is a copy
//
// `server/src/usage.ts` prices the usage record for display, and holds the same
// table. The pipeline cannot import it -- the two are separate builds and the
// pipeline must run with no server present -- and the daily ceiling on research
// and writing (`spend.ts`) has to price the same record to decide whether the
// next paid call may be made. So the table exists twice, the arrangement
// `blockIds` has with `parseBlocks`. `server/test/prices-drift.test.ts` holds
// the two tables and the two constants below equal; drift is silent and goes the
// expensive way (the screen says one figure, the stop counts another).
//
// **This file imports nothing**, so the drift test can load it from the server
// without dragging the pipeline's paths and configuration in with it.
//
// Prices are an estimate, as the server's are: published list prices as far as
// they were known when written, in US dollars per million tokens.

/** US dollars per million tokens. */
export interface Price {
  /** Per million prompt tokens. */
  input: number;
  /** Per million completion tokens. */
  output: number;
}

/**
 * Published list prices, as far as they were known when this was written.
 *
 * Matched by the model's own name or a dated snapshot of it (`priceFor`), so
 * `gpt-4.1-mini-2026-01-01` finds `gpt-4.1-mini`. Anything else is unpriced
 * rather than guessed, and an unpriced call counts against the ceiling at
 * `UNPRICED_CALL_USD`.
 */
export const BUILT_IN_PRICES: Record<string, Price> = {
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4o": { input: 2.5, output: 10 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "gpt-4.1": { input: 2, output: 8 },
  "gpt-5-nano": { input: 0.05, output: 0.4 },
  "gpt-5-mini": { input: 0.25, output: 2 },
  "gpt-5": { input: 1.25, output: 10 },
  // Writer and reviewer since 12 October 2026. List price as reported then.
  "gpt-5.5": { input: 5, output: 30 },
  "o4-mini": { input: 1.1, output: 4.4 },
};

/**
 * What one web search costs, on top of the tokens the response reports.
 * An estimate, set at ten dollars per thousand searches.
 */
export const WEB_SEARCH_CALL_USD = 0.01;

/**
 * What a call that cannot be priced counts as against the ceiling: an api-key
 * response with no token counts, or a model with no entry in the table.
 *
 * It is set near the dearest single call the writers make, not at zero. A
 * ceiling that counted an unknown as free would be a ceiling anybody could
 * walk through by pointing `SEEKER_WRITER_MODEL` at a model the table has never
 * heard of.
 */
export const UNPRICED_CALL_USD = 0.5;

/** What a provider appends to a model's name for a dated snapshot of it. */
const SNAPSHOT_SUFFIX = /^-\d{4}-\d{2}-\d{2}$/;

/**
 * The price for a model: its own entry, or the entry it is a dated snapshot of
 * (`gpt-5.5-2026-10-01` is `gpt-5.5`). Anything else is null, and is counted
 * at `UNPRICED_CALL_USD`.
 *
 * Until 22 October 2026 this matched the longest prefix, so `gpt-5-pro` was
 * priced as `gpt-5`, about a twelfth of its list price, and a writer pointed at
 * it would have spent about twelve times what the ceiling counted (final review
 * A, finding 8). A variant is a different model at a different price, and a
 * name the table does not know is the case the unpriced amount exists for.
 */
export function priceFor(model: string, table: Record<string, Price>): Price | null {
  if (Object.prototype.hasOwnProperty.call(table, model)) return table[model] ?? null;
  for (const name of Object.keys(table)) {
    if (model.startsWith(name) && SNAPSHOT_SUFFIX.test(model.slice(name.length))) return table[name] ?? null;
  }
  return null;
}

/**
 * The input a web search may add to a call besides its prompt, in tokens per
 * search: the pages it read come back as input. The probe's one search on 20
 * October 2026 read 10,770 input tokens; this is about twice that.
 */
export const SEARCH_INPUT_TOKENS = 20_000;

/**
 * The most one call may cost, worked out before it is sent, for its
 * reservation against the ceiling (`ai/usage.ts`): the prompt at three
 * characters a token (more tokens than English text holds), the whole output
 * budget the request allows (a reasoning model's thinking is billed from it),
 * and for each search it may run, the search fee and what the search reads. A
 * model the table does not price counts at `UNPRICED_CALL_USD`, as a line of it
 * would.
 */
export function maxCallCostUsd(
  model: string,
  table: Record<string, Price>,
  promptChars: number,
  maxOutputTokens: number,
  searches = 0,
): number {
  const fees = searches * WEB_SEARCH_CALL_USD;
  const price = priceFor(model, table);
  if (price === null) return UNPRICED_CALL_USD + fees;
  const input = Math.ceil(promptChars / 3) + searches * SEARCH_INPUT_TOKENS;
  return (input * price.input + maxOutputTokens * price.output) / 1_000_000 + fees;
}

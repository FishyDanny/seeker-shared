// The optional small-model tier: embeddings, for ranking only.
//
// ## Measured result: it does not currently help. Read this before enabling it.
//
// The idea was sound and the measurement did not support it. The lexical
// scorer's weakness looked specific — it matches "React" to "React" perfectly
// and "help shape how our customers discover us" to nothing, because a
// requirement phrased as an outcome shares no tokens with a block phrased as a
// technology. An embedding model should close that for 45 MB.
//
// Benchmarked against all 355 model-written evaluations, at similarity
// thresholds from 0.40 to 0.62, on both profiles, matching both cue clauses and
// lexicon terms the profile's tags omit: **threshold agreement did not move.**
// Recall stayed at 100% (software) and 78% (creative); lowering the threshold
// only added false positives. The roles the scorer misses are not missed for
// want of a semantic match — they are missed because the score is dominated by
// title seniority and requirement volume, which embeddings say nothing about.
//
// It is kept, off by default, for three reasons: it is correct and it fails
// open, so it costs nothing unused; the negative result is specific to these two
// profiles and this corpus, and a profile whose ads are written less literally
// may differ; and `--benchmark --semantic` makes re-testing that a single
// command rather than a rebuild. What it must not do is get described as an
// improvement — it was measured, and it was not one.
//
// ## Why a model here is still safe
//
// The important property is not its size, it is what it can and cannot do. An
// embedding model **ranks**; it has no generative head and cannot emit a
// sentence. So enabling it cannot introduce a fabricated claim, because nothing
// it produces reaches the output — it only reorders which verified block a
// verbatim quote is taken from. Every guardrail that binds the lexical scorer
// binds this one identically, and for the same structural reason.
//
// It is optional and it fails open, exactly as the pre-filter's old classifier
// did. A machine without Ollama, or without the model pulled, scores lexically
// and says so in the run report — it does not fail the run, and it does not
// silently produce different numbers without saying which tier ran.
//
//   ollama pull all-minilm          # 45 MB on disk, ~100 MB resident
//   SEEKER_EMBED_MODEL=all-minilm npm run score -- --profile danny --semantic
//
// `nomic-embed-text` (274 MB) scores slightly better on long clauses and is the
// other reasonable choice. Anything larger is a chat model, which is the thing
// this whole direction exists to avoid.

const HOST = process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434";
const MODEL = process.env.SEEKER_EMBED_MODEL ?? "all-minilm";
const TIMEOUT_MS = Number(process.env.SEEKER_EMBED_TIMEOUT_MS ?? "20000");

/**
 * Cosine similarity above which a requirement counts as answered by a block.
 *
 * Deliberately high. The failure this must not have is a plausible-looking
 * match: a requirement wrongly counted as covered inflates the score and, worse,
 * removes a real gap from `gap_analysis`, which is guardrail 4's whole subject.
 * An unmatched requirement only costs a slightly lower score.
 */
export const SEMANTIC_THRESHOLD = Number(process.env.SEEKER_EMBED_THRESHOLD ?? "0.62");

interface EmbeddingResponse {
  embeddings?: unknown;
  embedding?: unknown;
}

function asVector(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const vector = value.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return vector.length === value.length && vector.length > 0 ? vector : null;
}

async function post(path: string, body: unknown): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${HOST}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`ollama answered ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalise(vector: number[]): number[] {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum);
  return length === 0 ? vector : vector.map((v) => v / length);
}

/** Both vectors must already be unit length. */
function dot(a: number[], b: number[]): number {
  const size = Math.min(a.length, b.length);
  let total = 0;
  for (let i = 0; i < size; i += 1) total += a[i] * b[i];
  return total;
}

/**
 * Similarity lookups over one run's requirement phrases and block texts.
 *
 * Built once per run rather than per ad: the block side is the same for every
 * ad in a queue, so embedding it once turns an O(ads x blocks) cost into O(ads).
 */
export interface SemanticIndex {
  model: string;
  /** Cosine similarity in [-1, 1]. Returns null when either side is unknown. */
  similarity(phrase: string, blockId: string): number | null;
}

/**
 * How many strings to send in one request.
 *
 * A whole queue's cue phrases is several thousand strings, and Ollama answers
 * 500 for a batch that large rather than streaming it — the first version of
 * this sent everything in one call and the tier silently fell back to lexical on
 * every run. Chunking is the fix, and it also bounds memory on the server side.
 */
const BATCH_SIZE = Number(process.env.SEEKER_EMBED_BATCH ?? "64");

/**
 * Characters per chunk.
 *
 * A conservative stand-in for a token budget. all-minilm's context is 256
 * tokens; at roughly four characters per token that is about 1000 characters,
 * and 480 leaves room for the tokeniser being less generous with technical
 * vocabulary than with prose.
 */
const CHUNK_CHARS = Number(process.env.SEEKER_EMBED_CHUNK_CHARS ?? "480");

/** Split on sentence boundaries, never mid-sentence, and never past the budget. */
export function splitForContext(text: string, budget = CHUNK_CHARS): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= budget) return trimmed === "" ? [] : [trimmed];

  const sentences = trimmed.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    // A single sentence longer than the budget is cut on a word boundary; there
    // is nothing else to split on and dropping it would lose the evidence.
    if (sentence.length > budget) {
      if (current !== "") {
        chunks.push(current.trim());
        current = "";
      }
      const words = sentence.split(/\s+/);
      let piece = "";
      for (const word of words) {
        if (`${piece} ${word}`.trim().length > budget) {
          chunks.push(piece.trim());
          piece = word;
        } else piece = `${piece} ${word}`.trim();
      }
      if (piece.trim() !== "") chunks.push(piece.trim());
      continue;
    }
    if (`${current} ${sentence}`.trim().length > budget) {
      chunks.push(current.trim());
      current = sentence;
    } else current = `${current} ${sentence}`.trim();
  }
  if (current.trim() !== "") chunks.push(current.trim());
  return chunks.filter((c) => c !== "");
}

async function embedChunk(texts: string[]): Promise<number[][]> {
  // Ollama's newer /api/embed takes a batch; the older /api/embeddings takes one
  // string. Try the batch endpoint and fall back, because which one a given
  // install has is not worth making the operator find out.
  try {
    const payload = (await post("/api/embed", { model: MODEL, input: texts })) as EmbeddingResponse;
    const rows = payload.embeddings;
    if (Array.isArray(rows) && rows.length === texts.length) {
      const vectors = rows.map((row) => asVector(row));
      if (vectors.every((v): v is number[] => v !== null)) return vectors.map(normalise);
    }
  } catch {
    // fall through to the single-input endpoint
  }

  const vectors: number[][] = [];
  for (const text of texts) {
    const payload = (await post("/api/embeddings", {
      model: MODEL,
      prompt: text,
    })) as EmbeddingResponse;
    const vector = asVector(payload.embedding);
    if (vector === null) throw new Error("ollama returned no embedding");
    vectors.push(normalise(vector));
  }
  return vectors;
}

async function embedBatch(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    out.push(...(await embedChunk(texts.slice(i, i + BATCH_SIZE))));
  }
  return out;
}

/**
 * Build a semantic index, or return null when the tier is unavailable.
 *
 * Never throws. Every failure — Ollama not running, model not pulled, a timeout
 * mid-batch — degrades to lexical matching, because a scoring run that dies
 * because an optional accelerator was missing would be strictly worse than one
 * that scores slightly less well.
 */
export async function createSemanticIndex(
  phrases: string[],
  blocks: Array<{ id: string; text: string }>,
): Promise<{ index: SemanticIndex | null; reason: string }> {
  const uniquePhrases = [...new Set(phrases.map((p) => p.trim()).filter((p) => p !== ""))];
  if (uniquePhrases.length === 0 || blocks.length === 0) {
    return { index: null, reason: "nothing to embed" };
  }

  try {
    // A block's text is longer than a small embedding model's context — all-minilm
    // holds 256 tokens and a block with its metrics runs past that, which the
    // server answers with "the input length exceeds the context length" rather
    // than truncating. Splitting into chunks and keeping the best match per block
    // is better than truncating: a requirement answered by the block's last
    // achievement would otherwise be invisible.
    const chunked: Array<{ id: string; text: string }> = [];
    for (const block of blocks) {
      for (const chunk of splitForContext(block.text)) chunked.push({ id: block.id, text: chunk });
    }

    const chunkVectors = await embedBatch(chunked.map((c) => c.text));
    const phraseVectors = await embedBatch(uniquePhrases);

    const byBlock = new Map<string, number[][]>();
    chunked.forEach((chunk, i) => {
      byBlock.set(chunk.id, [...(byBlock.get(chunk.id) ?? []), chunkVectors[i]]);
    });
    const byPhrase = new Map<string, number[]>();
    uniquePhrases.forEach((phrase, i) => byPhrase.set(phrase, phraseVectors[i]));

    return {
      index: {
        model: MODEL,
        similarity(phrase: string, blockId: string): number | null {
          const a = byPhrase.get(phrase.trim());
          const chunks = byBlock.get(blockId);
          if (a === undefined || chunks === undefined || chunks.length === 0) return null;
          let best = -1;
          for (const chunk of chunks) best = Math.max(best, dot(a, chunk));
          return best;
        },
      },
      reason: `embeddings from ${MODEL} (${chunked.length} block chunks, ${uniquePhrases.length} phrases)`,
    };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      index: null,
      reason:
        `semantic tier unavailable (${detail}) — scored lexically. ` +
        `Start Ollama and run "ollama pull ${MODEL}" to enable it.`,
    };
  }
}

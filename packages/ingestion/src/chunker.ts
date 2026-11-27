/**
 * Chunking.
 *
 * Chunks are what a model reads and what a citation points at, so the two things that matter
 * are: never split mid-sentence if a paragraph boundary is available, and always carry the page
 * number through. A chunk that cannot say which page it came from cannot support provenance,
 * and provenance is the entire reason extraction writes `extracted_fact` rather than editing a
 * course directly.
 */

export interface Chunk {
  readonly ord: number;
  readonly pageNo: number | null;
  readonly text: string;
  readonly tokenEstimate: number;
}

export interface ChunkOptions {
  /** Target size in characters. ~4 characters per token, so 3200 ≈ 800 tokens. */
  readonly targetChars?: number;
  /** Overlap carried between chunks, so a fact split across a boundary survives in one piece. */
  readonly overlapChars?: number;
  readonly minChars?: number;
}

const DEFAULTS = { targetChars: 3200, overlapChars: 300, minChars: 120 } as const;

export function chunkPages(
  pages: readonly { pageNo: number; text: string }[],
  options: ChunkOptions = {},
): Chunk[] {
  const target = options.targetChars ?? DEFAULTS.targetChars;
  const overlap = options.overlapChars ?? DEFAULTS.overlapChars;
  const min = options.minChars ?? DEFAULTS.minChars;

  const chunks: Chunk[] = [];
  let ord = 0;

  for (const page of pages) {
    if (page.text.trim().length === 0) continue;

    for (const piece of splitText(page.text, target, overlap, min)) {
      chunks.push({
        ord: ord++,
        pageNo: page.pageNo,
        text: piece,
        tokenEstimate: Math.ceil(piece.length / 4),
      });
    }
  }

  return chunks;
}

/**
 * Split on paragraph boundaries, falling back to sentences, then to a hard cut.
 *
 * The fallback chain matters for the documents this actually sees: a syllabus is paragraphs, a
 * scanned page OCRs into one long run with no blank lines, and a table of contents is neither.
 */
function splitText(text: string, target: number, overlap: number, min: number): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= target) return trimmed.length >= min ? [trimmed] : [trimmed];

  const out: string[] = [];
  const paragraphs = trimmed.split(/\n{2,}/);
  let current = '';

  const flush = (): void => {
    const piece = current.trim();
    if (piece.length > 0) out.push(piece);
    // Carry the tail forward so a definition split across a boundary is intact in one chunk.
    current = overlap > 0 && piece.length > overlap ? `${piece.slice(-overlap)}\n` : '';
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > target) {
      // A single oversized paragraph: break it on sentence ends rather than mid-word.
      for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
        if (current.length + sentence.length > target) flush();
        current += `${sentence} `;
        // Even a sentence can exceed the target (an OCR run with no punctuation at all).
        while (current.length > target * 1.5) {
          out.push(current.slice(0, target).trim());
          current = current.slice(target - overlap);
        }
      }
      continue;
    }

    if (current.length + paragraph.length > target) flush();
    current += `${paragraph}\n\n`;
  }

  const last = current.trim();
  if (last.length > 0) out.push(last);

  return out.filter((c) => c.length > 0);
}

/** Rough token count. Good enough for budgeting; never used for billing. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

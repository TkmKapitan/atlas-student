/**
 * Deciding whether a transcription can be believed.
 *
 * Vision models fail at reading in a specific and dangerous way: they do not return an error,
 * they return fluent, well-formatted, plausible text that is not on the page. A blurred
 * photograph of a calculus page produces a paragraph about calculus. It is grammatical, it is
 * on-topic, and it is fiction — and a student revising from it would be revising from
 * something no one wrote.
 *
 * Nothing here asks a model anything. Every check is arithmetic on the pixels and the
 * characters, because the failure being guarded against is precisely a model that is confident
 * and wrong. The image statistics are the ground truth: a page cannot contain more writing
 * than it has ink to write with.
 */

import type { ImageStats } from './image.ts';
import type { Agreement } from './compare.ts';

/** Below this the transcription is discarded rather than stored — it is not evidence. */
export const REJECT_BELOW = 0.55;

/** At or above this a page may be used for extracting facts. Below, it is for reading only. */
export const TRUSTED_AT = 0.9;

/** A photograph narrower than this cannot resolve body text, whatever the model claims. */
const MIN_USABLE_EDGE = 900;

/** Below this, the image holds no glyph-like detail at all. */
const MIN_EDGE_DENSITY = 0.0015;

/**
 * The ink budget, in dark pixels per character.
 *
 * Real pages sit far above this. A body character at the resolution OCR runs at covers on the
 * order of thirty to a hundred dark pixels, so four leaves the better part of an order of
 * magnitude of headroom for faint print, thin handwriting and sparse title pages — while still
 * catching a model that answers a nearly-empty page with three paragraphs.
 */
const MIN_INK_PIXELS_PER_CHAR = 4;

/** A line repeated more times than this in a row is a decoding loop, not a document. */
const MAX_CONSECUTIVE_REPEATS = 4;

export const OcrProblems = [
  'empty',
  'model_refused',
  'described_instead_of_read',
  'repetition_loop',
  'more_text_than_ink',
  'no_detail_in_image',
  'low_resolution',
  'readings_disagree',
  'marked_unreadable',
] as const;
export type OcrProblem = (typeof OcrProblems)[number];

export interface Verdict {
  /** The text worth storing, after preamble and loops are removed. */
  readonly text: string;
  readonly confidence: number;
  readonly usable: boolean;
  /** True when the text may be used to extract facts, not merely read. */
  readonly trusted: boolean;
  readonly problems: readonly OcrProblem[];
  /** One plain sentence per problem, written for the student, not for a log. */
  readonly notes: readonly string[];
}

/**
 * Openers a model uses when it is talking *about* the image rather than reading it.
 *
 * Split in two because they mean opposite things: a preamble is harmless chatter before a real
 * transcription and is simply removed, while a description means no transcription happened at
 * all and the result must be thrown away.
 */
const PREAMBLE = /^(?:here(?:'s| is)[^\n:]*:|transcription:|the text (?:reads|is):|sure[,!.][^\n]*:)\s*/i;

const REFUSAL =
  /^\s*(?:i(?:'m| am)? (?:sorry|unable|afraid)|i (?:can(?:'|no)?t|cannot|won'?t)\b|unable to|as an ai\b|sorry[,.]? )/i;

const DESCRIPTION =
  /^\s*(?:th(?:is|e) (?:image|picture|photo|page|document)\s+(?:shows|is|appears|contains|depicts)|it (?:appears|seems|looks like)\b|the (?:provided|attached) image\b)/i;

/**
 * Judge one page.
 *
 * `stats` must describe the image that was actually sent to the model — measuring the
 * full-resolution original while the model saw a downscaled copy would compare a transcription
 * against ink it never had the chance to see.
 */
export function verifyTranscription(
  agreement: Agreement,
  stats: ImageStats,
  options: { readonly rasterised: boolean } = { rasterised: true },
): Verdict {
  const problems: OcrProblem[] = [];
  const notes: string[] = [];

  const cleaned = removeLoops(agreement.lines.map((l) => l.text));
  if (cleaned.removed > 0) {
    problems.push('repetition_loop');
    notes.push(
      `The reader got stuck repeating the same line ${cleaned.removed + MAX_CONSECUTIVE_REPEATS} times. The repeats were removed; check this page by eye.`,
    );
  }

  const text = cleaned.lines.map(stripPreamble).filter((l) => l.length > 0).join('\n').trim();
  const characters = text.replace(/\s/g, '').length;

  if (characters === 0) {
    return {
      text: '',
      confidence: 0,
      usable: false,
      trusted: false,
      problems: ['empty'],
      notes: ['Nothing readable was found on this page.'],
    };
  }

  const head = text.slice(0, 220);
  if (REFUSAL.test(head)) {
    return reject('model_refused', 'The reader declined to transcribe this page, so nothing was saved from it.');
  }
  if (DESCRIPTION.test(head)) {
    return reject(
      'described_instead_of_read',
      'The reader described the page instead of transcribing it, which means it could not make out the text. Nothing was saved from it.',
    );
  }

  // The ink budget. A page physically cannot carry more characters than its dark pixels allow,
  // whatever the model produced, and this is the check that catches invented prose outright.
  if (options.rasterised && characters * MIN_INK_PIXELS_PER_CHAR > stats.inkPixels) {
    return reject(
      'more_text_than_ink',
      'The reader returned more text than there are marks on the page. That text was invented, so it was discarded.',
    );
  }
  if (options.rasterised && stats.edgeDensity < MIN_EDGE_DENSITY && characters > 40) {
    return reject(
      'no_detail_in_image',
      'This page has no sharp detail — it is blank or badly out of focus — so the text the reader returned could not have come from it.',
    );
  }

  let confidence = agreement.score;

  // A number that changed between the readings is its own category of problem. It barely
  // moves a character-similarity score and it is the difference between an exam worth 40% and
  // one worth 60% — so on its own it blocks the page from being used for facts.
  if (agreement.numericConflicts > 0) {
    problems.push('readings_disagree');
    notes.push(
      `The two readings disagree about a number on ${agreement.numericConflicts} line(s). Numbers are what course facts are built from, so nothing was taken from this page — check those lines against the image.`,
    );
  } else if (agreement.score < 0.8) {
    problems.push('readings_disagree');
    notes.push(
      `The page was read twice and the two readings differ on ${agreement.totalLines - agreement.agreedLines} of ${agreement.totalLines} lines. Those lines are marked below.`,
    );
  }

  // Marks the model was told to leave where it could not read a word. These are the *good*
  // failure — they cost confidence but they are not a reason to distrust the rest.
  const unreadable = (text.match(/\[\?\]/g) ?? []).length;
  const words = Math.max(1, text.split(/\s+/).length);
  const unreadableRatio = unreadable / words;
  if (unreadable > 0) {
    problems.push('marked_unreadable');
    notes.push(
      `${unreadable} word(s) could not be made out and are shown as [?]. The original image is kept, so you can read them yourself.`,
    );
    // Capped well above the rejection threshold on purpose. A model that says "I could not
    // read this word" is doing the right thing, and punishing that hard enough to throw the
    // page away would teach the system to prefer a confident guess.
    confidence *= 1 - Math.min(0.35, unreadableRatio * 2);
  }

  if (options.rasterised && Math.max(stats.width, stats.height) < MIN_USABLE_EDGE) {
    problems.push('low_resolution');
    notes.push(
      `This page is only ${stats.width}x${stats.height} pixels, which is too small to read small print reliably. A sharper photo would give a much better result.`,
    );
    confidence *= 0.75;
  }

  if (agreement.extraLines.length > 0) {
    notes.push(
      `The second reading contained ${agreement.extraLines.length} line(s) the first did not. They were not added to the text.`,
    );
  }

  confidence = Math.max(0, Math.min(1, confidence));

  return {
    text,
    confidence,
    usable: confidence >= REJECT_BELOW,
    trusted: confidence >= TRUSTED_AT && problems.length === 0,
    problems,
    notes,
  };

  function reject(problem: OcrProblem, note: string): Verdict {
    return { text: '', confidence: 0, usable: false, trusted: false, problems: [problem], notes: [note] };
  }
}

/** Drop the "Here is the transcription:" a model prepends when it cannot resist being helpful. */
export function stripPreamble(line: string): string {
  return line.replace(PREAMBLE, '').trim();
}

/**
 * Collapse a decoding loop.
 *
 * Repeats are cut to the limit rather than to one, because documents do legitimately repeat a
 * short line — a ruled worksheet, a column of the same unit — and truncating those to a single
 * occurrence would be its own quiet corruption.
 */
export function removeLoops(lines: readonly string[]): { lines: string[]; removed: number } {
  const out: string[] = [];
  let removed = 0;
  let run = 0;
  let previous: string | null = null;

  for (const line of lines) {
    const key = line.trim().toLowerCase();
    if (key.length > 0 && key === previous) {
      run++;
      if (run >= MAX_CONSECUTIVE_REPEATS) {
        removed++;
        continue;
      }
    } else {
      run = 0;
      previous = key;
    }
    out.push(line);
  }

  return { lines: out, removed };
}

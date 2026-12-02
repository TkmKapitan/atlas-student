/**
 * Reading a page that has no text layer.
 *
 * The shape of one page's OCR:
 *
 *   pixels → shading correction → downscale → measure
 *          → read it twice under different sampling
 *          → align the two readings
 *          → judge against the pixels
 *
 * The two readings are the point. A single pass gives text and no way to know whether it came
 * off the page or out of the model, and a model's own confidence number does not distinguish
 * those two cases. Two passes do: a page the model can actually read comes back the same both
 * times, and a page it is guessing at does not.
 *
 * That costs twice the inference. On a local GPU that cost is time, not money, and the thing
 * being bought is the difference between notes a student can revise from and notes that
 * quietly contain sentences nobody wrote.
 */

import {
  ok,
  err,
  isErr,
  atlasError,
  type Result,
  type AtlasError,
  type Message,
  type RouteHints,
  type DataSensitivity,
} from '@atlas/contracts';
import type { Orchestrator } from '@atlas/ai';
import { correctShading, downscale, measure, type Bitmap, type ImageStats } from './image.ts';
import { encodePng } from './png.ts';
import { rasterisePdfPages } from './raster.ts';
import { wrapImageAsPdf } from './wrap.ts';
import { compareReadings, type AlignedLine } from './compare.ts';
import { verifyTranscription, type OcrProblem, type Verdict } from './verify.ts';

/**
 * The long edge of the image handed to the model.
 *
 * High enough that 10-point body text stays legible, low enough that a 7B vision model on 8 GB
 * of VRAM does not spend its whole context on image tiles. Pages are never enlarged to reach
 * it — see `downscale`.
 */
const MAX_IMAGE_EDGE = 2000;

/** Enough for a dense page of text plus LaTeX, and a hard stop on a runaway loop. */
const MAX_OUTPUT_TOKENS = 3200;

/** A local vision model on a busy GPU is slow, and being slow is not being broken. */
const PAGE_TIMEOUT_MS = 300_000;

/** Greedy first, then a genuinely different sample. Identical settings would prove nothing. */
const FIRST_PASS_TEMPERATURE = 0;
const SECOND_PASS_TEMPERATURE = 0.4;

/** A page this empty is not sent to a model at all (§56). */
const BLANK_EDGE_DENSITY = 0.0012;
const BLANK_INK_RATIO = 0.004;

export interface OcrPage {
  readonly pageNo: number;
  readonly text: string;
  readonly confidence: number;
  /** False when the reading was rejected outright; `text` is then empty. */
  readonly usable: boolean;
  /** True when the text is reliable enough to extract facts from, not merely to read. */
  readonly trusted: boolean;
  readonly problems: readonly OcrProblem[];
  readonly notes: readonly string[];
  /** Lines the two readings disagreed on, with both versions. */
  readonly uncertainLines: readonly AlignedLine[];
  /** Lines only the second reading produced. Deliberately not merged into the text. */
  readonly extraLines: readonly string[];
  readonly model: string | null;
  /** The exact image the model was shown, kept so the student can check it. */
  readonly image: { readonly png: Uint8Array; readonly width: number; readonly height: number } | null;
  readonly stats: ImageStats | null;
}

export interface TranscribeInput {
  readonly data: Uint8Array;
  /** 1-based page numbers to read. For a bare image, use `[1]`. */
  readonly pageNumbers: readonly number[];
  readonly isPdf: boolean;
  /** Data classes the student agreed may go to a cloud model for these pages (see RouteHints). */
  readonly consented?: readonly DataSensitivity[];
}

/**
 * Data classes this task carries.
 *
 * `personal_identity` is included on purpose, and it is what keeps OCR on the local GPU under
 * the default policy. A photographed page is very often the student's own work — their name in
 * the header, their handwriting, their marked assignment — and nothing in the image tells us
 * whether this one is. Deciding that in the safe direction costs nothing here, because vision
 * OCR runs locally anyway.
 */
const OCR_HINTS: RouteHints = {
  requires: ['vision'],
  sensitivity: ['coursework', 'student_response', 'personal_identity'],
  preferLocal: true,
};

/**
 * Prepare a page for a vision model.
 *
 * Exported so the benchmark measures the pipeline that actually runs rather than a parallel one
 * built to resemble it. A benchmark of a slightly different code path is a benchmark of nothing.
 */
export function prepareForOcr(
  bitmap: Bitmap,
  rasterised = true,
): { png: Uint8Array; stats: ImageStats; width: number; height: number } {
  const flattened = rasterised ? correctShading(bitmap) : bitmap;
  const sized = downscale(flattened, MAX_IMAGE_EDGE);
  return {
    png: encodePng(sized.grey, sized.width, sized.height, 'grey'),
    stats: measure(sized),
    width: sized.width,
    height: sized.height,
  };
}

/** The transcription instruction, exported for the same reason as `prepareForOcr`. */
export const OCR_INSTRUCTION = [
  'Transcribe this page exactly as it appears.',
  '',
  '- Copy the text character for character. Do not correct spelling, grammar or arithmetic,',
  '  even where it is obviously wrong.',
  '- Do not translate. Keep the original language, including any accents and diacritics.',
  '- Do not summarise, explain, or add anything that is not printed or written on the page.',
  '- Keep the line breaks and the reading order of the page. Transcribe columns one after',
  '  the other, left column first.',
  '- Write mathematics as LaTeX between dollar signs, for example $f(x) = x^2 + 1$.',
  '- If you cannot make out a word, write [?] in its place. Never guess at a word.',
  '- If a whole area is unreadable, write [unreadable] on its own line.',
  '- If the page has no text on it at all, reply with exactly: (no text)',
  '',
  'Reply with the transcription and nothing else. No preamble, no commentary, no summary.',
].join('\n');

/**
 * Read the given pages.
 *
 * Pages are returned in the order requested, including the ones that failed — a page silently
 * missing from the result would appear in the student's notes as an unexplained gap.
 */
export async function transcribePages(
  ai: Orchestrator,
  input: TranscribeInput,
): Promise<Result<OcrPage[], AtlasError>> {
  const prepared = await prepareImages(input);
  if (isErr(prepared)) return prepared;

  const out: OcrPage[] = [];
  for (const page of prepared.value) {
    if (page.bitmap === null) {
      out.push(unreadable(page.pageNo, page.reason ?? 'this page could not be turned into an image'));
      continue;
    }
    out.push(await transcribeOne(ai, page.pageNo, page.bitmap, page.rasterised, input.consented ?? []));
  }
  return ok(out);
}

// --- one page ----------------------------------------------------------------

async function transcribeOne(
  ai: Orchestrator,
  pageNo: number,
  bitmap: Bitmap,
  rasterised: boolean,
  consented: readonly DataSensitivity[],
): Promise<OcrPage> {
  const { png, stats, width, height } = prepareForOcr(bitmap, rasterised);

  // Counting the ink is free and settles the question for a genuinely blank page. Asking a
  // vision model instead would cost two inferences and invite it to invent something.
  if (rasterised && stats.edgeDensity < BLANK_EDGE_DENSITY && stats.inkRatio < BLANK_INK_RATIO) {
    return {
      ...unreadable(pageNo, 'This page is blank — there is nothing on it to read.'),
      problems: ['empty'],
      stats,
    };
  }

  const messages: Message[] = [
    { role: 'user', content: OCR_INSTRUCTION, images: [Buffer.from(png).toString('base64')] },
  ];

  const first = await read(ai, messages, FIRST_PASS_TEMPERATURE, consented);
  if (isErr(first)) {
    return {
      ...unreadable(pageNo, describeFailure(first.error)),
      image: { png, width, height },
      stats,
    };
  }

  // "(no text)" is the instructed answer for an empty page, and a second opinion on emptiness
  // is not worth a second inference.
  if (isNoText(first.value.text)) {
    return {
      ...unreadable(pageNo, 'The reader found no text on this page.'),
      problems: ['empty'],
      model: first.value.model,
      image: { png, width, height },
      stats,
    };
  }

  const second = await read(ai, messages, SECOND_PASS_TEMPERATURE, consented);
  // A failed second pass is not a failed page: the first reading stands, with no cross-check
  // behind it. Saying so is more useful than throwing away a transcription that may be fine.
  const agreement = isErr(second)
    ? compareReadings(first.value.text, first.value.text)
    : compareReadings(first.value.text, second.value.text);

  const verdict = verifyTranscription(agreement, stats, { rasterised });
  const notes = isErr(second)
    ? [
        ...verdict.notes,
        'This page was only read once — the second reading failed, so there is no cross-check behind it.',
      ]
    : verdict.notes;

  return {
    pageNo,
    text: verdict.text,
    // Without a second reading there is nothing measuring this, so it cannot be trusted for
    // anything beyond reading.
    confidence: isErr(second) ? Math.min(verdict.confidence, 0.6) : verdict.confidence,
    usable: verdict.usable,
    trusted: verdict.trusted && !isErr(second),
    problems: verdict.problems,
    notes,
    uncertainLines: uncertainOf(agreement.lines, verdict),
    extraLines: agreement.extraLines,
    model: first.value.model,
    image: { png, width, height },
    stats,
  };
}

async function read(
  ai: Orchestrator,
  messages: readonly Message[],
  temperature: number,
  consented: readonly DataSensitivity[],
): Promise<Result<{ text: string; model: string }, AtlasError>> {
  const hints: RouteHints = consented.length > 0 ? { ...OCR_HINTS, consented } : OCR_HINTS;
  const result = await ai.text('ocr_handwriting', messages, hints, {
    temperature,
    maxTokens: MAX_OUTPUT_TOKENS,
    timeoutMs: PAGE_TIMEOUT_MS,
  });
  if (isErr(result)) return result;
  return ok({ text: result.value.text, model: result.value.report.route.model });
}

/** Lines worth showing the student. A rejected page has no text, so it has nothing to show. */
function uncertainOf(lines: readonly AlignedLine[], verdict: Verdict): AlignedLine[] {
  if (!verdict.usable) return [];
  return lines.filter((line) => line.agreement < 1 && line.text.trim().length > 0);
}

// --- getting pixels ----------------------------------------------------------

interface PreparedPage {
  readonly pageNo: number;
  readonly bitmap: Bitmap | null;
  readonly reason: string | null;
  /** False when the pixels could not be recovered and the guards that need them are off. */
  readonly rasterised: boolean;
}

async function prepareImages(input: TranscribeInput): Promise<Result<PreparedPage[], AtlasError>> {
  if (input.isPdf) {
    const pages = await rasterisePdfPages(input.data, input.pageNumbers);
    return ok(pages.map((p) => ({ ...p, rasterised: true })));
  }

  // A bare image: route it through the PDF decoder so the pixel checks apply to it too.
  const wrapped = wrapImageAsPdf(input.data);
  if (!wrapped) {
    return err(
      atlasError(
        'unsupported',
        'this image format cannot be decoded for OCR — save it as a JPEG or PDF and try again',
      ),
    );
  }

  const pages = await rasterisePdfPages(wrapped.pdf, [1]);
  const page = pages[0];
  if (!page || page.bitmap === null) {
    return err(atlasError('corrupt_data', page?.reason ?? 'the image could not be decoded'));
  }
  return ok([{ pageNo: 1, bitmap: page.bitmap, reason: null, rasterised: true }]);
}

// --- helpers -----------------------------------------------------------------

const isNoText = (text: string): boolean => /^\s*\(?\s*no text\s*\)?\s*$/i.test(text.trim());

function unreadable(pageNo: number, reason: string): OcrPage {
  return {
    pageNo,
    text: '',
    confidence: 0,
    usable: false,
    trusted: false,
    problems: [],
    notes: [reason],
    uncertainLines: [],
    extraLines: [],
    model: null,
    image: null,
    stats: null,
  };
}

function describeFailure(error: AtlasError): string {
  return error.kind === 'no_route_available'
    ? 'No vision model is installed, so this page could not be read. Run "pnpm ai:setup" and try again.'
    : `This page could not be read: ${error.message}`;
}


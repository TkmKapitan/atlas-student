/**
 * OCR tests.
 *
 * Two things are being proved here, and only the second one is unusual.
 *
 * The first is that the pixel path works: a real PDF containing a real image comes back as the
 * pixels that went in. That is checked by round-tripping through actual files rather than
 * mocks, because a rasteriser that passes against a hand-made object has tested nothing.
 *
 * The second is that the system refuses to believe a model that is making things up. Every one
 * of these cases is a real failure mode of vision OCR — inventing prose for a blank page,
 * looping on one line, describing the image instead of reading it, quietly dropping half a
 * page — and each is caught by arithmetic rather than by asking a model to grade itself.
 */

import { describe, it, expect } from 'vitest';
import {
  ok,
  instant,
  type Result,
  type AtlasError,
  type Provider,
  type Capability,
  type CompletionRequest,
  type CompletionResponse,
  type EmbedResponse,
  type HealthState,
  type ModelDescriptor,
} from '@atlas/contracts';
import { Orchestrator, ProviderRegistry, type ModelEntry } from '@atlas/ai';

import { encodePng, readPngSize } from './ocr/png.ts';
import { toGreyscale, downscale, correctShading, measure, type Bitmap } from './ocr/image.ts';
import { rasterisePdfPages } from './ocr/raster.ts';
import { wrapImageAsPdf, readJpegHeader, readPng, decodePng } from './ocr/wrap.ts';
import { crc32, deflateSync } from 'node:zlib';
import { compareReadings, similarity, normaliseForCompare } from './ocr/compare.ts';
import { verifyTranscription, removeLoops, stripPreamble } from './ocr/verify.ts';
import { transcribePages, prepareForOcr } from './ocr/ocr.ts';
import { renderTextPage, degrade } from './ocr/render.ts';
import { blankPage, textLikePage, blurredPage, makeImagePdf, makeJpegHeader, makePdf } from './fixtures.ts';

const asBitmap = (page: { width: number; height: number; grey: Uint8Array }): Bitmap => page;

// --- PNG ---------------------------------------------------------------------

describe('PNG encoding', () => {
  it('writes a header a reader can get the dimensions back out of', () => {
    const png = encodePng(new Uint8Array(12 * 8).fill(200), 12, 8, 'grey');
    expect(readPngSize(png)).toEqual({ width: 12, height: 8 });
  });

  it('starts with the PNG signature', () => {
    const png = encodePng(new Uint8Array(4).fill(0), 2, 2, 'grey');
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('refuses data that does not match the dimensions rather than writing a corrupt file', () => {
    expect(() => encodePng(new Uint8Array(10), 5, 5, 'grey')).toThrow(RangeError);
    expect(() => encodePng(new Uint8Array(4), 0, 4, 'grey')).toThrow(RangeError);
  });

  it('round-trips real pixels through a real PDF decoder', async () => {
    // The strongest available check: encode, wrap in a PDF, and read it back with pdf.js. If
    // the CRC, the filter or the zlib stream were wrong, this would not decode at all.
    const source = textLikePage(160, 120, 6);
    const png = encodePng(source.grey, source.width, source.height, 'grey');

    const wrapped = wrapImageAsPdf(png);
    expect(wrapped).not.toBeNull();

    const [page] = await rasterisePdfPages(wrapped!.pdf, [1]);
    expect(page?.bitmap).not.toBeNull();
    expect(page!.bitmap!.width).toBe(source.width);
    expect(page!.bitmap!.height).toBe(source.height);
    expect([...page!.bitmap!.grey]).toEqual([...source.grey]);
  });
});

// --- image preparation -------------------------------------------------------

describe('image preparation', () => {
  it('never enlarges a small photograph', () => {
    const small = asBitmap(blankPage(300, 400));
    expect(downscale(small, 2000)).toBe(small);
  });

  it('shrinks to the requested long edge, keeping the aspect ratio', () => {
    const out = downscale(asBitmap(blankPage(2000, 1000)), 500);
    expect(out.width).toBe(500);
    expect(out.height).toBe(250);
  });

  it('averages when shrinking, so a thin dark line is not dropped', () => {
    // Nearest-neighbour sampling would land between the rows and lose the line entirely — a
    // dropped hairline is a dropped minus sign.
    const width = 200;
    const height = 200;
    const grey = new Uint8Array(width * height).fill(255);
    for (let x = 0; x < width; x++) grey[101 * width + x] = 0;

    const out = downscale({ width, height, grey }, 50);
    const darkest = Math.min(...out.grey);
    expect(darkest).toBeLessThan(240);
  });

  it('flattens a lighting gradient without erasing the writing', () => {
    // A page lit from one side: bright at the left, dark at the right, with ink throughout.
    const source = textLikePage(600, 400, 12);
    const lit = new Uint8Array(source.grey);
    for (let y = 0; y < source.height; y++) {
      for (let x = 0; x < source.width; x++) {
        const shade = 1 - (x / source.width) * 0.6;
        lit[y * source.width + x] = Math.round(source.grey[y * source.width + x]! * shade);
      }
    }

    const before = { width: source.width, height: source.height, grey: lit };
    const after = correctShading(before);

    const paperAt = (bitmap: Bitmap, x: number): number => bitmap.grey[1 * bitmap.width + x]!;
    const spreadBefore = paperAt(before, 10) - paperAt(before, source.width - 10);
    const spreadAfter = paperAt(after, 10) - paperAt(after, source.width - 10);
    expect(spreadAfter).toBeLessThan(spreadBefore / 2);

    // The ink is still ink: correction must not turn the page uniformly white.
    expect(measure(after).inkRatio).toBeGreaterThan(0.05);
  });

  it('tells a page of writing apart from a blank one', () => {
    const blank = measure(asBitmap(blankPage(600, 800)));
    const text = measure(asBitmap(textLikePage(600, 800, 20)));

    expect(blank.inkRatio).toBeLessThan(0.001);
    expect(blank.edgeDensity).toBeLessThan(0.001);
    expect(text.inkRatio).toBeGreaterThan(0.05);
    expect(text.edgeDensity).toBeGreaterThan(0.005);
  });

  it('tells a sharp page apart from an out-of-focus one', () => {
    // Both have ink. Only one has edges, which is what distinguishes a readable photograph
    // from one where a model would be guessing.
    const sharp = measure(asBitmap(textLikePage(600, 800, 20)));
    const blurred = measure(asBitmap(blurredPage(600, 800)));
    expect(blurred.edgeDensity).toBeLessThan(sharp.edgeDensity / 4);
  });

  it('converts colour to luminance', () => {
    const rgb = new Uint8Array([255, 255, 255, 0, 0, 0]);
    const grey = toGreyscale(rgb, 2, 1, 3);
    expect(grey.grey[0]).toBeGreaterThan(240);
    expect(grey.grey[1]).toBeLessThan(15);
  });
});

// --- rasterising -------------------------------------------------------------

describe('getting pixels out of a PDF', () => {
  it('reads back the photograph that was put in', async () => {
    const source = textLikePage(300, 200, 8);
    const pdf = makeImagePdf([source]);

    const [page] = await rasterisePdfPages(pdf, [1]);
    expect(page?.reason).toBeNull();
    expect(page!.bitmap!.width).toBe(300);
    expect(page!.bitmap!.height).toBe(200);
    expect([...page!.bitmap!.grey]).toEqual([...source.grey]);
  });

  it('keeps pages in order and reads only the ones asked for', async () => {
    const pdf = makeImagePdf([textLikePage(100, 80, 3), blankPage(100, 80), textLikePage(100, 80, 5)]);
    const pages = await rasterisePdfPages(pdf, [3, 1]);
    expect(pages.map((p) => p.pageNo)).toEqual([1, 3]);
  });

  it('explains a page it cannot turn into an image instead of dropping it', async () => {
    // A text PDF has no embedded image at all, which is a real case: a page of vector
    // drawings with no text layer either.
    const [page] = await rasterisePdfPages(makePdf(['some text']), [1]);
    expect(page?.bitmap).toBeNull();
    expect(page?.reason).toMatch(/no embedded image/i);
  });

  it('ignores page numbers that do not exist', async () => {
    expect(await rasterisePdfPages(makeImagePdf([blankPage(60, 60)]), [7])).toEqual([]);
  });
});

// --- wrapping bare images ----------------------------------------------------

describe('wrapping an image for decoding', () => {
  it('finds the frame size past the metadata segments', () => {
    expect(readJpegHeader(makeJpegHeader(1600, 1200))).toEqual({
      width: 1600,
      height: 1200,
      components: 3,
    });
  });

  it('reads a greyscale JPEG', () => {
    expect(readJpegHeader(makeJpegHeader(800, 600, 1))?.components).toBe(1);
  });

  it('is not fooled by something that is not a JPEG', () => {
    expect(readJpegHeader(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(readJpegHeader(encodePng(new Uint8Array(4), 2, 2, 'grey'))).toBeNull();
  });

  it('accepts the PNG shapes it can carry and refuses the rest', () => {
    const grey = encodePng(new Uint8Array(64).fill(120), 8, 8, 'grey');
    expect(readPng(grey)).toMatchObject({ width: 8, height: 8, colours: 1 });

    const rgb = encodePng(new Uint8Array(8 * 8 * 3).fill(120), 8, 8, 'rgb');
    expect(readPng(rgb)?.colours).toBe(3);

    // Not a PNG at all, and a PNG with a truncated body: both refused rather than half-read.
    expect(readPng(new Uint8Array(40))).toBeNull();
    expect(readPng(grey.subarray(0, 20))).toBeNull();
  });

  it('decodes a screenshot with an alpha channel onto white, through every row filter', () => {
    // Two RGBA pixels per row: opaque black, then fully transparent red.
    const width = 2;
    const pixels = [0, 0, 0, 255, 255, 0, 0, 0];
    const rows: number[] = [];
    // Row 1 unfiltered; row 2 "Sub" (each byte minus the one a pixel to its left).
    rows.push(0, ...pixels);
    rows.push(1, ...pixels.map((v, i) => (i >= 4 ? (v - pixels[i - 4]! + 256) & 0xff : v)));
    const png = makePng(width, 2, 6, Uint8Array.from(rows));

    expect(readPng(png)).toBeNull();
    const decoded = decodePng(png);
    expect(decoded).toMatchObject({ width: 2, height: 2, colours: 3 });
    expect([...decoded!.samples]).toEqual([0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255]);
    expect(wrapImageAsPdf(png)).not.toBeNull();
  });

  it('refuses a PNG whose pixel data is shorter than its header says', () => {
    expect(decodePng(makePng(64, 64, 6, new Uint8Array(10)))).toBeNull();
  });
});

function makePng(width: number, height: number, colourType: number, filtered: Uint8Array): Uint8Array {
  const chunk = (type: string, body: Uint8Array): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(filtered)),
      chunk('IEND', new Uint8Array(0)),
    ]),
  );
}

// --- drawing a page of known text --------------------------------------------

describe('drawing a page to be read back', () => {
  /** The 5×7 cell at a given character position, as booleans. */
  const cellAt = (bitmap: Bitmap, column: number): boolean[][] =>
    Array.from({ length: 7 }, (_, row) =>
      Array.from({ length: 5 }, (_, col) => bitmap.grey[row * bitmap.width + column * 6 + col]! < 128),
    );

  it('draws the glyph the font table says it should', () => {
    // Pins the table itself. It is one string indexed by character code, so a single missing
    // byte would silently shift every glyph after it — and a benchmark scored against a page
    // of subtly wrong letters would be measuring nothing while looking healthy.
    const A = [0x7e, 0x11, 0x11, 0x11, 0x7e];
    const rendered = cellAt(renderTextPage(['A'], { scale: 1, margin: 0 }), 0);

    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        expect(rendered[row]![col]).toBe(((A[col]! >> row) & 1) === 1);
      }
    }
  });

  it('draws different characters differently', () => {
    const page = renderTextPage(['HI0O1l'], { scale: 1, margin: 0 });
    const cells = [0, 1, 2, 3, 4, 5].map((i) => JSON.stringify(cellAt(page, i)));
    expect(new Set(cells).size).toBe(cells.length);
  });

  it('leaves a space blank, and anything it has no glyph for too', () => {
    const blank = renderTextPage([' '], { scale: 2, margin: 0 });
    expect(measure(blank).inkRatio).toBe(0);

    // A box or a question mark would be a character the model is asked to read and nobody
    // wrote. Better to draw nothing.
    const foreign = renderTextPage(['é'], { scale: 2, margin: 0 });
    expect(measure(foreign).inkRatio).toBe(0);
  });

  it('sizes the page to the text', () => {
    const one = renderTextPage(['ABC'], { scale: 2, margin: 4 });
    const two = renderTextPage(['ABC', 'DEF'], { scale: 2, margin: 4 });
    expect(two.height).toBeGreaterThan(one.height);
    expect(two.width).toBe(one.width);
  });

  it('degrades the same way every time, given the same seed', () => {
    // A benchmark whose input drifts between runs cannot tell a model that got worse from a
    // page that got harder.
    const page = renderTextPage(['MATH 101'], { scale: 4 });
    const a = degrade(page, { lighting: 0.4, blur: 2, noise: 10, seed: 5 });
    const b = degrade(page, { lighting: 0.4, blur: 2, noise: 10, seed: 5 });
    const c = degrade(page, { lighting: 0.4, blur: 2, noise: 10, seed: 6 });

    expect([...a.grey]).toEqual([...b.grey]);
    expect([...a.grey]).not.toEqual([...c.grey]);
  });

  it('makes a page harder in the ways a camera makes it harder', () => {
    const page = renderTextPage(['MATH 101 - Calculus I', 'Week 3: Limits'], { scale: 6 });
    const sharp = measure(page);

    expect(measure(degrade(page, { blur: 4 })).edgeDensity).toBeLessThan(sharp.edgeDensity);

    // Lighting darkens one side and leaves the other, which is exactly what shading correction
    // exists to undo.
    const lit = degrade(page, { lighting: 0.5 });
    const left = lit.grey[Math.floor(lit.width * 0.02)]!;
    const right = lit.grey[Math.floor(lit.width * 0.98)]!;
    expect(right).toBeLessThan(left);
  });

  it('survives the real OCR preparation with its text intact', () => {
    // End to end on the pixel side: draw, photograph badly, run the production preparation,
    // and check the page still looks like a page of writing rather than a grey smear.
    const page = renderTextPage(
      ['MATH 101 - Calculus I', 'Week 3: Limits and Continuity', 'Midterm exam: 40% of the grade.'],
      { scale: 6 },
    );
    const photographed = degrade(page, { lighting: 0.5, blur: 2, noise: 10, seed: 3 });
    const prepared = prepareForOcr(photographed);

    expect(prepared.stats.edgeDensity).toBeGreaterThan(0.002);
    expect(prepared.stats.inkRatio).toBeGreaterThan(0.02);
    expect(prepared.stats.inkRatio).toBeLessThan(0.5); // the shadow was flattened, not counted as ink
    expect(readPngSize(prepared.png)).toEqual({ width: prepared.width, height: prepared.height });
  });
});

// --- comparing two readings --------------------------------------------------

describe('comparing two readings', () => {
  const A = ['Chapter 3: Limits', 'A limit describes the value a function approaches.', 'lim x->0 sin(x)/x = 1'].join('\n');

  it('scores an identical pair as complete agreement', () => {
    const result = compareReadings(A, A);
    expect(result.score).toBe(1);
    expect(result.agreedLines).toBe(3);
    expect(result.lines.every((l) => l.alternative === null)).toBe(true);
  });

  it('ignores differences that are only typography', () => {
    expect(similarity('the student’s work', "the student's work")).toBe(1);
    expect(normaliseForCompare('A — B')).toBe('a - b');
  });

  it('flags the one line that changed and leaves the rest alone', () => {
    const second = A.replace('sin(x)/x = 1', 'sin(x)/x = 0');
    const result = compareReadings(A, second);

    expect(result.score).toBeLessThan(1);
    // Two of three lines are identical, so the page is still mostly agreed on — but the
    // changed digit drags the score much further than its one character would suggest.
    expect(result.score).toBeGreaterThan(0.7);

    const changed = result.lines.filter((l) => l.agreement < 1);
    expect(changed).toHaveLength(1);
    expect(changed[0]!.alternative).toContain('= 0');
    expect(changed[0]!.numbersDiffer).toBe(true);
  });

  it('treats a changed number as a real disagreement, not a rounding error', () => {
    // Character similarity says these two lines are over 90% the same. As facts they are
    // opposites, and a score that called this "almost perfect agreement" would be the single
    // most dangerous number in the system.
    const first = 'The midterm is worth 40% of the final grade.';
    const second = 'The midterm is worth 60% of the final grade.';

    expect(similarity(first, second)).toBeGreaterThan(0.9);

    const result = compareReadings(first, second);
    expect(result.numericConflicts).toBe(1);
    expect(result.lines[0]!.agreement).toBeLessThan(0.4);
    expect(result.score).toBeLessThan(0.4);
  });

  it('does not flag a line whose numbers match but whose wording drifted', () => {
    const result = compareReadings('Week 3 covers limits', 'Week 3 covers Limits');
    expect(result.numericConflicts).toBe(0);
  });

  it('keeps the first reading as the text and reports the extra line separately', () => {
    // The dangerous case: a second pass that invents a line. Merging it in would write
    // something into the notes that one of the two readings never saw.
    const second = `${A}\nTheorem 3.1 (Squeeze theorem).`;
    const result = compareReadings(A, second);

    expect(result.lines.map((l) => l.text)).toEqual(A.split('\n'));
    expect(result.extraLines).toEqual(['Theorem 3.1 (Squeeze theorem).']);
    expect(result.score).toBeLessThan(1);
  });

  it('stays aligned when the second reading drops a line from the middle', () => {
    const first = ['one alpha', 'two beta', 'three gamma', 'four delta'].join('\n');
    const second = ['one alpha', 'three gamma', 'four delta'].join('\n');
    const result = compareReadings(first, second);

    const byText = new Map(result.lines.map((l) => [l.text, l.agreement]));
    expect(byText.get('one alpha')).toBe(1);
    expect(byText.get('four delta')).toBe(1);
    expect(byText.get('two beta')).toBeLessThan(1);
  });

  it('scores two unrelated readings near zero', () => {
    const result = compareReadings(A, 'Completely different words about entirely other subjects.');
    expect(result.score).toBeLessThan(0.2);
  });

  it('scores an empty second reading as no agreement at all', () => {
    expect(compareReadings(A, '').score).toBe(0);
  });
});

// --- believing the result ----------------------------------------------------

describe('deciding whether to believe a transcription', () => {
  const page = measure(asBitmap(textLikePage(1200, 1600, 30)));
  const blank = measure(asBitmap(blankPage(1200, 1600)));
  const agreeing = (text: string) => compareReadings(text, text);

  const REAL = ['Chapter 4: The Derivative', 'The derivative measures an instantaneous rate of change.'].join('\n');

  it('accepts a page both readings agree on', () => {
    const verdict = verifyTranscription(agreeing(REAL), page);
    expect(verdict.usable).toBe(true);
    expect(verdict.trusted).toBe(true);
    expect(verdict.confidence).toBe(1);
    expect(verdict.text).toBe(REAL);
  });

  it('throws away a refusal instead of storing it as page content', () => {
    const verdict = verifyTranscription(agreeing("I'm sorry, I can't read this image."), page);
    expect(verdict.usable).toBe(false);
    expect(verdict.text).toBe('');
    expect(verdict.problems).toContain('model_refused');
  });

  it('throws away a description of the page', () => {
    const verdict = verifyTranscription(
      agreeing('This image shows a page from a calculus textbook with several equations.'),
      page,
    );
    expect(verdict.usable).toBe(false);
    expect(verdict.problems).toContain('described_instead_of_read');
  });

  it('rejects prose invented for a blank page', () => {
    // The failure this whole file exists for. The model is fluent, on-topic and wrong, and
    // nothing in the text itself gives that away — only the ink count does.
    const invented = [
      'Chapter 1: Introduction to Analysis',
      'Real analysis begins with the construction of the real numbers.',
      'We proceed by way of Dedekind cuts, following the classical development.',
    ].join('\n');

    const verdict = verifyTranscription(agreeing(invented), blank);
    expect(verdict.usable).toBe(false);
    expect(verdict.problems).toContain('more_text_than_ink');
    expect(verdict.text).toBe('');
  });

  it('rejects a confident reading of an out-of-focus photograph', () => {
    const blurry = measure(asBitmap(blurredPage(1200, 1600)));
    const verdict = verifyTranscription(agreeing(REAL), blurry);
    expect(verdict.usable).toBe(false);
    expect(verdict.problems).toContain('no_detail_in_image');
  });

  it('trims a decoding loop and says it did', () => {
    const looped = ['Definition 2.1', ...Array.from({ length: 30 }, () => 'is continuous at a point'), 'End of section.'];
    const verdict = verifyTranscription(agreeing(looped.join('\n')), page);

    expect(verdict.problems).toContain('repetition_loop');
    expect(verdict.text.split('\n').filter((l) => l === 'is continuous at a point').length).toBeLessThanOrEqual(4);
    expect(verdict.text).toContain('End of section.');
  });

  it('leaves a legitimately repeated short line alone', () => {
    const { lines, removed } = removeLoops(['kg', 'kg', 'm/s', 'kg']);
    expect(removed).toBe(0);
    expect(lines).toHaveLength(4);
  });

  it('keeps a page the model marked as partly unreadable, at lower confidence', () => {
    // The good failure: a model that says "I could not read this word" is behaving correctly
    // and must not be treated the same as one that invents a word.
    const marked = 'The [?] theorem states that every [?] sequence converges.';
    const verdict = verifyTranscription(agreeing(marked), page);

    expect(verdict.usable).toBe(true);
    expect(verdict.confidence).toBeLessThan(1);
    expect(verdict.problems).toContain('marked_unreadable');
    expect(verdict.notes.join(' ')).toMatch(/\[\?\]/);
  });

  it('will not let a page the readings disagree on become a fact', () => {
    const first = ['The midterm is worth 40% of the grade.', 'The final is worth 50%.'].join('\n');
    const second = ['The midterm is worth 60% of the grade.', 'The final is worth 50%.'].join('\n');
    const verdict = verifyTranscription(compareReadings(first, second), page);

    expect(verdict.usable).toBe(true); // still worth reading
    expect(verdict.trusted).toBe(false); // never worth acting on
    expect(verdict.problems).toContain('readings_disagree');
  });

  it('penalises a photograph too small to resolve body text', () => {
    const small = measure(asBitmap(textLikePage(500, 700, 14)));
    const verdict = verifyTranscription(agreeing(REAL), small);
    expect(verdict.problems).toContain('low_resolution');
    expect(verdict.trusted).toBe(false);
  });

  it('drops the "here is the transcription" a model cannot resist adding', () => {
    expect(stripPreamble('Here is the transcription: Chapter 1')).toBe('Chapter 1');
    expect(stripPreamble('Transcription: line one')).toBe('line one');
    expect(stripPreamble('Chapter 1: Introduction')).toBe('Chapter 1: Introduction');
  });

  it('reports an empty reading as empty rather than as a failure', () => {
    const verdict = verifyTranscription(agreeing(''), page);
    expect(verdict.problems).toEqual(['empty']);
    expect(verdict.usable).toBe(false);
  });
});

// --- the whole pass ----------------------------------------------------------

/**
 * A vision provider that answers from a script.
 *
 * A real `Provider`, not a stub bolted onto the orchestrator: the routing, the persona prompt
 * and the image payload all go through the paths they use in production. The script is per
 * call, which is the only way to exercise two readings that disagree.
 */
class ScriptedVision implements Provider {
  readonly id = 'scripted-vision';
  readonly local = true;
  readonly capabilities: ReadonlySet<Capability> = new Set(['text', 'structured', 'vision']);
  readonly calls: CompletionRequest[] = [];
  #script: string[];

  constructor(script: readonly string[]) {
    this.#script = [...script];
  }

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    return ok([]);
  }

  async health(): Promise<HealthState> {
    return { status: 'up', models: ['test-vl'], checkedAt: instant(Date.now()) };
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    this.calls.push(req);
    const text = this.#script.shift() ?? this.#script.at(-1) ?? '';
    return ok({
      text,
      promptTokens: 10,
      completionTokens: 10,
      latencyMs: 1,
      model: 'test-vl',
      finishReason: 'stop',
    });
  }

  async embed(): Promise<Result<EmbedResponse, AtlasError>> {
    return ok({ vectors: [], dimensions: 0, model: 'test-vl', latencyMs: 0 });
  }
}

const visionModel = (provider: string): ModelEntry => ({
  provider,
  model: 'test-vl',
  roles: ['vision_ocr'],
  capabilities: ['text', 'structured', 'vision'],
  contextTokens: 32_768,
  local: true,
  costInPerMTok: 0,
  costOutPerMTok: 0,
  enabled: true,
});

function withVision(script: readonly string[]): { ai: Orchestrator; provider: ScriptedVision } {
  const provider = new ScriptedVision(script);
  const registry = new ProviderRegistry(0);
  registry.register(provider).addModels(visionModel(provider.id));
  return { ai: new Orchestrator({ registry }), provider };
}

describe('reading a page end to end', () => {
  const READING = ['Week 4: The Derivative', 'Definition: f′(a) = lim h->0 (f(a+h) - f(a))/h'].join('\n');

  it('reads each page twice and sends the image both times', async () => {
    const { ai, provider } = withVision([READING, READING]);
    const pdf = makeImagePdf([textLikePage(1200, 1600, 30)]);

    const result = await transcribePages(ai, { data: pdf, pageNumbers: [1], isPdf: true });
    expect(result.ok).toBe(true);

    expect(provider.calls).toHaveLength(2);
    for (const call of provider.calls) {
      const withImage = call.messages.find((m) => (m.images?.length ?? 0) > 0);
      expect(withImage).toBeDefined();
      expect(withImage!.images![0]!.length).toBeGreaterThan(100);
    }
    // Different sampling, or the second reading would prove nothing.
    expect(provider.calls[0]!.temperature).not.toBe(provider.calls[1]!.temperature);
  });

  it('trusts a page both readings agree on, and keeps the image it read', async () => {
    const { ai } = withVision([READING, READING]);
    const pdf = makeImagePdf([textLikePage(1200, 1600, 30)]);

    const result = await transcribePages(ai, { data: pdf, pageNumbers: [1], isPdf: true });
    if (!result.ok) throw new Error(result.error.message);

    const [page] = result.value;
    expect(page!.text).toBe(READING);
    expect(page!.trusted).toBe(true);
    expect(page!.confidence).toBe(1);
    expect(page!.image).not.toBeNull();
    expect(readPngSize(page!.image!.png)).not.toBeNull();
  });

  it('does not trust a page the two readings disagree on', async () => {
    // A page that reads cleanly apart from one number. This is the realistic dangerous case:
    // almost everything agrees, so a character-similarity score alone would call the page
    // excellent and hand the wrong exam weighting straight to the course.
    const lines = (weight: string) =>
      [
        'MATH 101 — Assessment',
        `Midterm examination: ${weight} of the final grade.`,
        'Final examination: 50% of the final grade.',
        'Homework is graded but does not count towards the mark.',
      ].join('\n');

    const { ai } = withVision([lines('40%'), lines('60%')]);
    const pdf = makeImagePdf([textLikePage(1200, 1600, 30)]);

    const result = await transcribePages(ai, { data: pdf, pageNumbers: [1], isPdf: true });
    if (!result.ok) throw new Error(result.error.message);

    const [page] = result.value;
    expect(page!.usable).toBe(true); // still worth reading
    expect(page!.trusted).toBe(false); // never worth building a course from
    expect(page!.problems).toContain('readings_disagree');

    expect(page!.uncertainLines).toHaveLength(1);
    expect(page!.uncertainLines[0]!.alternative).toContain('60%');
    // The first reading is what is stored; the alternative is shown, never merged.
    expect(page!.text).toContain('40%');
    expect(page!.text).not.toContain('60%');
  });

  it('does not call a model at all for a blank page', async () => {
    const { ai, provider } = withVision(['Invented text about nothing.']);
    const pdf = makeImagePdf([blankPage(1200, 1600)]);

    const result = await transcribePages(ai, { data: pdf, pageNumbers: [1], isPdf: true });
    if (!result.ok) throw new Error(result.error.message);

    expect(provider.calls).toHaveLength(0);
    expect(result.value[0]!.text).toBe('');
    expect(result.value[0]!.notes.join(' ')).toMatch(/blank/i);
  });

  it('discards text a page did not have the ink to hold', async () => {
    // A chapter-opening page: a heading and nothing else. Sharp enough that the blank
    // short-circuit does not fire, so the model is genuinely asked — and then contradicted by
    // the pixels when it answers with three paragraphs.
    const sparse = blankPage(1200, 1600);
    for (let y = 300; y < 400; y++) {
      for (let x = 200; x < 500; x++) {
        // Stroke-like rather than a solid block, so the page has edges as well as ink.
        if (x % 4 < 2) sparse.grey[y * sparse.width + x] = 20;
      }
    }

    // The setup only proves anything if this really is a page with detail on it.
    const stats = measure(sparse);
    expect(stats.edgeDensity).toBeGreaterThan(0.0012);
    expect(stats.inkRatio).toBeLessThan(0.02);

    const invented = Array.from(
      { length: 90 },
      (_, i) => `Line ${i}: a fluent and entirely plausible sentence about real analysis.`,
    ).join('\n');

    const { ai } = withVision([invented, invented]);
    const result = await transcribePages(ai, {
      data: makeImagePdf([sparse]),
      pageNumbers: [1],
      isPdf: true,
    });
    if (!result.ok) throw new Error(result.error.message);

    expect(result.value[0]!.usable).toBe(false);
    expect(result.value[0]!.text).toBe('');
    expect(result.value[0]!.problems).toContain('more_text_than_ink');
  });

  it('accepts the instructed answer for a page with nothing written on it', async () => {
    const { ai, provider } = withVision(['(no text)']);
    const result = await transcribePages(ai, {
      data: makeImagePdf([textLikePage(1200, 1600, 30)]),
      pageNumbers: [1],
      isPdf: true,
    });
    if (!result.ok) throw new Error(result.error.message);

    // One call, not two: there is nothing to cross-check.
    expect(provider.calls).toHaveLength(1);
    expect(result.value[0]!.problems).toContain('empty');
  });

  it('says plainly when no vision model is installed', async () => {
    const ai = new Orchestrator({ registry: new ProviderRegistry(0) });
    const result = await transcribePages(ai, {
      data: makeImagePdf([textLikePage(600, 800, 20)]),
      pageNumbers: [1],
      isPdf: true,
    });
    if (!result.ok) throw new Error(result.error.message);

    expect(result.value[0]!.usable).toBe(false);
    expect(result.value[0]!.notes.join(' ')).toMatch(/pnpm ai:setup/);
  });

  it('reports a page it could not turn into an image, rather than skipping it', async () => {
    const { ai } = withVision([READING, READING]);
    const result = await transcribePages(ai, { data: makePdf(['text page']), pageNumbers: [1], isPdf: true });
    if (!result.ok) throw new Error(result.error.message);

    expect(result.value).toHaveLength(1);
    expect(result.value[0]!.pageNo).toBe(1);
    expect(result.value[0]!.notes[0]).toMatch(/no embedded image/i);
  });

  it('refuses an image format it cannot decode instead of guessing at it', async () => {
    const { ai } = withVision([READING]);
    const result = await transcribePages(ai, {
      data: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0]), // a GIF header
      pageNumbers: [1],
      isPdf: false,
    });
    expect(result.ok).toBe(false);
  });
});

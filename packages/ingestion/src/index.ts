/**
 * @atlas/ingestion — source in, structured knowledge out.
 *
 * The invariant: extraction proposes `extracted_fact` rows with provenance; it never edits a
 * course. Two sources that disagree become a visible conflict, not a silent overwrite.
 */

export { parseDocument, detectImage, isProbablyText } from './parse.ts';
export type { ParsedDocument, ParsedPage, ParseOptions } from './parse.ts';

export { chunkPages, estimateTokens } from './chunker.ts';
export type { Chunk, ChunkOptions } from './chunker.ts';

export { ingestFile, documentChunks } from './pipeline.ts';
export type { IngestInput, IngestResult } from './pipeline.ts';

export { extractSyllabus, toProposals, syllabusFactsSchema } from './extract.ts';
export type { SyllabusFacts, ExtractionInput, ExtractionOutput, FactProposal } from './extract.ts';

export { detectConflicts, agreedFacts, normaliseValue } from './conflict.ts';
export type { StoredFact, Conflict } from './conflict.ts';

export { listZipEntries, readZipEntry, readZipFile, readZipMatching, isZip } from './zip.ts';
export type { ZipEntry } from './zip.ts';

export { parsePdf, isPdf, pdfjsAssetDirs } from './parsers/pdf.ts';
export { parseDocx, parsePptx, detectOffice } from './parsers/office.ts';
export { parseHtml, parseText, looksLikeHtml } from './parsers/web.ts';
export { normaliseText } from './parsers/types.ts';

export { transcribePages, prepareForOcr, OCR_INSTRUCTION } from './ocr/ocr.ts';
export type { OcrPage, TranscribeInput } from './ocr/ocr.ts';

export { rasterisePdfPages } from './ocr/raster.ts';
export type { RasterPage } from './ocr/raster.ts';

export { encodePng, readPngSize } from './ocr/png.ts';

// Drawing a page of known text is how OCR gets something to be measured against.
export { renderTextPage, degrade } from './ocr/render.ts';
export type { RenderOptions, DegradeOptions } from './ocr/render.ts';
export { toGreyscale, downscale, correctShading, measure } from './ocr/image.ts';
export type { Bitmap, ImageStats } from './ocr/image.ts';

export { compareReadings, similarity, normaliseForCompare, numbersIn, SAME_LINE } from './ocr/compare.ts';
export type { Agreement, AlignedLine } from './ocr/compare.ts';

export { verifyTranscription, removeLoops, stripPreamble, REJECT_BELOW, TRUSTED_AT } from './ocr/verify.ts';
export type { Verdict, OcrProblem } from './ocr/verify.ts';

export { wrapImageAsPdf, readJpegHeader, readPng } from './ocr/wrap.ts';
export { exifTakenAt, filenameTakenAt } from './taken-at.ts';

// Fixtures are exported from the package root so service-level tests can build the same
// real files the parsers are tested against, rather than inventing a second set.
export { makePdf, makeImagePdf, makeZip, textLikePage, blankPage, blurredPage, makeJpegHeader } from './fixtures.ts';
export type { GreyBitmap } from './fixtures.ts';
export * from './gtfs.ts';
export * from './calendar/academic.ts';

export {
  parseProgrammeIndex,
  parseProgrammeCourses,
  parseCourseDetail,
  parseGrading,
  normaliseCode,
  assessmentKind,
  decodeEntities,
  textOf,
  deuUrls,
  isCatalogueYear,
  LEVEL_PAGES,
  DEU_CATALOGUE_HOST,
} from './catalogue/deu.ts';
export {
  BOLOGNA_HOST,
  bolognaUrls,
  programmeIdFromUrl,
  programmeUrl,
  parseProgrammeList,
  parseProgramme,
  parseCourse,
  parseWeights,
  allCoursesUrl,
  courseUrl,
  courseRefFromUrl,
  parseCourseIndex,
  normaliseCourseCode,
  searchCourseIndex,
  courseCodesIn,
} from './catalogue/bologna.ts';
export type {
  BolognaProgramme,
  BolognaCourse,
  BolognaPlan,
  CatalogueEntry,
  CourseRef,
  SearchOptions,
} from './catalogue/bologna.ts';
export type {
  CatalogueProgramme,
  CatalogueCourse,
  CatalogueCourseDetail,
  CatalogueWeek,
  CatalogueAssessment,
  ProgrammeLevel,
} from './catalogue/deu.ts';


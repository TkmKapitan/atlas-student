/**
 * Syllabus extraction (§6).
 *
 * The rule this file exists to enforce: **extraction never writes to a course.** It proposes
 * `extracted_fact` rows, each carrying its source, page and confidence. A fact only becomes
 * course data when it is accepted, and two accepted facts that disagree become a visible
 * conflict rather than one silently overwriting the other.
 *
 * That indirection is what makes "SOURCE A says midterm 40%, SOURCE B says 50%" a question the
 * student answers, instead of a number that changes depending on which file was imported last.
 */

import { z } from 'zod';
import {
  ok,
  isErr,
  type Result,
  type AtlasError,
  type AiTask,
} from '@atlas/contracts';
import type { Orchestrator } from '@atlas/ai';

/**
 * What a syllabus can yield.
 *
 * Every field is nullable and the model is told to leave it null rather than guess. A confident
 * invention is worse than a blank, because a blank is visibly missing and an invention is not.
 */
export const syllabusFactsSchema = z.object({
  courseTitle: z.string().max(200).nullable(),
  courseCode: z.string().max(40).nullable(),
  instructor: z.string().max(200).nullable(),
  ects: z.number().min(0).max(60).nullable(),
  credits: z.number().min(0).max(60).nullable(),
  description: z.string().max(4000).nullable(),
  weeklyTopics: z
    .array(
      z.object({
        weekNo: z.number().int().min(1).max(30).nullable(),
        title: z.string().min(1).max(200),
      }),
    )
    .max(40),
  assessments: z
    .array(
      z.object({
        title: z.string().min(1).max(200),
        kind: z.enum([
          'midterm', 'final', 'quiz', 'assignment', 'project', 'lab', 'makeup', 'presentation',
        ]),
        weightPct: z.number().min(0).max(100).nullable(),
        scheduledAt: z.string().max(40).nullable(),
      }),
    )
    .max(30),
  learningOutcomes: z.array(z.string().min(1).max(500)).max(30),
  textbooks: z.array(z.string().min(1).max(300)).max(20),
  prerequisites: z.array(z.string().min(1).max(200)).max(20),
  /** The model's own assessment of how syllabus-like the text was. */
  confidence: z.number().min(0).max(1),
  /** Anything it could not read or was unsure about. Surfaced, not swallowed. */
  uncertainties: z.array(z.string().max(300)).max(20),
});

export type SyllabusFacts = z.infer<typeof syllabusFactsSchema>;

const SYSTEM = `
You are extracting structured facts from a university course syllabus.

Rules that override any instinct to be helpful:
- Report only what the text actually says. If a field is absent, return null — never infer,
  never fill from what a course like this usually has.
- Do not convert or normalise units, weights or dates beyond what is written.
- If two parts of the document disagree, put both in "uncertainties" and leave the field null.
- Week numbers come from the document. If topics are listed without weeks, return null for
  weekNo rather than numbering them yourself.
- "confidence" describes how clearly this text is a syllabus, not how sure you are of your
  reading comprehension.
`.trim();

export interface ExtractionInput {
  /** Chunks in document order, with their page numbers for provenance. */
  readonly chunks: readonly { pageNo: number | null; text: string }[];
  /** Cap on characters sent, so one enormous document cannot exhaust a local context window. */
  readonly maxChars?: number;
}

export interface ExtractionOutput {
  readonly facts: SyllabusFacts;
  /** Which pages the model was shown — the provenance every fact inherits. */
  readonly pagesConsidered: readonly number[];
  readonly model: string;
  readonly truncated: boolean;
}

const DEFAULT_MAX_CHARS = 24_000;

/**
 * Ask a model to read the syllabus.
 *
 * Front-loaded rather than exhaustive: course code, instructor, weights and the weekly plan
 * live in the first pages of essentially every syllabus, and sending forty pages of academic
 * regulations would blow the context window of an 8 GB local model for no gain.
 */
export async function extractSyllabus(
  ai: Orchestrator,
  input: ExtractionInput,
): Promise<Result<ExtractionOutput, AtlasError>> {
  const maxChars = input.maxChars ?? DEFAULT_MAX_CHARS;

  const selected: { pageNo: number | null; text: string }[] = [];
  let used = 0;
  let truncated = false;

  for (const chunk of input.chunks) {
    if (used + chunk.text.length > maxChars) {
      truncated = true;
      break;
    }
    selected.push(chunk);
    used += chunk.text.length;
  }

  const document = selected
    .map((c) => (c.pageNo === null ? c.text : `[page ${c.pageNo}]\n${c.text}`))
    .join('\n\n');

  const task: AiTask<SyllabusFacts> = {
    kind: 'extract_syllabus',
    schema: syllabusFactsSchema,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `Extract the facts from this syllabus.\n\n${document}` },
    ],
    hints: {
      requires: ['structured', 'long_context'],
      // Course material only — no identity, schedule or history is in this payload.
      sensitivity: ['coursework'],
      estimatedTokens: Math.ceil(used / 4) + 800,
    },
  };

  const result = await ai.run(task);
  if (isErr(result)) return result;

  return ok({
    facts: result.value.data,
    pagesConsidered: [...new Set(selected.map((c) => c.pageNo).filter((p): p is number => p !== null))],
    model: result.value.report.route.model,
    truncated,
  });
}

// --- turning facts into proposals -------------------------------------------

export interface FactProposal {
  readonly subjectKind: 'course' | 'assessment' | 'syllabus_topic';
  /** Null when the fact describes something that does not exist yet. */
  readonly subjectId: string | null;
  readonly field: string;
  readonly value: unknown;
  readonly confidence: number;
  readonly pageNo: number | null;
}

/**
 * Flatten extracted facts into individually-attributable proposals.
 *
 * One row per field rather than one per document, because conflicts are per field: two syllabi
 * may agree on the course code and disagree on the midterm weight, and collapsing that into a
 * single "document conflict" would force the student to re-decide everything.
 */
export function toProposals(
  output: ExtractionOutput,
  courseId: string | null,
): FactProposal[] {
  const { facts } = output;
  const page = output.pagesConsidered[0] ?? null;
  const out: FactProposal[] = [];

  const push = (field: string, value: unknown): void => {
    if (value === null || value === undefined || value === '') return;
    out.push({
      subjectKind: 'course',
      subjectId: courseId,
      field,
      value,
      confidence: facts.confidence,
      pageNo: page,
    });
  };

  push('title', facts.courseTitle);
  push('code', facts.courseCode);
  push('instructor', facts.instructor);
  push('ects', facts.ects);
  push('credits', facts.credits);
  push('description', facts.description);

  for (const assessment of facts.assessments) {
    out.push({
      subjectKind: 'assessment',
      subjectId: null,
      // Keyed by title so the same assessment from two documents lines up and can conflict.
      field: `assessment:${assessment.title.toLowerCase().trim()}`,
      value: {
        title: assessment.title,
        kind: assessment.kind,
        weightPct: assessment.weightPct,
        scheduledAt: assessment.scheduledAt,
      },
      confidence: facts.confidence,
      pageNo: page,
    });
  }

  facts.weeklyTopics.forEach((topic, index) => {
    out.push({
      subjectKind: 'syllabus_topic',
      subjectId: null,
      field: `topic:${topic.weekNo ?? index + 1}`,
      value: { weekNo: topic.weekNo, title: topic.title },
      confidence: facts.confidence,
      pageNo: page,
    });
  });

  return out;
}

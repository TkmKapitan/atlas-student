/**
 * What the sources say about the exams, the book's exam-like problems, the ideas a question needs,
 * and courses that follow the catalogue.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { makePdf } from '@atlas/ingestion';
import { AtlasApp } from './app.ts';
import { createInstitution, createTerm, createCourse, addTopic, addAssessment, addClassMeeting, listTopics } from './setup.ts';
import { receiveCaptures, processCaptures, listCaptures } from './captures.ts';
import { importDocument, setDocumentRole } from './documents.ts';
import { addPastQuestion, listPastQuestions } from './past-questions.ts';
import { classPace, notesModeOf, setNotesMode } from './pace.ts';
import { gatherIntel, listIntel, dismissIntel, confirmIntel, tidyAssessments, keyPoints, sourceScope } from './intel.ts';
import { courseGlossary, conceptsFor, primerFor, checkConcept, setConceptVerdict, teachConcept, sectionSpan } from './concepts.ts';
import { harvestBookExercises, bookExercises, bookShelf, answerPractice } from './book-practice.ts';
import { paperScope } from './prediction.ts';

// Thursday of week 3 (term starts Monday 16 September).
const NOW = instant('2030-10-03T15:00:00.000Z');
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2030-10-03') };

let app: AtlasApp;
let analysis: string;
let algebra: string;
const topic: Record<number, string> = {};

beforeEach(() => {
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  const inst = createInstitution(app, { name: 'DEU' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2030', kind: 'fall',
    startsOn: calendarDate('2030-09-16'), endsOn: calendarDate('2031-01-24'), week1StartsOn: calendarDate('2030-09-16'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const c = createCourse(app, term.value, { title: 'Analysis I', code: 'MAT 2051', priorityWeight: 1 });
  const d = createCourse(app, term.value, { title: 'Linear Algebra I', code: 'MAT 2061', priorityWeight: 1 });
  if (isErr(c) || isErr(d)) throw new Error('course');
  analysis = c.value;
  algebra = d.value;
  [
    'The real line: ordered fields and the completeness axiom.',
    'Sequences: limits of sequences and Cauchy sequences.',
    'Compact subsets of the line.',
    'Continuity: limits of functions; increasing functions.',
  ].forEach((title, i) => {
    const r = addTopic(app, analysis, { title, weekNo: i + 1 });
    if (isErr(r)) throw new Error(r.error.message);
    topic[i + 1] = r.value.topicId;
  });
  ['Vectors and Matrices', 'Systems of Linear Equations', 'Row-Reduced Echelon Form', 'Matrix Algebra'].forEach((title, i) => {
    addTopic(app, algebra, { title, weekNo: i + 1 });
  });
  addClassMeeting(app, analysis, { kind: 'lecture', weekday: 2, startMinute: 13 * 60, endMinute: 14 * 60 + 40, locationId: null, startsOn: null, endsOn: null, instructor: 'Dr. Öğr. Üyesi Ayşe Yılmaz Demir' } as never);
});

afterEach(() => app?.close());

const quiz = (title: string, date: string | null, weight: number | null = null) => {
  const r = addAssessment(app, analysis, { title, kind: 'quiz', weightPct: weight, scheduledAt: date ? instant(date) : null, durationMin: null, dateConfirmed: date !== null });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};

describe('what the sources say', () => {
  it('keeps "IMPORTANT:" as a key point of the topic, and a board homework as a practice question', () => {
    const found = gatherIntel(app, {
      courseId: analysis,
      text: 'Homework: T = (0,2], sup T = 2\nIMPORTANT: every bounded set of reals has a supremum.',
      topicId: topic[1]!,
      weekNo: 1,
    });
    expect(found.map((f) => f.kind).sort()).toEqual(['homework', 'must_know']);
    expect(keyPoints(app, analysis, topic[1]!).map((k) => k.text)).toEqual(['every bounded set of reals has a supremum']);
    const homework = listPastQuestions(app, analysis).find((p) => p.sourceKind === 'homework');
    expect(homework?.prompt).toBe('Prove: T = (0,2], sup T = 2');

    // Read again: nothing twice.
    gatherIntel(app, { courseId: analysis, text: 'Homework: T = (0,2], sup T = 2', topicId: topic[1]! });
    expect(listPastQuestions(app, analysis).filter((p) => p.sourceKind === 'homework')).toHaveLength(1);

    // Taken back: the homework goes, and stays gone on the next read.
    const item = listIntel(app, analysis).find((i) => i.kind === 'homework')!;
    expect(dismissIntel(app, item.id).ok).toBe(true);
    expect(listPastQuestions(app, analysis).filter((p) => p.sourceKind === 'homework')).toHaveLength(0);
    gatherIntel(app, { courseId: analysis, text: 'Homework: T = (0,2], sup T = 2', topicId: topic[1]! });
    expect(listPastQuestions(app, analysis).filter((p) => p.sourceKind === 'homework')).toHaveLength(0);
  });

  it('draws a quiz scope from an announcement, and the predicted paper keeps to it', () => {
    quiz('Quiz 1', '2030-10-10T06:40:00.000Z');
    const q2 = quiz('Quiz 2', '2030-10-31T06:40:00.000Z');
    gatherIntel(app, { courseId: analysis, text: 'Quiz 2 will cover weeks 2-3 except compactness' });
    gatherIntel(app, { courseId: analysis, text: 'Compactness will not be on Quiz 2' });
    const said = sourceScope(app, analysis, q2);
    expect([...said.include].sort()).toEqual([topic[2]!, topic[3]!].sort());
    expect([...said.exclude]).toEqual([topic[3]!]);
    const scope = paperScope(app, analysis, q2);
    expect(scope.topics.map((t) => t.weekNo)).toEqual([2]);
    expect(scope.reason).toMatch(/your uploads say/);
  });

  it('fills an empty weight, but only proposes a change to one already set', () => {
    const mid = addAssessment(app, analysis, { title: 'Midterm', kind: 'midterm', weightPct: null, scheduledAt: null, durationMin: null, dateConfirmed: false });
    const fin = addAssessment(app, analysis, { title: 'Final', kind: 'final', weightPct: 40, scheduledAt: null, durationMin: null, dateConfirmed: false });
    if (isErr(mid) || isErr(fin)) throw new Error('assessment');
    gatherIntel(app, { courseId: analysis, text: 'Midterm: 30\nFinal: 50' });
    expect(app.store.repo('assessment').findById(mid.value)?.weight_pct).toBe(30);
    expect(app.store.repo('assessment').findById(fin.value)?.weight_pct).toBe(40);
    const proposal = listIntel(app, analysis).find((i) => i.state === 'proposed')!;
    expect(proposal.effect).toMatch(/from 40% to 50%/);
    expect(confirmIntel(app, proposal.id).ok).toBe(true);
    expect(app.store.repo('assessment').findById(fin.value)?.weight_pct).toBe(50);
  });

  it('never removes a paper on its own: a cancellation waits for a yes', () => {
    const q = quiz('Quiz 3', '2030-12-12T06:40:00.000Z');
    gatherIntel(app, { courseId: analysis, text: 'Quiz 3 is cancelled.' });
    expect(app.store.repo('assessment').findById(q)).toBeDefined();
    const proposal = listIntel(app, analysis).find((i) => i.kind === 'cancelled')!;
    expect(proposal.state).toBe('proposed');
    confirmIntel(app, proposal.id);
    expect(app.store.repo('assessment').findById(q)).toBeUndefined();
  });

  it('removes a "Quiz" that only totals Quiz 1 and 2, sharing its weight, and can put it back', () => {
    const umbrella = quiz('Quiz', null, 20);
    const one = quiz('Quiz 1', '2030-10-10T06:40:00.000Z');
    const two = quiz('Quiz 2', '2030-10-31T06:40:00.000Z');
    const tidied = tidyAssessments(app);
    expect(tidied).toHaveLength(1);
    expect(app.store.repo('assessment').findById(umbrella)).toBeUndefined();
    expect(app.store.repo('assessment').findById(one)?.weight_pct).toBe(10);
    expect(tidyAssessments(app)).toHaveLength(0);
    dismissIntel(app, tidied[0]!.id);
    expect(app.store.repo('assessment').findById(umbrella)?.weight_pct).toBe(20);
    expect(app.store.repo('assessment').findById(two)?.weight_pct).toBeNull();
  });

  it('files an announcement by the lecturer who signed it, and reads only trusted text for facts', async () => {
    const text = 'AYSE YILMAZ\nAnnouncement\nQuiz 2: 31.10.2030 / 09:40-10:20\nRoom Z-12.';
    await receiveCaptures(app, [{ data: makePdf(text.split('\n')), filename: 'IMG-20301104-WA0001.pdf' }], { origin: 'desk' });
    await processCaptures(app);
    const [capture] = listCaptures(app, { limit: 10 });
    expect(capture?.courseId).toBe(analysis);
    expect(capture?.reason).toMatch(/names Ayşe Yılmaz Demir|names Dr/);
    expect(app.store.repo('assessment').findOrThrow({ course_id: analysis }).map((a) => a.title)).toContain('Quiz 2');
  });

  it('moves a known paper to the new date rather than adding a second one', async () => {
    const q = addAssessment(app, analysis, { title: 'Quiz 2', kind: 'quiz', weightPct: 10, scheduledAt: instant('2030-10-31T06:40:00.000Z'), durationMin: 30, dateConfirmed: false });
    if (isErr(q)) throw new Error(q.error.message);
    await receiveCaptures(app, [{ data: makePdf(['MAT 2051 Analysis', 'Quiz 2: 07.11.2030 09:40']), filename: 'IMG-20301104-WA0002.pdf' }], { origin: 'desk' });
    await processCaptures(app);
    const quizzes = app.store.repo('assessment').findOrThrow({ course_id: analysis }).filter((a) => a.title === 'Quiz 2');
    expect(quizzes).toHaveLength(1);
    expect(String(quizzes[0]!.scheduled_at).slice(0, 10)).toBe('2030-11-07');
  });
});

describe('notes or the catalogue', () => {
  it('follows the catalogue in a course with no notes, and the student can say so outright', async () => {
    expect(notesModeOf(app, algebra).mode).toBe('catalogue');
    const pace = classPace(app).find((p) => p.courseId === algebra)!;
    expect(pace.classWeek).toBe(3);
    expect(pace.line).toMatch(/follows the catalogue/);

    // A stray photo filed under week 1 of a no-notes course does not hold it back.
    setNotesMode(app, analysis, { mode: 'catalogue' });
    await receiveCaptures(app, [{ data: makePdf(['Completeness Axiom: every nonempty set bounded above has a supremum.']), filename: 'IMG_20301001_091500.pdf' }], { origin: 'desk' });
    await processCaptures(app);
    const a = classPace(app).find((p) => p.courseId === analysis)!;
    expect(a.notesTopic).toBeNull();
    expect(a.behindBy).toBe(0);
    expect(a.nextTopic?.why).toMatch(/You take no notes in this course/);
    expect(setNotesMode(app, analysis, { mode: 'auto' }).ok).toBe(true);
    expect(notesModeOf(app, analysis).mode).toBe('notes');
  });

  it("counts the lecturer's notes, given as a file, as notes — the weeks stay the catalogue's until a dated photo", async () => {
    const imported = await importDocument(app, { data: makePdf(['Gaussian elimination. R2 → R2 − 2R1.']), filename: 'Lecture_Notes_1.pdf', courseId: algebra, extract: false });
    if (isErr(imported)) throw new Error(imported.error.message);
    expect(notesModeOf(app, algebra).mode).toBe('catalogue'); // a file nobody said is notes
    expect(setDocumentRole(app, imported.value.ingest.documentId, { role: 'lecturer_notes' }).ok).toBe(true);
    const mode = notesModeOf(app, algebra);
    expect(mode.mode).toBe('notes');
    expect(mode.why).toMatch(/You gave notes/);
    expect(classPace(app).find((p) => p.courseId === algebra)?.classWeek).toBe(3);
  });
});

// A book laid out as books are: running heads, numbered sections, definitions, an Exercises block.
function book(): Uint8Array {
  const pages: string[] = [];
  for (let i = 1; i <= 44; i++) {
    if (i === 20) {
      pages.push([
        '3.2 Suprema and the Completeness Axiom',
        'Definition 3.2.4. A number u is a least upper bound of E when u bounds E above and no smaller number does.',
        'For example, 2 is the least upper bound of the interval (0, 2).',
      ].join('\n'));
    } else if (i === 21) {
      pages.push([
        '3.2. Suprema and the Completeness Axiom 21',
        'Exercises',
        'Exercise 3.2.1. Show that E = {1 - 1/n : n in N} has supremum 1, and prove your answer.',
        'Exercise 3.2.2. Compute how many elements the set {1, 2, 3} has and list its subsets.',
      ].join('\n'));
    } else if (i === 30) {
      pages.push(['4.1 Limits of Sequences', 'A sequence converges when its terms get close to a limit.'].join('\n'));
    } else if (i === 31) {
      pages.push(['4.1. Limits of Sequences 31', 'Exercises', 'Exercise 4.1.1. Prove that the sequence (1/n) converges to 0 using the definition of convergence.'].join('\n'));
    } else {
      pages.push(`Page ${i} of the book, with some words on it about nothing that matters here at all.`);
    }
  }
  return makePdf(pages, 'Real Analysis Notes');
}

describe("the book's exam-like problems, and the ideas before them", () => {
  beforeEach(async () => {
    const imported = await importDocument(app, { data: book(), filename: 'Real Analysis (Textbook).pdf', courseId: analysis, extract: false });
    if (isErr(imported)) throw new Error(imported.error.message);
    const past = addPastQuestion(app, {
      courseId: analysis,
      prompt: 'Let T = {x in Q : 0 < x < 2}. Show that T has a supremum, and prove your answer.',
      assessmentLabel: 'Quiz 1',
      askedYear: 2030,
    });
    if (isErr(past)) throw new Error(past.error.message);
  });

  it("files the book's sections under the weeks and ranks the problems against the lecturer's", () => {
    expect(sectionSpan(app, analysis, topic[1]!)).toMatchObject({ firstPage: 20, lastPage: 30 });
    const harvest = harvestBookExercises(app, analysis);
    expect(harvest.parsed).toBe(3);
    const ranked = bookExercises(app, analysis);
    expect(ranked[0]).toMatchObject({ label: '3.2.1', page: 21 });
    expect(ranked[0]!.topic?.weekNo).toBe(1);
    expect(ranked[0]!.why).toMatch(/Like Quiz 1 2030: both ask for a proof/);
    expect(ranked.find((x) => x.label === '4.1.1')?.topic?.weekNo).toBe(2);
    // Harvesting again re-scores; it never takes a problem twice.
    harvestBookExercises(app, analysis);
    expect(bookExercises(app, analysis)).toHaveLength(ranked.length);
    expect(bookShelf(app, analysis).uploaded[0]?.inCatalogue).toBe(false);
  });

  it('finds the ideas a question needs, with the book\'s definition, and teaches before asking', async () => {
    const glossary = courseGlossary(app, analysis);
    const supremum = glossary.find((e) => e.key === 'supremum')!;
    expect(supremum.definitions[0]).toMatchObject({ origin: 'book', label: 'Definition 3.2.4', page: 20 });

    harvestBookExercises(app, analysis);
    const first = bookExercises(app, analysis)[0]!;
    expect(conceptsFor(app, analysis, first.prompt).map((c) => c.key)).toContain('supremum');

    let primer = primerFor(app, analysis, [first.questionId]);
    expect(primer.ready).toBe(false);
    expect(primer.concepts.find((c) => c.key === 'supremum')?.state).toBe('unchecked');

    // "I don't know it" → taught first. No model here, so the lesson is the course's own material.
    const checked = await checkConcept(app, { courseId: analysis, key: 'supremum', answer: null });
    expect(checked.ok && checked.value.concept.state).toBe('unknown');
    const lesson = await teachConcept(app, analysis, 'supremum');
    expect(lesson.ok && lesson.value.lesson?.check?.answer).toMatch(/least upper bound/);
    setConceptVerdict(app, { courseId: analysis, key: 'supremum', verdict: 'taught' });
    for (const c of primerFor(app, analysis, [first.questionId]).concepts) {
      if (c.state === 'unchecked') setConceptVerdict(app, { courseId: analysis, key: c.key, verdict: 'known' });
    }
    primer = primerFor(app, analysis, [first.questionId]);
    expect(primer.ready).toBe(true);

    // A blank answer is marked 0 and counted; nothing is credited.
    const marked = await answerPractice(app, { questionId: first.questionId, answer: '', durationMs: 60_000 });
    expect(marked.ok && marked.value.score).toBe(0);
    expect(listTopics(app, analysis)).toHaveLength(4);
  });
});

describe('the lecturer stays anonymous to a model', () => {
  it('scrubs every word of their name from what the predicted paper is told', async () => {
    const { nameScrubber } = await import('./prediction.ts');
    const scrub = nameScrubber(app, analysis);
    expect(scrub('AYSE YILMAZ\nDear students, Quiz 2 is on Friday. Ayşe Yılmaz Demir')).toBe(
      'the lecturer\nDear students, Quiz 2 is on Friday. the lecturer',
    );
  });

  it('keeps the name the student gives a lecturer, in every course they teach, and never tells a model', async () => {
    const { nameScrubber } = await import('./prediction.ts');
    const { listInstructors, setNickname } = await import('./instructors.ts');
    addClassMeeting(app, algebra, { kind: 'lecture', weekday: 4, startMinute: 9 * 60, endMinute: 10 * 60, locationId: null, startsOn: null, endsOn: null, instructor: 'Ayşe Yılmaz Demir' } as never);
    const [person] = listInstructors(app, analysis);
    expect(person?.nickname).toBeNull();

    const named = setNickname(app, person!.id, { nickname: '  Volkan   Hoca ' });
    expect(named.ok && named.value.nickname).toBe('Volkan Hoca');
    // The same lecturer in the other course carries the same name.
    expect(listInstructors(app, algebra).map((i) => i.nickname)).toEqual(['Volkan Hoca']);
    expect(nameScrubber(app, algebra)('Volkan Hoca said vectors come first; volkan hocanın sorusu')).toBe(
      'the lecturer said vectors come first; the lecturer sorusu',
    );

    // A word of a course's own title stays in: "Analysis" is not a person.
    setNickname(app, person!.id, { nickname: 'Analysis Hocası' });
    expect(nameScrubber(app, analysis)('Analysis: Ayşe set the quiz')).toBe('Analysis: the lecturer set the quiz');

    expect(setNickname(app, person!.id, { nickname: '<b>x</b>' }).ok).toBe(false);
    expect(setNickname(app, person!.id, { nickname: '' }).ok && listInstructors(app, analysis)[0]?.nickname).toBeNull();
  });
});

describe('the daily plan keeps to where each class is', () => {
  it('proposes no new topic beyond the class week and the next lecture', async () => {
    const { buildMission } = await import('./mission.ts');
    // A course whose topics all lie in weeks 9–12: in week 3 there is nothing new to start in it.
    const term = String(app.store.repo('course').findById(analysis)!.term_id);
    const later = createCourse(app, term as never, { title: 'Physics', code: 'PHY 1001', priorityWeight: 5 });
    if (isErr(later)) throw new Error(later.error.message);
    for (let w = 9; w <= 12; w++) addTopic(app, later.value, { title: `Later topic number ${w}`, weekNo: w });
    const mission = buildMission(app, true);
    if (isErr(mission)) throw new Error(mission.error.message);
    const titles = mission.value.tasks.map((t) => t.title);
    expect(titles.some((t) => /Later topic number/.test(t))).toBe(false);
  });
});

describe('the same file twice', () => {
  it('is turned away the second time, saying where the first one is', async () => {
    const data = makePdf(['Gaussian elimination. R2 → R2 − 2R1.']);
    const first = await importDocument(app, { data, filename: 'Lecture_Notes_1.pdf', courseId: algebra, extract: false });
    if (isErr(first)) throw new Error(first.error.message);
    const again = await importDocument(app, { data, filename: 'notes copy.pdf', courseId: algebra, extract: false });
    expect(isErr(again)).toBe(true);
    if (isErr(again)) expect(again.error.message).toMatch(/already in your library as "Lecture_Notes_1\.pdf"/);
  });
});

describe("a paper's own numbering", () => {
  it('comes off a past question, and its marks move to the end', async () => {
    const { withoutPaperNumber } = await import('./past-questions.ts');
    expect(withoutPaperNumber('Question 2. (20 points) For each linear system, find its rank.')).toBe('For each linear system, find its rank. (20 points)');
    expect(withoutPaperNumber('Soru 3) Sistemi çözünüz: x + y = 2, x − y = 0.')).toBe('Sistemi çözünüz: x + y = 2, x − y = 0.');
    expect(withoutPaperNumber('Find the inverse of the matrix A.')).toBe('Find the inverse of the matrix A.');
  });
});

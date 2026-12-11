import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { studentContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { createCard } from './cards.ts';
import { answerBite, bitePack } from './bites.ts';
import { studyInsights } from './insights.ts';
import { pathsView } from './paths.ts';
import { reflexView, skillDomains } from './reflex.ts';
import { feynmanTopics } from './feynman.ts';
import { scopeOf, nodeCourseSql } from './scope.ts';

const NOW = '2026-11-23T09:00:00.000Z';
let app: AtlasApp;
const course: Record<'ceng' | 'law', string> = { ceng: '', law: '' };
const node: Record<'ceng' | 'law', string> = { ceng: '', law: '' };

afterEach(() => app?.close());

beforeEach(() => {
  const clock: Clock = { now: () => instant(NOW), timeZone: () => 'UTC', today: () => calendarDate(NOW.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  for (const [key, title, code, topic] of [
    ['ceng', 'Introduction to Computer Engineering', 'CENG 101', 'Number systems'],
    ['law', 'Anayasa Hukuku', 'LAW 101', 'Temel haklar'],
  ] as const) {
    const made = createCourse(app, term.value, { title, code, priorityWeight: 1 });
    if (isErr(made)) throw new Error(made.error.message);
    course[key] = String(made.value);
    const t = addTopic(app, made.value, { title: topic, weekNo: 1, description: undefined });
    if (isErr(t)) throw new Error(t.error.message);
    node[key] = String(t.value.nodeId);
    const card = createCard(app, { front: `${topic}?`, back: 'An answer.', courseId: course[key], nodeId: node[key] });
    if (isErr(card)) throw new Error(card.error.message);
    app.store.repo('bite_item').insert(studentContext(app.now), {
      kind: 'tf', source_card_id: String((card.value as { id: string }).id), node_id: node[key], course_id: course[key], statement: `${topic} is a topic of ${code}.`, truth: 1, why: null,
    } as never);
  }
});

describe('one course or all of them', () => {
  it('reads the course from a request, and nothing that is not an id', () => {
    expect(scopeOf({ course: course.ceng })).toBe(course.ceng);
    expect(scopeOf({ course: "x' OR 1=1 --" })).toBeNull();
    expect(scopeOf({})).toBeNull();
    expect(scopeOf(null)).toBeNull();
    expect(() => nodeCourseSql('x; DROP TABLE card')).toThrow();
  });

  it('narrows bites, paths and teach-back topics to one course', () => {
    expect(bitePack(app).statements.map((s) => s.course).sort()).toEqual(['CENG 101', 'LAW 101']);
    expect(bitePack(app, 40, course.law).statements.map((s) => s.course)).toEqual(['LAW 101']);
    expect(bitePack(app, 40, course.law).cards.every((c) => c.courseLabel === 'LAW 101')).toBe(true);

    const paths = pathsView(app, course.ceng);
    expect(paths.courses.map((c) => c.courseId)).toEqual([course.ceng]);
    expect(feynmanTopics(app, course.law).every((t) => t.course !== 'CENG 101')).toBe(true);
  });

  it('counts one course’s work only, when asked', () => {
    answerBite(app, { kind: 'statement', nodeId: node.ceng, label: 'binary', course: 'CENG 101', correct: true, clientRef: 'ceng-ref-0001' });
    answerBite(app, { kind: 'statement', nodeId: node.law, label: 'rights', course: 'LAW 101', correct: true, clientRef: 'law-ref-00001' });
    answerBite(app, { kind: 'match', label: 'no topic', course: 'LAW 101', correct: true, clientRef: 'law-ref-00002' });
    const play = (id: string | null) => studyInsights(app, 7, id).habits.find((h) => h.key === 'play')!.total;
    expect(play(null)).toBe(3);
    expect(play(course.ceng)).toBe(1);
    expect(play(course.law)).toBe(2);
  });

  it('gives every kind of course the drills that fit it, and law none', () => {
    expect([...skillDomains('Introduction to Computer Engineering', 'CENG 101')]).toContain('computing');
    expect([...skillDomains('Devre Analizi', 'EE 201')].sort()).toEqual(['circuits', 'science and engineering']);
    expect([...skillDomains('Genel Kimya', 'KIM 101')].sort()).toEqual(['chemistry', 'science and engineering']);
    expect([...skillDomains('İstatistiğe Giriş', null)]).toEqual(['statistics']);
    expect([...skillDomains('Calculus I', 'MATH 101')]).toEqual(['calculus']);
    expect([...skillDomains('Comparative Politics', 'POLS 210')]).toEqual([]);
    expect([...skillDomains('Anayasa Hukuku', 'LAW 101')]).toEqual([]);

    const ceng = reflexView(app, course.ceng).skills;
    expect(ceng.map((s) => s.skill)).toContain('number-base');
    expect(ceng.every((s) => s.courseId === course.ceng)).toBe(true);
    expect(reflexView(app, course.law).skills).toEqual([]);
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic, addClassMeeting } from './setup.ts';
import { addEndpoint } from './ai-endpoints.ts';
import { phoneAiChoice, setPhoneAi, phoneAiConfig, recordPhoneUsage, awayPack } from './phone-ai.ts';
import { recordAwayCheck, gateOf } from './study.ts';
import { listInstructors, setNickname } from './instructors.ts';

const NOW = '2026-11-23T09:00:00.000Z';
const KEY = 'sk-test-phone-only';

let app: AtlasApp;
let nodeId: string;
let courseId: string;

beforeEach(() => {
  // Model lists asked of the endpoints: answered here, nothing leaves the test.
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data: [{ id: 'model-a' }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const clock: Clock = { now: () => instant(NOW), timeZone: () => 'UTC', today: () => calendarDate(NOW.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1011', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = String(course.value);
  const topic = addTopic(app, course.value, { title: 'Polynomials', weekNo: 1, description: undefined });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = String(topic.value.nodeId);
});

afterEach(() => {
  app?.close();
  vi.unstubAllGlobals();
});

describe('the phone on its own', () => {
  it('carries only the cloud keys the student ticks, and gives them back when unticked', async () => {
    const cloud = await addEndpoint(app, { kind: 'openai_compatible', label: 'Cloud', baseUrl: 'https://api.example.test/v1', apiKey: KEY, models: ['model-a'] });
    if (isErr(cloud)) throw new Error(cloud.error.message);
    await addEndpoint(app, { kind: 'openai_compatible', label: 'On this computer', baseUrl: 'http://127.0.0.1:1234/v1' });

    // A model on this computer cannot be reached from a bus: never offered.
    expect(phoneAiChoice(app).endpoints.map((e) => e.id)).toEqual([cloud.value.id]);
    // Off by default.
    expect(phoneAiConfig(app).endpoints).toHaveLength(0);

    const set = setPhoneAi(app, { endpoints: [cloud.value.id, 'endpoint:not-there'] });
    expect(set.ok && set.value.endpoints.map((e) => e.onPhone)).toEqual([true]);
    const config = phoneAiConfig(app);
    expect(config.endpoints.map((e) => [e.id, e.apiKey])).toEqual([[cloud.value.id, KEY]]);
    // No spending limit: free models only.
    expect(config.allowPaid).toBe(false);

    setPhoneAi(app, { endpoints: [] });
    expect(phoneAiConfig(app).endpoints).toHaveLength(0);
    expect(setPhoneAi(app, { endpoints: 'all' }).ok).toBe(false);
  });

  it('counts each call made on the phone once, however often it is sent', () => {
    const call = {
      id: '4d0c2a40-6f1e-4c4e-9b1a-0a3b2c1d0e9f',
      providerId: 'openrouter',
      model: 'some/model:free',
      taskKind: 'explain_concept',
      promptTokens: 120,
      completionTokens: 80,
      latencyMs: 900,
      costUsd: 0,
      success: true,
      at: '2026-11-22T18:00:00.000Z',
    };
    const first = recordPhoneUsage(app, { calls: [call] });
    expect(first.ok && first.value.recorded).toBe(1);
    const again = recordPhoneUsage(app, { calls: [call] });
    expect(again.ok && again.value.recorded).toBe(0);
    const row = app.store.db.get<{ provider: string; n: number }>('SELECT provider, COUNT(*) AS n FROM ai_call GROUP BY provider');
    expect(row).toEqual({ provider: 'phone:openrouter', n: 1 });

    expect(recordPhoneUsage(app, { calls: [{ ...call, taskKind: 'anything' }] }).ok).toBe(false);
    expect(recordPhoneUsage(app, { calls: [{ ...call, costUsd: -1 }] }).ok).toBe(false);
  });

  it('counts a check taken away like one taken here, unless the desk settled the topic after it', () => {
    const passed = recordAwayCheck(app, { nodeId, scorePct: 80, questions: 3, at: NOW });
    expect(passed.ok && passed.value.state).toBe('learned');
    expect(gateOf(app, nodeId)?.state).toBe('learned');

    // An older check from the phone does not undo what was settled since.
    const older = recordAwayCheck(app, { nodeId, scorePct: 20, questions: 3, at: '2026-11-20T10:00:00.000Z' });
    expect(older.ok && older.value.state).toBe('kept');
    expect(gateOf(app, nodeId)?.state).toBe('learned');

    expect(isErr(recordAwayCheck(app, { nodeId: 'no-such-topic', scorePct: 80, questions: 3, at: NOW }))).toBe(true);
    expect(isErr(recordAwayCheck(app, { nodeId, scorePct: 180, questions: 3, at: NOW }))).toBe(true);
  });

  it('packs the reached topics, with the lecturer name words for the phone to take out', () => {
    addClassMeeting(app, courseId as never, { kind: 'lecture', weekday: 2, startMinute: 9 * 60, endMinute: 10 * 60, locationId: null, startsOn: null, endsOn: null, instructor: 'Ayşe Yılmaz Demir' } as never);
    const [person] = listInstructors(app, courseId);
    setNickname(app, person!.id, { nickname: 'Volkan Hoca' });

    const pack = awayPack(app);
    expect(pack.topics.map((x) => x.title)).toContain('Polynomials');
    expect(pack.scrub[courseId]).toEqual(expect.arrayContaining(['ayse', 'yilmaz', 'demir', 'volkan']));
    // The honorific stays a word: "Hoca" alone is no one's name.
    expect(pack.scrub[courseId]).not.toContain('hoca');
  });
});

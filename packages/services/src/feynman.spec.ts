import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { feynmanTopics, teachBack } from './feynman.ts';

const NOW = '2026-11-23T09:00:00.000Z';

/** A listener that answers as the Feynman prompt asks, and keeps what it was asked. */
class Listener {
  readonly id = 'listener';
  readonly local = true;
  readonly capabilities = new Set(['text', 'structured', 'long_context']);
  calls: { messages: { content: string }[] }[] = [];
  async listModels() {
    return { ok: true as const, value: [] };
  }
  async health() {
    return { status: 'up' as const, models: ['listener'], checkedAt: NOW };
  }
  async complete(req: { messages: { content: string }[] }) {
    this.calls.push(req);
    const text = JSON.stringify({
      child_questions: ['What is a zero?'],
      gaps: [{ what: 'Degree was used but never explained.', kind: 'jargon', reread: 'the definition of degree' }],
      simplify: ['Find an everyday comparison for a factor.'],
      verdict: 'almost',
      encouragement: 'The order of your steps already works.',
    });
    return { ok: true as const, value: { text, promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'listener', finishReason: 'stop' as const } };
  }
  async embed() {
    return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'listener', latencyMs: 0 } };
  }
}

let app: AtlasApp;
let model: Listener;
let nodeId: string;

beforeEach(() => {
  model = new Listener();
  const registry = new ProviderRegistry(0);
  registry.register(model as never).addModels({
    provider: 'listener', model: 'listener', roles: ['reasoning', 'light'], capabilities: ['text', 'structured', 'long_context'],
    contextTokens: 32_768, local: true, costInPerMTok: 0, costOutPerMTok: 0, enabled: true,
  } as never);
  const clock: Clock = { now: () => instant(NOW), timeZone: () => 'UTC', today: () => calendarDate(NOW.slice(0, 10)) };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, { name: 'Fall', kind: 'fall', startsOn: calendarDate('2026-09-21'), endsOn: calendarDate('2027-01-15'), week1StartsOn: calendarDate('2026-09-21') });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1011', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  const topic = addTopic(app, course.value, { title: 'Polynomials', weekNo: 1, description: undefined });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = String(topic.value.nodeId);
});

afterEach(() => app?.close());

const EXPLANATION = 'A polynomial is a sum of powers of x with numbers in front. Its degree is the biggest power, and it has at most that many zeros.';

describe('teaching a topic back (Feynman)', () => {
  it('offers the topics the class has reached', () => {
    expect(feynmanTopics(app).map((t) => t.title)).toContain('Polynomials');
  });

  it('asks for a real explanation, and for a topic that exists', async () => {
    expect(isErr(await teachBack(app, { nodeId, explanation: 'zeros', lang: 'en' }))).toBe(true);
    expect(isErr(await teachBack(app, { nodeId: 'no-such-topic', explanation: EXPLANATION, lang: 'en' }))).toBe(true);
    expect(isErr(await teachBack(app, { nodeId, explanation: 'x'.repeat(7000), lang: 'en' }))).toBe(true);
    expect(model.calls).toHaveLength(0);
  });

  it('listens as a child and as a tutor, in the student\'s language, and never writes the explanation for them', async () => {
    const made = app.store.repo('note').insert({ actor: 'student', now: app.now } as never, {
      title: 'Polynomials', body: 'A polynomial of degree n has at most n distinct zeros.', node_id: nodeId, slug: 'polys',
    } as never);
    if (isErr(made)) throw new Error(made.error.message);

    const heard = await teachBack(app, { nodeId, explanation: EXPLANATION, lang: 'tr' });
    if (isErr(heard)) throw new Error(heard.error.message);
    expect(heard.value).toMatchObject({ topic: 'Polynomials', sourced: true, verdict: 'almost' });
    expect(heard.value.childQuestions).toEqual(['What is a zero?']);
    expect(heard.value.gaps[0]).toMatchObject({ kind: 'jargon', reread: 'the definition of degree' });

    const asked = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(asked).toContain('twelve-year-old');
    expect(asked).toContain('Do NOT write the');
    expect(asked).toContain('Write every field in Turkish');
    expect(asked).toContain('at most n distinct zeros');
    expect(asked).toContain(EXPLANATION);
  });
});

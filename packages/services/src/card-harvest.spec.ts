import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { harvestTopic, harvestView, harvestPending } from './card-harvest.ts';

let NOW = '2026-11-23T09:00:00.000Z';

class Scripted {
  readonly id = 'scripted';
  readonly local = true;
  readonly capabilities = new Set(['text', 'structured', 'long_context']);
  calls: { messages: { content: string }[] }[] = [];
  readonly payload: unknown;
  constructor(payload: unknown) {
    this.payload = payload;
  }
  /** The calls that drafted cards (each draft is followed by a check). */
  drafts() {
    return this.calls.filter((c) => c.messages.some((m) => m.content.startsWith('Write Anki flashcards')));
  }
  async listModels() {
    return { ok: true as const, value: [] };
  }
  async health() {
    return { status: 'up' as const, models: ['scripted'], checkedAt: NOW };
  }
  async complete(req: { messages: { content: string }[] }) {
    this.calls.push(req);
    return { ok: true as const, value: { text: JSON.stringify(this.payload), promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'scripted', finishReason: 'stop' as const } };
  }
  async embed() {
    return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
  }
}

let app: AtlasApp;
let model: Scripted;
let nodeId: string;

const PAYLOAD = {
  cards: [
    { front: 'How many distinct zeros can a polynomial of degree $n$ have?', back: 'At most $n$.', kind: 'fact', source: 1 },
    { front: 'State the factor theorem.', back: '$f(a) = 0$ if and only if $(x - a)$ divides $f(x)$.', kind: 'theorem', source: 1 },
    { front: 'Find the roots of $x^2 - 4 = 0$.', back: '$x = \\pm 2$', kind: 'fact', source: 1 },
  ],
};

const note = (body: string): void => {
  const made = app.store.repo('note').insert({ actor: 'student', now: app.now } as never, { title: 'Polynomials', body, node_id: nodeId, slug: `polys-${body.length}` } as never);
  if (isErr(made)) throw new Error(made.error.message);
};

beforeEach(() => {
  model = new Scripted(PAYLOAD);
  const registry = new ProviderRegistry(0);
  registry.register(model as never).addModels({
    provider: 'scripted', model: 'scripted', roles: ['reasoning', 'light'], capabilities: ['text', 'structured', 'long_context'],
    contextTokens: 32_768, local: true, costInPerMTok: 0, costOutPerMTok: 0, enabled: true,
  } as never);
  NOW = '2026-11-23T09:00:00.000Z';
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

describe('cards made from the week', () => {
  it('writes cards from the topic’s material, never a problem to solve, and does not read the same sources twice', async () => {
    note('Facts: a polynomial of degree n has at most n distinct zeros. f(a) = 0 iff (x - a) is a factor of f(x).');
    expect(harvestView(app).pending).toBe(1);

    const first = await harvestTopic(app, nodeId);
    expect(first.ok && first.value.made).toBe(2);
    const cards = app.store.db.all<{ front: string; auto_from: string | null; node_id: string }>(`SELECT front, auto_from, node_id FROM card WHERE deleted_at IS NULL`);
    expect(cards.map((c) => c.front)).not.toContain('Find the roots of $x^2 - 4 = 0$.');
    expect(cards.every((c) => c.auto_from === 'harvest:week-1' && c.node_id === nodeId)).toBe(true);
    // The material went to the model, with what to leave out.
    expect(model.drafts()[0]?.messages.map((m) => m.content).join('\n')).toContain('Never make a card out of an exercise');
    // Every draft is read again before it goes in.
    expect(model.calls.some((c) => c.messages.some((m) => m.content.includes('Check each card as an expert in the subject would')))).toBe(true);

    const again = await harvestTopic(app, nodeId);
    expect(again.ok && again.value.outcome).toBe('already read');
    expect(harvestView(app)).toMatchObject({ pending: 0, inDeck: 2 });

    // Something new on the topic, later: it is read again, and what is already a card is not repeated.
    NOW = '2026-11-23T10:00:00.000Z';
    note('Remark: every polynomial of odd degree has at least one real zero.');
    expect(harvestView(app).pending).toBe(1);
    await harvestPending(app);
    expect(model.drafts()).toHaveLength(2);
    expect(model.drafts()[1]?.messages.map((m) => m.content).join('\n')).toContain('do not repeat them');
    expect(harvestView(app).pending).toBe(0);
  });

  it('reads nothing when a topic has no material yet', async () => {
    const result = await harvestTopic(app, nodeId);
    expect(result.ok && result.value.outcome).toBe('nothing to read yet');
    expect(model.calls).toHaveLength(0);
  });
});

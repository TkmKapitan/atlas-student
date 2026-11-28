import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { topicSummary, makeTopicSummary } from './summaries.ts';

let NOW = '2026-11-23T09:00:00.000Z';

class Writer {
  readonly id = 'writer';
  readonly local = true;
  readonly capabilities = new Set(['text', 'structured', 'long_context']);
  calls: { messages: { content: string }[] }[] = [];
  async listModels() {
    return { ok: true as const, value: [] };
  }
  async health() {
    return { status: 'up' as const, models: ['writer'], checkedAt: NOW };
  }
  async complete(req: { messages: { content: string }[] }) {
    this.calls.push(req);
    const text = '```markdown\n## Definitions\n- A polynomial of degree $n$ has at most $n$ distinct zeros.\n## Results\n- Factor theorem: $f(a)=0$ iff $(x-a) \\mid f(x)$.\n```';
    return { ok: true as const, value: { text, promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'writer', finishReason: 'stop' as const } };
  }
  async embed() {
    return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'writer', latencyMs: 0 } };
  }
}

let app: AtlasApp;
let model: Writer;
let nodeId: string;

const note = (body: string): void => {
  const made = app.store.repo('note').insert({ actor: 'student', now: app.now } as never, { title: 'Polynomials', body, node_id: nodeId, slug: `polys-${body.length}` } as never);
  if (isErr(made)) throw new Error(made.error.message);
};

beforeEach(() => {
  model = new Writer();
  const registry = new ProviderRegistry(0);
  registry.register(model as never).addModels({
    provider: 'writer', model: 'writer', roles: ['reasoning', 'light'], capabilities: ['text', 'structured', 'long_context'],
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

describe('a topic summary', () => {
  it('is written from the topic’s own material, kept per language, and marked stale when the material grows', async () => {
    expect(topicSummary(app, nodeId, 'en')).toMatchObject({ text: null, hasMaterial: false });
    expect(isErr(await makeTopicSummary(app, nodeId, 'en'))).toBe(true);

    note('A polynomial of degree n has at most n distinct zeros. f(a) = 0 iff (x - a) is a factor of f(x).');
    const made = await makeTopicSummary(app, nodeId, 'tr');
    if (isErr(made)) throw new Error(made.error.message);
    expect(made.value.text).toMatch(/^## Definitions/);
    expect(made.value.text).not.toContain('```');
    const asked = model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(asked).toContain('Use ONLY the sources below');
    expect(asked).toContain('Write in Turkish');
    expect(asked).toContain('at most n distinct zeros');

    expect(topicSummary(app, nodeId, 'tr')).toMatchObject({ stale: false, hasMaterial: true });
    expect(topicSummary(app, nodeId, 'en').text).toBeNull();

    NOW = '2026-11-23T10:00:00.000Z';
    note('Every polynomial of odd degree has a real zero.');
    expect(topicSummary(app, nodeId, 'tr').stale).toBe(true);
  });
});

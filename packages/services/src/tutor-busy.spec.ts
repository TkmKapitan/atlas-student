/**
 * Ask never goes dead because the strongest models are busy: when only a model below the quality
 * bar is free it answers, and the answer says so; and a refusal says why in words, not router codes.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, atlasError, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic } from './setup.ts';
import { startStudy, askTutor, whyNoModel, aiFailureText } from './study.ts';

const NOW = instant('2030-10-03T15:00:00.000Z');
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2030-10-03') };

/** Answers with one fixed reply (or fails the same way each time), and remembers what it was asked. */
class Scripted {
  readonly id: string;
  readonly local = true;
  readonly capabilities = new Set(['text', 'structured', 'long_context']);
  readonly asked: string[] = [];
  readonly failWith: 'provider_timeout' | 'provider_error' | null;
  constructor(id = 'scripted', failWith: 'provider_timeout' | 'provider_error' | null = null) {
    this.id = id;
    this.failWith = failWith;
  }
  async listModels() {
    return { ok: true as const, value: [] };
  }
  async health() {
    return { status: 'up' as const, models: ['scripted'], checkedAt: NOW };
  }
  async complete(req: { messages: { content: string }[] }) {
    this.asked.push(req.messages.map((m) => m.content).join('\n'));
    if (this.failWith) return { ok: false as const, error: atlasError(this.failWith, `${this.id} failed`, { retryable: true }) };
    return {
      ok: true as const,
      value: { text: 'The integral adds up the pieces.', promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'scripted', finishReason: 'stop' as const },
    };
  }
  async embed() {
    return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
  }
}

let app: AtlasApp;
afterEach(() => app?.close());

function add(registry: ProviderRegistry, model: Scripted, quality: number | undefined): void {
  registry.register(model as never).addModels({
    provider: model.id, model: model.id, roles: ['reasoning', 'light'], capabilities: ['text', 'structured', 'long_context'],
    contextTokens: 32_768, local: true, costInPerMTok: 0, costOutPerMTok: 0, enabled: true,
    ...(quality === undefined ? {} : { quality: { reasoning: quality, light: quality } }),
  } as never);
}

async function sessionWith(quality: number | undefined) {
  const registry = new ProviderRegistry(0);
  add(registry, new Scripted(), quality);
  return sessionOn(registry);
}

async function sessionOn(registry: ProviderRegistry) {
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;
  ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2030', kind: 'fall',
    startsOn: calendarDate('2030-09-16'), endsOn: calendarDate('2031-01-24'), week1StartsOn: calendarDate('2030-09-16'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  const topic = addTopic(app, course.value, { title: 'Integrals', weekNo: 3 });
  if (isErr(topic)) throw new Error(topic.error.message);
  const started = await startStudy(app, { nodeId: topic.value.nodeId });
  if (isErr(started)) throw new Error(started.error.message);
  return started.value.id;
}

describe('asking when the strongest models are busy', () => {
  it('lets the best free model answer, and says it was a weaker one', async () => {
    const sessionId = await sessionWith(0.5);
    const asked = await askTutor(app, { sessionId, question: 'Why is an integral a limit?' });
    if (isErr(asked)) throw new Error(asked.error.message);
    expect(asked.value.answer).toMatch(/adds up/);
    expect(asked.value.weaker).toBe(true);
  });

  it('does not say so when a model that measured well answered', async () => {
    const sessionId = await sessionWith(0.9);
    const asked = await askTutor(app, { sessionId, question: 'Why is an integral a limit?' });
    if (isErr(asked)) throw new Error(asked.error.message);
    expect(asked.value.weaker).toBeUndefined();
  });

  it('asks only the weaker models the second time: the strong one that timed out is not asked again', async () => {
    const registry = new ProviderRegistry(0);
    const strong = new Scripted('strong', 'provider_timeout');
    const weak = new Scripted('weak');
    add(registry, strong, 0.9);
    add(registry, weak, 0.5);
    const sessionId = await sessionOn(registry);
    const asked = await askTutor(app, { sessionId, question: 'Why is an integral a limit?' });
    if (isErr(asked)) throw new Error(asked.error.message);
    expect(asked.value.model).toBe('weak');
    expect(asked.value.weaker).toBe(true);
    const strongCalls = strong.asked.length;
    expect(strongCalls).toBeGreaterThan(0);
    // Asked once round (with its repair, if any), never a second time by the fallback.
    const again = await askTutor(app, { sessionId, question: 'And a sum?' });
    if (isErr(again)) throw new Error(again.error.message);
    expect(strong.asked.length).toBe(strongCalls * 2);
  });

  it('falls back when the strong model’s server answers 5xx, and says the weak one’s own failure when it fails too', async () => {
    const registry = new ProviderRegistry(0);
    add(registry, new Scripted('strong', 'provider_error'), 0.9);
    add(registry, new Scripted('weak', 'provider_timeout'), 0.5);
    const sessionId = await sessionOn(registry);
    const asked = await askTutor(app, { sessionId, question: 'Why is an integral a limit?' });
    // The weak one's failure (it took too long), said in words the student can act on.
    expect(isErr(asked) && asked.error.kind).toBe('provider_timeout');
    expect(isErr(asked) && asked.error.message).toMatch(/took too long/);
  });

  it('says why no model could answer, in words', () => {
    const resting = atlasError('no_route_available', 'no provider can serve', {
      details: { rejected: [{ model: 'openrouter/x', reason: 'provider is resting after a rate limit' }] },
    });
    expect(whyNoModel(resting)).toMatch(/free allowance/);
    const none = atlasError('no_route_available', 'no provider can serve', { details: { rejected: [] } });
    expect(whyNoModel(none)).toMatch(/no AI model is set up/);
    const policy = atlasError('no_route_available', 'x', {
      details: { rejected: [{ model: 'cloud/y', reason: 'payload contains personal_identity, which this provider may not receive' }] },
    });
    expect(whyNoModel(policy)).toMatch(/may not leave this computer/);
  });
});

describe('what a student reads when an AI could not answer', () => {
  it('is said in ATLAS’s own words, never a host’s status line or JSON', () => {
    const same = (s: string) => s;
    const memory = atlasError('provider_error', 'Ollama POST /api/chat failed: 500 {"error":"model requires more system memory (6.1 GiB) than is available (3.9 GiB)"}');
    expect(aiFailureText(memory, same)).toMatch(/needs more memory/);
    const missing = atlasError('provider_error', 'Ollama POST /api/chat failed: 404 {"error":"model \'fakebig:8b\' not found"}');
    expect(aiFailureText(missing, same)).toMatch(/not installed/);
    expect(aiFailureText(atlasError('provider_timeout', 'Ollama timed out after 120000ms'), same)).toMatch(/took too long/);
    expect(aiFailureText(atlasError('provider_error', 'the tutor gave an empty answer — ask again'), same)).toBe('the tutor gave an empty answer — ask again');
  });
});

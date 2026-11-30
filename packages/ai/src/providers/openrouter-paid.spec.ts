import { describe, it, expect } from 'vitest';
import { OpenRouterProvider } from './openrouter.ts';

/**
 * Paid models, only when the student set a spending limit above zero (services/ai-spend.ts).
 * Listed at their real prices so the budget governor can refuse a call before it is sent; a
 * charge is then expected rather than a reason to switch the provider off.
 */

const freeModel = {
  id: 'meta-llama/llama-3.3-70b-instruct:free',
  context_length: 65_536,
  architecture: { modality: 'text->text', input_modalities: ['text'] },
  pricing: { prompt: '0', completion: '0', request: '0', image: '0' },
};
const paidModel = {
  id: 'example/paid-model',
  context_length: 100_000,
  architecture: { modality: 'text->text', input_modalities: ['text'] },
  pricing: { prompt: '0.000003', completion: '0.000015', request: '0', image: '0' },
};

function stubFetch(handlers: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = Object.keys(handlers).find((p) => url.endsWith(p));
    const body = path === undefined ? { error: 'not found' } : handlers[path];
    return new Response(JSON.stringify(body), { status: path === undefined ? 404 : 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const answer = (cost: number) => ({
  choices: [{ message: { content: 'hello' } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, cost },
  model: paidModel.id,
});

describe('OpenRouter with paid models allowed', () => {
  it('lists only free models by default, and paid ones at their price once allowed', async () => {
    const handlers = { '/models': { data: [freeModel, paidModel] } };
    const freeOnly = await new OpenRouterProvider({ apiKey: 'sk-or-test', fetchImpl: stubFetch(handlers) }).listModels();
    expect(freeOnly.ok && freeOnly.value.map((m) => m.model)).toEqual([freeModel.id]);

    const paid = await new OpenRouterProvider({ apiKey: 'sk-or-test', allowPaid: true, fetchImpl: stubFetch(handlers) }).listModels();
    if (!paid.ok) throw new Error('listing failed');
    const entry = paid.value.find((m) => m.model === paidModel.id);
    expect(entry?.costInPerMTok).toBeCloseTo(3);
    expect(entry?.costOutPerMTok).toBeCloseTo(15);
    expect(paid.value.find((m) => m.model === freeModel.id)?.costInPerMTok).toBe(0);
  });

  it('takes a charged call as expected, not as a reason to switch itself off', async () => {
    const provider = new OpenRouterProvider({
      apiKey: 'sk-or-test',
      allowPaid: true,
      fetchImpl: stubFetch({ '/models': { data: [paidModel] }, '/chat/completions': answer(0.0001) }),
    });
    const result = await provider.complete({ model: paidModel.id, messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(true);
    expect(provider.stoppedReason).toBeNull();
  });

  it('still switches off on a charge when paid models are not allowed', async () => {
    const provider = new OpenRouterProvider({
      apiKey: 'sk-or-test',
      fetchImpl: stubFetch({ '/models': { data: [freeModel] }, '/chat/completions': { ...answer(0.0001), model: freeModel.id } }),
    });
    const result = await provider.complete({ model: freeModel.id, messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(false);
  });
});

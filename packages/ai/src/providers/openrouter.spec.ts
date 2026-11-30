/**
 * Tests for a provider whose entire job is not to spend money.
 *
 * Every one of these is a way a "free models only" rule gets quietly broken: a model that is free
 * per token and charges per request, a price that will not parse, a catalogue that went stale
 * between listing and calling, and a call that came back with a bill on it.
 */

import { describe, it, expect } from 'vitest';
import { isFreeModel, OpenRouterProvider } from './openrouter.ts';
import { MAX_BODY_BYTES } from './read-capped.ts';

const freeModel = {
  id: 'meta-llama/llama-3.3-70b-instruct:free',
  context_length: 65_536,
  architecture: { modality: 'text->text', input_modalities: ['text'] },
  pricing: { prompt: '0', completion: '0', request: '0', image: '0' },
};

const paidModel = {
  id: 'anthropic/claude-sonnet-4',
  context_length: 200_000,
  architecture: { modality: 'text+image->text', input_modalities: ['text', 'image'] },
  pricing: { prompt: '0.000003', completion: '0.000015', request: '0', image: '0' },
};

/** A fetch that answers from a script, and records what it was asked. */
function stubFetch(handlers: Record<string, unknown>, calls: string[] = []) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const key = Object.keys(handlers).find((k) => url.includes(k));
    const body = key === undefined ? {} : handlers[key];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

const make = (handlers: Record<string, unknown>, calls: string[] = []) =>
  new OpenRouterProvider({ apiKey: 'sk-or-test', fetchImpl: stubFetch(handlers, calls) });

describe('what counts as free', () => {
  it('accepts a model whose every price is zero', () => {
    expect(isFreeModel(freeModel)).toBe(true);
  });

  it('rejects one that costs anything per token', () => {
    expect(isFreeModel(paidModel)).toBe(false);
  });

  it('rejects one that is free per token and charges per request', () => {
    // The trap the obvious implementation walks into.
    expect(isFreeModel({ id: 'x', pricing: { prompt: '0', completion: '0', request: '0.01' } })).toBe(false);
  });

  it('rejects a price it cannot read, rather than assuming zero', () => {
    expect(isFreeModel({ id: 'x', pricing: { prompt: '0', completion: 'free' } })).toBe(false);
    expect(isFreeModel({ id: 'x', pricing: { prompt: '0', completion: 'NaN' } })).toBe(false);
  });

  it('rejects a model with no pricing at all', () => {
    expect(isFreeModel({ id: 'x' })).toBe(false);
    expect(isFreeModel({ id: 'x', pricing: {} })).toBe(false);
  });

  it('rejects a null pricing rather than throwing on Object.keys(null)', () => {
    expect(isFreeModel({ id: 'x', pricing: null as unknown as Record<string, string> })).toBe(false);
  });

  it('does not go by the name', () => {
    // `:free` is a convention, not a promise. Pricing decides.
    expect(isFreeModel({ id: 'vendor/model:free', pricing: { prompt: '0.001', completion: '0' } })).toBe(false);
    expect(isFreeModel({ id: 'vendor/model', pricing: { prompt: '0', completion: '0' } })).toBe(true);
  });

  it('ignores a field that is blank rather than a number', () => {
    expect(isFreeModel({ id: 'x', pricing: { prompt: '0', completion: '0', web_search: '' } })).toBe(true);
  });
});

describe('the catalogue', () => {
  it('offers only the free models', async () => {
    const provider = make({ '/models': { data: [freeModel, paidModel] } });
    const listed = await provider.listModels();

    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value.map((m) => m.model)).toEqual([freeModel.id]);
    expect(listed.value[0]?.costInPerMTok).toBe(0);
    expect(listed.value[0]?.costOutPerMTok).toBe(0);
  });

  it('reads capabilities off the model rather than guessing', async () => {
    const vision = { ...freeModel, id: 'v:free', architecture: { modality: 'text+image->text', input_modalities: ['text', 'image'] } };
    const provider = make({ '/models': { data: [vision] } });
    const listed = await provider.listModels();

    expect(listed.ok && listed.value[0]?.capabilities).toContain('vision');
    expect(listed.ok && listed.value[0]?.roles).toContain('vision_ocr');
  });

  it('skips a catalogue entry whose pricing is null instead of throwing', async () => {
    const provider = make({ '/models': { data: [{ id: 'x:free', pricing: null }, freeModel] } });
    const listed = await provider.listModels();
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.value.map((m) => m.model)).toEqual([freeModel.id]);
  });

  it('reports itself down when nothing is free today', async () => {
    const provider = make({ '/models': { data: [paidModel] } });
    const health = await provider.health();

    expect(health.status).toBe('down');
    expect(health.status === 'down' && health.reason).toContain('free');
  });

  it('does not re-fetch the catalogue on every call', async () => {
    const calls: string[] = [];
    const provider = make({ '/models': { data: [freeModel] } }, calls);

    await provider.listModels();
    await provider.listModels();

    expect(calls.filter((c) => c.includes('/models'))).toHaveLength(1);
  });
});

describe('dispatch', () => {
  const answer = {
    choices: [{ message: { content: 'hello' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 },
    model: freeModel.id,
  };

  it('sends a free model and reports a zero cost', async () => {
    const provider = make({ '/models': { data: [freeModel] }, '/chat/completions': answer });
    const result = await provider.complete({
      model: freeModel.id,
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.text).toBe('hello');

    // The price is carried by the descriptor, not the response — and every descriptor this
    // provider hands out is zero by construction.
    const listed = await provider.listModels();
    expect(listed.ok && listed.value.every((m) => m.costInPerMTok === 0 && m.costOutPerMTok === 0)).toBe(true);
  });

  it('treats a non-string content as an empty answer, not a TypeError', async () => {
    const provider = make({
      '/models': { data: [freeModel] },
      '/chat/completions': { choices: [{ message: { content: {} } }], usage: { cost: 0 } },
    });
    const result = await provider.complete({ model: freeModel.id, messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe('provider_error');
  });

  it('refuses a body that declares itself larger than the read ceiling', async () => {
    const provider = new OpenRouterProvider({
      apiKey: 'sk-or-test',
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/models')) {
          return new Response(JSON.stringify({ data: [freeModel] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify(answer), {
          status: 200,
          headers: { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) },
        });
      }) as unknown as typeof fetch,
    });
    const result = await provider.complete({ model: freeModel.id, messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(false);
  });

  it('refuses a paid model even when asked for one directly', async () => {
    const provider = make({ '/models': { data: [freeModel, paidModel] }, '/chat/completions': answer });
    const result = await provider.complete({
      model: paidModel.id,
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('data_policy_blocked');
    expect(result.error.message).toContain('free');
  });

  it('never sends the request for a paid model', async () => {
    const calls: string[] = [];
    const provider = make({ '/models': { data: [paidModel] }, '/chat/completions': answer }, calls);

    await provider.complete({
      model: paidModel.id,
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(calls.some((c) => c.includes('/chat/completions'))).toBe(false);
  });

  it('switches itself off if a call is ever charged', async () => {
    // Should be unreachable. It exists because "should be unreachable" is where surprises live.
    const charged = { ...answer, usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.002 } };
    const provider = make({ '/models': { data: [freeModel] }, '/chat/completions': charged });

    const first = await provider.complete({
      model: freeModel.id,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.kind).toBe('budget_exceeded');

    // And it stays off, rather than trying again more carefully.
    expect(provider.stoppedReason).toContain('0.002');
    const second = await provider.complete({
      model: freeModel.id,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(second.ok).toBe(false);
    expect((await provider.health()).status).toBe('down');
  });

  it('switches itself off when the reported cost is not a usable number', async () => {
    // An unreadable bill is not a zero: Number('x') is NaN, and the old gate skipped it.
    const provider = make({
      '/models': { data: [freeModel] },
      '/chat/completions': { ...answer, usage: { prompt_tokens: 10, completion_tokens: 5, cost: 'x' } },
    });
    const result = await provider.complete({ model: freeModel.id, messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe('budget_exceeded');
    expect(provider.stoppedReason).toContain('not a usable number');
  });

  it('answers an error, not a throw, when the reply is not a JSON object', async () => {
    const provider = make({ '/models': { data: [freeModel] }, '/chat/completions': null });
    const result = await provider.complete({ model: freeModel.id, messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(false);
  });

  it('reads a cost of null, an empty string or a list as unusable, not as free', async () => {
    for (const cost of [null, '', []]) {
      const provider = make({
        '/models': { data: [freeModel] },
        '/chat/completions': { ...answer, usage: { prompt_tokens: 10, completion_tokens: 5, cost } },
      });
      const result = await provider.complete({ model: freeModel.id, messages: [{ role: 'user', content: 'hi' }] });
      expect(result.ok, JSON.stringify(cost)).toBe(false);
      expect(provider.stoppedReason).toContain('not a usable number');
    }
  });

  it('passes a lying token count on as NaN so the budget fails closed, never as zero', async () => {
    const provider = make({
      '/models': { data: [freeModel] },
      '/chat/completions': { choices: [{ message: { content: 'hello' } }], usage: { prompt_tokens: 'x', completion_tokens: null } },
    });
    const result = await provider.complete({ model: freeModel.id, messages: [{ role: 'user', content: 'hi' }] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Number.isNaN(result.value.promptTokens)).toBe(true);
      expect(Number.isNaN(result.value.completionTokens)).toBe(true);
    }
  });

  it('explains the privacy setting rather than reporting an outage', async () => {
    // The live run found this one: every free endpoint requires prompt logging to be allowed,
    // and without it OpenRouter answers 404. As a bare `provider_error` that reads as something
    // broken, and the student spends an hour restarting things that are fine.
    const provider = new OpenRouterProvider({
      apiKey: 'sk-or-test',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ error: { message: 'No endpoints found matching your data policy (Free model training).' } }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });

    const listed = await provider.listModels();
    expect(listed.ok).toBe(false);
    if (listed.ok) return;
    expect(listed.error.kind).toBe('data_policy_blocked');
    expect(listed.error.message).toContain('openrouter.ai/settings/privacy');
  });

  it('tells one busy model from a spent allowance, which every model would refuse', async () => {
    const refusing = (message: string) =>
      new OpenRouterProvider({
        apiKey: 'sk-or-test',
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: { message } }), { status: 429, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
      });
    const ask = { model: freeModel.id, messages: [{ role: 'user' as const, content: 'hi' }] };

    const busy = await refusing('qwen/qwen3.8-27b:free is temporarily rate-limited upstream. Please retry shortly.').complete(ask);
    expect(!busy.ok && busy.error.kind).toBe('provider_unavailable');

    const spent = await refusing('Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day').complete(ask);
    expect(!spent.ok && spent.error.kind).toBe('provider_rate_limited');
  });

  it('offers no embeddings, rather than falling back to a paid one', async () => {
    const provider = make({ '/models': { data: [freeModel] } });
    const result = await provider.embed({ model: freeModel.id, inputs: ['x'] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('unsupported');
  });
});

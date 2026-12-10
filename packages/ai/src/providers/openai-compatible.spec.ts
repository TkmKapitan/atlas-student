import { describe, it, expect } from 'vitest';
import { OpenAICompatibleProvider, isLoopbackUrl, describeEndpointModel } from './openai-compatible.ts';
import { MAX_BODY_BYTES } from './read-capped.ts';

type Call = { url: string; init: RequestInit };

function server(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('an OpenAI-compatible endpoint', () => {
  it('knows this machine from anywhere else', () => {
    expect(isLoopbackUrl('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isLoopbackUrl('http://localhost:8080/v1')).toBe(true);
    expect(isLoopbackUrl('http://[::1]:8080/v1')).toBe(true);
    expect(isLoopbackUrl('https://api.example.com/v1')).toBe(false);
    expect(isLoopbackUrl('http://192.168.1.50:1234/v1')).toBe(false);
    // Names that only look local, and resolve wherever a network says.
    expect(isLoopbackUrl('https://127.attacker.example/v1')).toBe(false);
    expect(isLoopbackUrl('http://127.0.0.1.nip.io/v1')).toBe(false);
    expect(isLoopbackUrl('http://lmstudio.localhost:1234/v1')).toBe(false);
  });

  it('lists what the server offers, local when the server is', async () => {
    const { fetchImpl } = server(() => json({ data: [{ id: 'qwen2.5-7b-instruct' }, { id: 'nomic-embed-text' }] }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:lm', baseUrl: 'http://127.0.0.1:1234/v1/', fetchImpl });
    const listed = await p.listModels();
    expect(listed.ok && listed.value.map((m) => [m.model, m.local, m.roles[0]])).toEqual([
      ['qwen2.5-7b-instruct', true, 'reasoning'],
      ['nomic-embed-text', true, 'embedding'],
    ]);
  });

  it('offers only the models named, even when the server will not list any', async () => {
    const { fetchImpl } = server(() => json({ error: 'not found' }, 404));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'https://api.example.com/v1', apiKey: 'k', models: ['some-model'], fetchImpl });
    const listed = await p.listModels();
    expect(listed.ok && listed.value.map((m) => [m.model, m.local])).toEqual([['some-model', false]]);
  });

  it('sends the key, never follows a redirect, and steps down structured output once refused', async () => {
    let attempt = 0;
    const { calls, fetchImpl } = server((call) => {
      if (call.url.endsWith('/chat/completions')) {
        attempt++;
        const body = JSON.parse(String(call.init.body)) as { response_format?: { type: string } };
        if (body.response_format?.type === 'json_schema') return json({ error: { message: "response_format 'json_schema' is not supported" } }, 400);
        return json({ choices: [{ message: { content: '', reasoning_content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
      }
      return json({ data: [] });
    });
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'https://api.example.com/v1', apiKey: 'secret-key', fetchImpl });
    const r = await p.complete({ model: 'm', messages: [{ role: 'user', content: 'hi' }], jsonSchema: { type: 'object' } });
    expect(r.ok && r.value.text).toBe('{"ok":true}');
    expect(attempt).toBe(2);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer secret-key');
    expect(calls[0]!.init.redirect).toBe('error');
    // Remembered: the next request goes straight to json_object.
    await p.complete({ model: 'm', messages: [{ role: 'user', content: 'again' }], jsonSchema: { type: 'object' } });
    expect(attempt).toBe(3);
  });

  it('says a rejected key is a key problem', async () => {
    const { fetchImpl } = server(() => json({ error: { message: 'bad key' } }, 401));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'https://api.example.com/v1', apiKey: 'wrong', fetchImpl });
    const r = await p.complete({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    expect(!r.ok && r.error.kind).toBe('forbidden');
  });

  it('treats a non-string content as an empty answer, not a TypeError', async () => {
    // A hostile server can send content as an object; .trim() on it used to throw past the Result channel.
    const { fetchImpl } = server(() => json({ choices: [{ message: { content: {} } }] }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'http://127.0.0.1:1234/v1', fetchImpl });
    const r = await p.complete({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('provider_error');
  });

  it('refuses a body that declares itself larger than the read ceiling', async () => {
    // The body here is small and valid; only the declared size is hostile. Reading it whole
    // first (response.json()) would accept whatever a host chose to send.
    const answer = { choices: [{ message: { content: '{"ok":true}' } }] };
    const { fetchImpl } = server(() =>
      new Response(JSON.stringify(answer), {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) },
      }),
    );
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'http://127.0.0.1:1234/v1', fetchImpl });
    const r = await p.complete({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(false);
  });

  it('puts embeddings back in the order of the inputs', async () => {
    const { fetchImpl } = server(() => json({ data: [{ index: 1, embedding: [2, 2] }, { index: 0, embedding: [1, 1] }] }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'http://127.0.0.1:1/v1', fetchImpl });
    const r = await p.embed({ model: 'e', inputs: ['a', 'b'] });
    expect(r.ok && r.value.vectors).toEqual([[1, 1], [2, 2]]);
  });

  it('passes a lying token count on as NaN so the budget fails closed, never as zero', async () => {
    // usage: { prompt_tokens: "x" } used to reach the governor as a string, making every
    // later budget check NaN — and every NaN comparison false, i.e. unlimited cloud spend.
    const { fetchImpl } = server(() => json({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 'x', completion_tokens: {} } }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'https://api.example.com/v1', apiKey: 'k', fetchImpl });
    const r = await p.complete({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Number.isNaN(r.value.promptTokens)).toBe(true);
      expect(Number.isNaN(r.value.completionTokens)).toBe(true);
    }
  });

  it('still counts a missing usage block as zero', async () => {
    const { fetchImpl } = server(() => json({ choices: [{ message: { content: 'ok' } }] }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'http://127.0.0.1:1234/v1', fetchImpl });
    const r = await p.complete({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.promptTokens).toBe(0);
      expect(r.value.completionTokens).toBe(0);
    }
  });

  it('refuses an embeddings reply that is not a list, instead of throwing', async () => {
    // [...data] on a non-array truthy value used to throw past the Result channel.
    const { fetchImpl } = server(() => json({ data: 5 }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'http://127.0.0.1:1/v1', fetchImpl });
    const r = await p.embed({ model: 'e', inputs: ['a'] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('provider_error');
  });

  it('refuses a null embedding entry instead of throwing', async () => {
    const { fetchImpl } = server(() => json({ data: [null] }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'http://127.0.0.1:1/v1', fetchImpl });
    const r = await p.embed({ model: 'e', inputs: ['a'] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('provider_error');
  });

  it('refuses an embedding that is not a list of numbers', async () => {
    const { fetchImpl } = server(() => json({ data: [{ embedding: 'ab' }] }));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'http://127.0.0.1:1/v1', fetchImpl });
    const r = await p.embed({ model: 'e', inputs: ['a'] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('provider_error');
  });
});

describe('what a connected model is guessed able to do', () => {
  const reads = (model: string) => describeEndpointModel('x', model, false).roles.includes('vision_ocr');
  it('lets the big hosted families read photos, and not the text-only ones', () => {
    for (const m of ['gemini-2.5-pro', 'claude-sonnet-4-5', 'o3', 'o4-mini', 'grok-4', 'gpt-5-mini', 'openai/o3']) expect(reads(m)).toBe(true);
    for (const m of ['o3-mini', 'o1-mini', 'deepseek-chat', 'llama-3.3-70b-versatile']) expect(reads(m)).toBe(false);
    expect(describeEndpointModel('x', 'gemini-embedding-001', false).roles).toEqual(['embedding']);
  });
});

describe('the strongest hosted models, which refuse some parameters', () => {
  const reply = () => json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } });

  it('asks an o-series or GPT-5 model the way it accepts from the first request', async () => {
    const { calls, fetchImpl } = server(() => reply());
    const p = new OpenAICompatibleProvider({ id: 'endpoint:openai', baseUrl: 'https://api.example.com/v1', apiKey: 'k', models: ['gpt-5'], fetchImpl });
    const r = await p.complete({ model: 'gpt-5', messages: [{ role: 'user', content: 'Read this page.' }], temperature: 0, maxTokens: 3200 });
    expect(r.ok).toBe(true);
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body.max_tokens).toBeUndefined();
    expect(body.temperature).toBeUndefined();
    // Room for its thinking on top of the answer, which counts against the same limit.
    expect(body.max_completion_tokens).toBe(3200 + 16_000);
  });

  it('learns a refused parameter from the error, once per model, and keeps going', async () => {
    // How OpenAI and Anthropic word these refusals.
    const { calls, fetchImpl } = server(({ init }) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if ('max_tokens' in body) return json({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }, 400);
      if ('temperature' in body) return json({ error: { message: "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported." } }, 400);
      if ('stop' in body) return json({ error: { message: "Unsupported parameter: 'stop' is not supported with this model." } }, 400);
      return reply();
    });
    const p = new OpenAICompatibleProvider({ id: 'endpoint:x', baseUrl: 'https://api.example.com/v1', apiKey: 'k', models: ['new-reasoner'], fetchImpl });
    const ask = () => p.complete({ model: 'new-reasoner', messages: [{ role: 'user', content: 'Hi' }], temperature: 0, maxTokens: 500, stopSequences: ['END'] });
    expect((await ask()).ok).toBe(true);
    expect(calls).toHaveLength(4);
    expect((await ask()).ok).toBe(true);
    expect(calls).toHaveLength(5); // remembered: the second request goes right the first time
  });

  it('still reports a real bad request instead of retrying for ever', async () => {
    const { calls, fetchImpl } = server(() => json({ error: { message: 'temperature must be at most 2' } }, 400));
    const p = new OpenAICompatibleProvider({ id: 'endpoint:y', baseUrl: 'https://api.example.com/v1', apiKey: 'k', models: ['m'], fetchImpl });
    const r = await p.complete({ model: 'm', messages: [{ role: 'user', content: 'Hi' }], temperature: 0.5 });
    expect(r.ok).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it('offers only chat models from a whole list, and gives quick background work to the small ones', async () => {
    const { fetchImpl } = server(() =>
      json({ data: ['tts-1', 'gpt-4o-mini', 'whisper-1', 'gpt-5', 'dall-e-3', 'text-embedding-3-small', 'davinci-002'].map((id) => ({ id })) }),
    );
    const p = new OpenAICompatibleProvider({ id: 'endpoint:openai', baseUrl: 'https://api.example.com/v1', apiKey: 'k', fetchImpl });
    const listed = await p.listModels();
    expect(listed.ok && listed.value.map((m) => [m.model, m.roles.join(',')])).toEqual([
      ['gpt-4o-mini', 'vision_ocr,reasoning,light'],
      ['gpt-5', 'vision_ocr,reasoning'],
      ['text-embedding-3-small', 'embedding'],
    ]);
  });
});

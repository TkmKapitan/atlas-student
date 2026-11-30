import { describe, it, expect } from 'vitest';
import { OpenAICompatibleProvider, isLoopbackUrl } from './openai-compatible.ts';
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

import { describe, it, expect } from 'vitest';
import { OllamaProvider, describeModel } from './ollama.ts';
import { MAX_BODY_BYTES } from './read-capped.ts';

/** A fetch stub that records requests and replays scripted responses. */
function stubFetch(handler: (url: string, init?: RequestInit) => unknown | Promise<unknown>) {
  const calls: { url: string; body: unknown }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: u, body });
    const result = await handler(u, init);
    if (result instanceof Error) throw result;
    if (typeof result === 'number') {
      return new Response('error body', { status: result });
    }
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('Ollama transport', () => {
  it('reports a clear, actionable reason when Ollama is not running', async () => {
    const { impl } = stubFetch(() => new Error('ECONNREFUSED'));
    const health = await new OllamaProvider({ fetchImpl: impl }).health();
    expect(health.status).toBe('down');
    if (health.status === 'down') {
      // Naming the likely cause beats making the student guess.
      expect(health.reason).toMatch(/is Ollama running/);
      expect(health.reason).toMatch(/11434/);
    }
  });

  it('reports degraded — not down — when running with no models pulled', async () => {
    const { impl } = stubFetch(() => ({ models: [] }));
    const health = await new OllamaProvider({ fetchImpl: impl }).health();
    expect(health.status).toBe('degraded');
    if (health.status === 'degraded') expect(health.reason).toMatch(/pnpm ai:setup/);
  });

  it('is up when models are installed', async () => {
    const { impl } = stubFetch(() => ({ models: [{ name: 'qwen3:8b' }] }));
    const health = await new OllamaProvider({ fetchImpl: impl }).health();
    expect(health.status).toBe('up');
    if (health.status === 'up') expect(health.models).toContain('qwen3:8b');
  });

  it('passes a JSON schema for constrained decoding, and keep_alive', async () => {
    const { impl, calls } = stubFetch(() => ({
      model: 'qwen3:8b',
      message: { content: '{"ok":true}' },
      prompt_eval_count: 42,
      eval_count: 7,
    }));
    const p = new OllamaProvider({ fetchImpl: impl, keepAlive: '10m' });
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };

    const r = await p.complete({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'hi' }],
      jsonSchema: schema,
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.text).toBe('{"ok":true}');
      expect(r.value.promptTokens).toBe(42);
      expect(r.value.completionTokens).toBe(7);
    }
    const body = calls.at(-1)!.body as Record<string, unknown>;
    // Schema-constrained sampling is far more reliable than asking politely in the prompt.
    expect(body.format).toEqual(schema);
    // On a small card, model eviction between calls is the difference between quick and slow.
    expect(body.keep_alive).toBe('10m');
    expect(body.stream).toBe(false);
  });

  it('forwards images for vision tasks', async () => {
    const { impl, calls } = stubFetch(() => ({ message: { content: 'x = 5' } }));
    const p = new OllamaProvider({ fetchImpl: impl });
    await p.complete({
      model: 'qwen2.5vl:7b',
      messages: [{ role: 'user', content: 'Read this', images: ['BASE64DATA'] }],
    });
    const body = calls.at(-1)!.body as { messages: { images?: string[] }[] };
    expect(body.messages[0]!.images).toEqual(['BASE64DATA']);
  });

  it('treats a missing model (404) as non-retryable', async () => {
    // Retrying will not pull the model; surfacing it will.
    const { impl } = stubFetch(() => 404);
    const r = await new OllamaProvider({ fetchImpl: impl }).complete({
      model: 'not-pulled',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.retryable).toBe(false);
  });

  it('treats a server error as retryable', async () => {
    const { impl } = stubFetch(() => 500);
    const r = await new OllamaProvider({ fetchImpl: impl }).complete({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.retryable).toBe(true);
  });

  it('hands the orchestrator a string even when content arrives as an object', async () => {
    // Passing content through unchecked made raw.trim() in the orchestrator throw.
    const { impl } = stubFetch(() => ({ message: { content: {} } }));
    const r = await new OllamaProvider({ fetchImpl: impl }).complete({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.text).toBe('');
  });

  it('refuses a body that declares itself larger than the read ceiling', async () => {
    const impl = (async () =>
      new Response(JSON.stringify({ message: { content: 'hello' } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) },
      })) as unknown as typeof fetch;
    const r = await new OllamaProvider({ fetchImpl: impl }).complete({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(r.ok).toBe(false);
  });

  it('validates embedding counts rather than trusting the response', async () => {
    const { impl } = stubFetch(() => ({ embeddings: [[1, 2, 3]] }));
    const r = await new OllamaProvider({ fetchImpl: impl }).embed({
      model: 'nomic-embed-text',
      inputs: ['a', 'b'], // asked for two, got one
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/different number of embeddings/);
  });

  it('returns embeddings with their dimension', async () => {
    const { impl } = stubFetch(() => ({ embeddings: [[1, 2, 3, 4]] }));
    const r = await new OllamaProvider({ fetchImpl: impl }).embed({
      model: 'nomic-embed-text',
      inputs: ['a'],
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.dimensions).toBe(4);
  });
});

describe('model role inference', () => {
  it('assigns plausible roles from model names', () => {
    const cases: [string, string][] = [
      ['nomic-embed-text:latest', 'embedding'],
      ['bge-m3', 'embedding'],
      ['qwen2.5vl:7b', 'vision_ocr'],
      ['llava:13b', 'vision_ocr'],
      ['qwen3:8b', 'reasoning'],
      ['qwen3:1.7b', 'light'],
      ['llama3.2:3b', 'light'],
    ];
    for (const [name, role] of cases) {
      expect(describeModel('ollama', { name }).roles, name).toContain(role);
    }
  });

  it('marks embeddings as embedding-only and vision models as vision-capable', () => {
    expect(describeModel('ollama', { name: 'nomic-embed-text' }).capabilities).toEqual([
      'embedding',
    ]);
    expect(describeModel('ollama', { name: 'qwen2.5vl:7b' }).capabilities).toContain('vision');
  });

  it('prefers the reported parameter size over the name', () => {
    const tag = { name: 'custom-model', details: { parameter_size: '3B' } };
    expect(describeModel('ollama', tag).roles).toContain('light');
  });

  it('always reports local models as free', () => {
    const m = describeModel('ollama', { name: 'qwen3:8b' });
    expect(m.local).toBe(true);
    expect(m.costInPerMTok).toBe(0);
    expect(m.costOutPerMTok).toBe(0);
  });
});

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

  it('passes a lying token count on as NaN so the budget fails closed, never as zero', async () => {
    // Matters when OLLAMA_BASE_URL is non-loopback: the provider is then treated as cloud.
    const { impl } = stubFetch(() => ({ message: { content: 'ok' }, prompt_eval_count: 'x', eval_count: {} }));
    const r = await new OllamaProvider({ fetchImpl: impl }).complete({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Number.isNaN(r.value.promptTokens)).toBe(true);
      expect(Number.isNaN(r.value.completionTokens)).toBe(true);
    }
  });

  it('refuses a tags reply whose models field is not a list, instead of throwing', async () => {
    // ({}).map used to throw inside listModels, rejecting health() and the whole AI task.
    const { impl } = stubFetch(() => ({ models: {} }));
    const p = new OllamaProvider({ fetchImpl: impl });
    const listed = await p.listModels();
    expect(listed.ok).toBe(false);
    if (!listed.ok) expect(listed.error.kind).toBe('provider_error');
    expect((await p.health()).status).toBe('down');
  });

  it('skips model entries without a string name instead of throwing', async () => {
    const { impl } = stubFetch(() => ({
      models: [{ name: 'qwen3:8b' }, { size: 123 }, null, { name: 'm', details: { parameter_size: 7 } }],
    }));
    const listed = await new OllamaProvider({ fetchImpl: impl }).listModels();
    expect(listed.ok && listed.value.map((m) => m.model)).toEqual(['qwen3:8b', 'm']);
  });

  it('refuses embeddings whose elements are not numbers', async () => {
    // String elements used to pass the count check and yield a bogus dimension.
    const { impl } = stubFetch(() => ({ embeddings: [['a', 'b']] }));
    const r = await new OllamaProvider({ fetchImpl: impl }).embed({
      model: 'nomic-embed-text',
      inputs: ['x'],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('provider_error');
  });

  it('refuses an embeddings field that is not a list', async () => {
    // 'ab'.length === 2 used to satisfy the count check for two inputs.
    const { impl } = stubFetch(() => ({ embeddings: 'ab' }));
    const r = await new OllamaProvider({ fetchImpl: impl }).embed({
      model: 'nomic-embed-text',
      inputs: ['x', 'y'],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/different number of embeddings/);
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

describe("Ollama's cloud models", () => {
  it('are cloud models, though the daemon that lists them is on this computer', () => {
    expect(describeModel('ollama', { name: 'qwen3:8b' }, true).local).toBe(true);
    expect(describeModel('ollama', { name: 'gpt-oss:120b-cloud' }, true).local).toBe(false);
    expect(describeModel('ollama', { name: 'some-model:cloud' }, true).local).toBe(false);
    expect(describeModel('ollama', { name: 'big', remote_host: 'https://ollama.com:443', remote_model: 'big' } as never, true).local).toBe(false);
  });
});

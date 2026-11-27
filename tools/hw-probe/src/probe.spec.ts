import { describe, it, expect } from 'vitest';
import { usableVram, recommend, probe } from './index.ts';

describe('VRAM budgeting', () => {
  it('reserves headroom for display, driver and KV cache', () => {
    // The number that matters is what remains after the cache, not the sticker figure.
    expect(usableVram(8)).toBeLessThan(8);
    expect(usableVram(8)).toBeGreaterThan(5);
    expect(usableVram(24)).toBeGreaterThan(20);
    expect(usableVram(0)).toBe(0);
  });

  it('never reports negative headroom', () => {
    for (const vram of [0, 0.5, 1, 2]) expect(usableVram(vram)).toBeGreaterThanOrEqual(0);
  });
});

describe('model recommendation', () => {
  it('picks an 8B for an 8 GB card rather than a 14B', () => {
    // A 14B at Q4 is ~9 GB of weights: it loads, spills to system RAM, and drops from about
    // a fraction of its speed. That is the difference between usable and unusable tutoring.
    const roster = recommend(usableVram(8));
    const reasoning = roster.find((r) => r.role === 'reasoning')!;
    expect(reasoning.model).toBe('qwen3:8b');
    expect(reasoning.why).toMatch(/spill/);
  });

  it('scales up when there is genuinely room', () => {
    expect(recommend(usableVram(24)).find((r) => r.role === 'reasoning')!.model).toBe('qwen3:14b');
  });

  it('scales down rather than recommending something that cannot run', () => {
    const small = recommend(usableVram(4));
    expect(small.find((r) => r.role === 'reasoning')!.model).toMatch(/qwen3:(1\.7b|4b)/);
  });

  it('always includes a light model and embeddings', () => {
    for (const vram of [0, 4, 8, 24]) {
      const roster = recommend(usableVram(vram));
      expect(roster.some((r) => r.role === 'light')).toBe(true);
      expect(roster.some((r) => r.role === 'embedding')).toBe(true);
    }
  });

  it('drops vision entirely when it genuinely will not fit', () => {
    expect(recommend(usableVram(3)).some((r) => r.role === 'vision_ocr')).toBe(false);
    expect(recommend(usableVram(8)).some((r) => r.role === 'vision_ocr')).toBe(true);
  });

  it('never recommends a roster whose largest model exceeds the budget', () => {
    for (const vram of [4, 6, 8, 12, 16, 24]) {
      const usable = usableVram(vram);
      const biggest = Math.max(...recommend(usable).map((r) => r.approxSizeGb));
      expect(biggest, `${vram} GB card`).toBeLessThanOrEqual(usable + 0.6);
    }
  });
});

describe('probing this machine', () => {
  it('reports something plausible without throwing', async () => {
    // Must work with no GPU and no Ollama — that is the default state of a fresh machine.
    const h = await probe();
    expect(h.threads).toBeGreaterThan(0);
    expect(h.ramGb).toBeGreaterThan(0);
    expect(typeof h.ollama.installed).toBe('boolean');
    expect(typeof h.ollama.reachable).toBe('boolean');
  }, 15_000);
});

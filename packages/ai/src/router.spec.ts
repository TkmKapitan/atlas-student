import { describe, it, expect } from 'vitest';
import { instant, type ModelRole } from '@atlas/contracts';
import { Router } from './router.ts';
import { ProviderRegistry, type ModelEntry } from './registry.ts';
import { BudgetGovernor } from './budget.ts';
import { MockProvider } from './providers/mock.ts';
import { strengthTier, strengthScore, isChatOrEmbeddingModel } from './model-strength.ts';

const NOW = instant('2026-12-10T09:00:00.000Z');

const model = (name: string, roles: ModelRole[], vision = false): ModelEntry => ({
  provider: 'local',
  model: name,
  roles,
  capabilities: vision ? ['text', 'structured', 'vision'] : ['text', 'structured', 'long_context'],
  contextTokens: 32_768,
  local: true,
  costInPerMTok: 0,
  costOutPerMTok: 0,
  enabled: true,
});

function routerWith(...models: ModelEntry[]): Router {
  const registry = new ProviderRegistry(0);
  registry.register(new MockProvider({ id: 'local' })).addModels(...models);
  return new Router(registry, new BudgetGovernor());
}

const hints = { requires: ['structured' as const], sensitivity: ['coursework' as const] };

describe('a setup with fewer models than roles', () => {
  it('lets the one small model on a laptop write lessons too, rather than leaving them dead', async () => {
    const plan = await routerWith(model('qwen3:1.7b', ['light'])).route('generate_question', hints, NOW);
    expect(plan.ok && plan.value.primary.model).toBe('qwen3:1.7b');
  });

  it('lets the one big model do the quick background work as well', async () => {
    const plan = await routerWith(model('qwen3:8b', ['reasoning'])).route('summarise_source', hints, NOW);
    expect(plan.ok && plan.value.primary.model).toBe('qwen3:8b');
  });

  it('lets a model that also reads pictures do text work when it is all there is', async () => {
    const plan = await routerWith(model('gemma3:4b', ['vision_ocr'], true)).route('generate_question', hints, NOW);
    expect(plan.ok && plan.value.primary.model).toBe('gemma3:4b');
  });

  it('still prefers the model that holds the role', async () => {
    const plan = await routerWith(model('qwen3:1.7b', ['light']), model('qwen3:8b', ['reasoning'])).route('generate_question', hints, NOW);
    expect(plan.ok && plan.value.primary.model).toBe('qwen3:8b');
    expect(plan.ok && plan.value.fallbacks.map((f) => f.model)).toEqual([]);
  });

  it('never has a text model pretend to read a photo', async () => {
    const plan = await routerWith(model('qwen3:8b', ['reasoning'])).route('ocr_handwriting', { requires: [], sensitivity: ['coursework'] }, NOW);
    expect(plan.ok).toBe(false);
  });
});

describe('a hosted model guessed from its name', () => {
  it('knows which ids cannot hold a conversation', () => {
    for (const id of ['tts-1', 'whisper-1', 'dall-e-3', 'gpt-image-1', 'davinci-002', 'omni-moderation-latest', 'gpt-4o-realtime-preview', 'gpt-4o-transcribe', 'o3-pro', 'gpt-5-pro', 'gpt-3.5-turbo-instruct', 'imagen-4.0-generate-001', 'gemini-2.5-flash-preview-tts']) {
      expect(isChatOrEmbeddingModel(id), id).toBe(false);
    }
    for (const id of ['gpt-5', 'o3', 'claude-sonnet-4-5', 'gemini-2.5-flash', 'text-embedding-3-small', 'meta-llama/Llama-3.1-8B-Instruct', 'deepseek-chat']) {
      expect(isChatOrEmbeddingModel(id), id).toBe(true);
    }
  });

  it('puts the strongest of a family first and the small ones last', () => {
    expect(strengthTier('gpt-5')).toBe(3);
    expect(strengthTier('claude-opus-4-1')).toBe(3);
    expect(strengthTier('gemini-2.5-pro')).toBe(3);
    expect(strengthTier('gemini-2.5-flash')).toBe(2);
    expect(strengthTier('gpt-4o-mini')).toBe(1);
    expect(strengthTier('claude-3-5-haiku-latest')).toBe(1);
    expect(strengthTier('llama-3.1-8b-instant')).toBe(1);
    const sorted = ['gpt-3.5-turbo', 'gpt-4o-mini', 'gpt-5', 'gpt-4.1', 'gpt-4o'].sort((a, b) => strengthScore(b) - strengthScore(a));
    expect(sorted).toEqual(['gpt-5', 'gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'gpt-3.5-turbo']);
  });
});

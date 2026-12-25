/**
 * @atlas/ai — provider abstraction and orchestration.
 *
 * The contract with everything above: name a *task*, receive a validated result. Callers do
 * not know which provider ran, which model answered, or whether it fell back — and nothing
 * above this package may name a model.
 */

export { Orchestrator, MemoryCache, extractJson } from './orchestrator.ts';
export type {
  OrchestratorOptions,
  ResponseCache,
  CallRecord,
  RunReport,
  CallOptions,
} from './orchestrator.ts';

export { Router, TASK_ROUTING } from './router.ts';
export type { RoutePlan, ResolvedRoute } from './router.ts';

export { ProviderRegistry } from './registry.ts';
export { strengthTier, strengthScore, isChatOrEmbeddingModel, type StrengthTier } from './model-strength.ts';
export { OpenAICompatibleProvider, isLoopbackUrl, describeEndpointModel, type OpenAICompatibleOptions } from './providers/openai-compatible.ts';
export type { RegisteredProvider, ModelEntry } from './registry.ts';

export { BudgetGovernor, DEFAULT_LIMITS } from './budget.ts';
export type { BudgetLimits, BudgetVerdict, Spend } from './budget.ts';

export {
  checkPolicy,
  scrub,
  DEFAULT_CLOUD_POLICY,
  LOCAL_POLICY,
} from './redaction.ts';
export type { DataPolicy, PolicyDecision, Pseudonyms } from './redaction.ts';
export { scrubPersonal, restorePersonal, isTurkishId, type PersonalScrub } from './personal.ts';
export { withoutKeys, withoutPaths } from './providers/no-keys.ts';

export {
  PERSONA_PROMPT,
  personaFor,
  systemPromptFor,
  schemaInstruction,
  repairInstruction,
} from './prompts.ts';
export type { Persona } from './prompts.ts';

export { MockProvider, estimateTokens } from './providers/mock.ts';
export { OllamaProvider, describeModel } from './providers/ollama.ts';
export { runsElsewhere } from './providers/elsewhere.ts';
export { OpenRouterProvider, isFreeModel } from './providers/openrouter.ts';
export type { OpenRouterOptions } from './providers/openrouter.ts';
export type { OllamaOptions } from './providers/ollama.ts';
export type { MockBehaviour, TerminalBehaviour, MockOptions } from './providers/mock.ts';

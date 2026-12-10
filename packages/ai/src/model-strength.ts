/**
 * A guess at what a hosted model is for, from its name alone.
 *
 * A student who pastes an API key and names no model gets the server's whole list: OpenAI's holds
 * a hundred ids, a third of which cannot hold a conversation at all (speech, images, moderation,
 * the old completion models), and nothing in the list says which of the rest is strong. Until the
 * nightly benchmark has measured them, the order they are tried in is the order the server happened
 * to list them — a strong model could sit unused behind a weak one, and a request could go to a
 * text-to-speech model and fail.
 *
 * So this sorts names into three tiers and says which ids are not chat models. It is a guess, kept
 * deliberately coarse, and only ever breaks ties between models nothing has measured: a benchmark
 * on the student's own tasks always outranks it.
 */

/** Ids that are not chat models: speech, images, video, moderation, completion-only, Responses-only. */
const NOT_CHAT =
  /(^|[/:._-])(tts|whisper|dall-e|gpt-image|imagen|veo|sora|lyria|moderation|davinci|babbage|transcribe|realtime|audio|computer-use|search-preview|deep-research|rerank|aqa)([/:._-]|$|\d)|gpt-3\.5-turbo-instruct|image-generation|(^|\/)(o1-pro|o3-pro|gpt-5(\.\d+)?-pro|gpt-5(\.\d+)?-codex|codex-mini)/;

/** Families and sizes that are the strongest a provider offers. */
const STRONG =
  /gpt-5(?![\w.]*-(mini|nano|chat))|(^|\/)o[13](?!-mini)(-\d{4}|$)|opus|claude-[\w.-]*sonnet|sonnet-\d|gemini-[\d.]+-pro|gemini-\d+-pro|grok-4(?![\w.-]*(fast|mini))|deepseek-(reasoner|r1)|mistral-large|qwen3?-max|\b(235|405|480|671)b\b|maverick|kimi-k2/;

/** Small, cheap and fast: what quick background work should go to. */
const LIGHT = /(^|[^a-z])(mini|nano|lite|haiku|small|tiny|instant)|gpt-3\.5|flash-8b|(^|[^\d.])[0-8](\.\d)?b\b/;

export type StrengthTier = 1 | 2 | 3;

/** True when the id names something that answers chat requests (embedding models count: they have their own role). */
export function isChatOrEmbeddingModel(id: string): boolean {
  return !NOT_CHAT.test(id.toLowerCase());
}

export function strengthTier(id: string): StrengthTier {
  const lower = id.toLowerCase();
  if (STRONG.test(lower)) return 3;
  if (LIGHT.test(lower)) return 1;
  return 2;
}

/** Tier first, then the family's version number (gemini-2.5 over gemini-1.5); higher is stronger. */
export function strengthScore(id: string): number {
  const lower = id.toLowerCase();
  const version = /(\d+(?:\.\d+)?)/.exec(lower.replace(/^[^/]*\//, ''));
  const v = version ? Number(version[1]) : 0;
  return strengthTier(lower) * 1000 + (Number.isFinite(v) && v < 100 ? v : 0) * 10;
}

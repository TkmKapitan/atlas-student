/**
 * Text from a provider, with any key taken out.
 *
 * An error from a model's host is read, kept (the AI log, which travels with sync and backups) and
 * shown. Some hosts echo the key they were sent back in that text — whole, or with only the middle
 * hidden — so before any of it is used, the key this provider holds and anything shaped like a
 * key is replaced. A key is never in what ATLAS writes itself; this is for what others write.
 */

/** Shapes of API keys and tokens, from the common hosts and in general. */
const KEY_SHAPES: readonly RegExp[] = [
  /\bBearer\s+[^\s"',;]+/gi,
  /\bsk-[A-Za-z0-9_*.-]{8,}/g, // OpenAI, OpenRouter (sk-or-v1-…), Anthropic (sk-ant-…), DeepSeek
  /\b(?:gsk|xai|pplx|csk|nvapi|hf|ghp|gho|glpat|AKIA)[_-][A-Za-z0-9_*.-]{12,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g, // Google
  /\b(?:api[_-]?key|key|token|secret|authorization|password|passwd)\s*[:=]\s*["']?[^\s"',;]{8,}/gi,
];

export function withoutKeys(text: string, ...keys: readonly (string | null | undefined)[]): string {
  let out = text;
  for (const key of keys) {
    const k = key?.trim();
    if (k && k.length >= 6) out = out.split(k).join('[key]');
  }
  for (const shape of KEY_SHAPES) out = out.replace(shape, '[key]');
  return out;
}

/**
 * Paths on this computer taken out of a text: a Windows path (a folder name in it may have spaces,
 * so everything up to a colon, a quote or the line's end goes), \\server\share\…, /home/….
 */
export function withoutPaths(text: string): string {
  return text
    .replace(/(?<![\w])[A-Za-z]:[\\/][^:"'<>|\r\n]*/g, '[path]')
    .replace(/(?<![\w\\])\\{2,}[^\\\s"'<>|:]+\\[^:"'<>|\r\n]*/g, '[path]')
    .replace(/(?<![\w.:/])\/(?:Users|home|root|var|tmp|private|opt|etc|mnt|media|srv|Volumes)\/[^:"'<>|\r\n]*/g, '[path]')
    .slice(0, 400);
}

/**
 * Whether a listed model runs somewhere else: Ollama's cloud models ("gpt-oss:120b-cloud") are
 * listed by the daemon on this computer (and by its /v1 endpoint) but answered on ollama.com, so
 * what is sent leaves it.
 */
export function runsElsewhere(tag: { name: string; remote_host?: string; remote_model?: string }): boolean {
  return (
    (typeof tag.remote_host === 'string' && tag.remote_host.trim() !== '') ||
    (typeof tag.remote_model === 'string' && tag.remote_model.trim() !== '') ||
    /[-:]cloud$/i.test(tag.name)
  );
}

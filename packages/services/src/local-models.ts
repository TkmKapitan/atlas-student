/**
 * Keeping the models on this computer running.
 *
 * Reading photos, the coach and everything else that must not leave the computer run on Ollama.
 * Its tray app can quit on its own — on Windows it starts its server, then tries to install an
 * update over the files that server holds, fails, and exits — and then every one of those features
 * goes quiet without a word. So the core looks every few minutes and, when nothing answers on the
 * local address, starts Ollama's server itself: the server alone, which has no updater to trip on.
 *
 * Only Ollama's own executable, at the place its installer puts it, is ever started; nothing about
 * the command comes from outside. A server somewhere else (`OLLAMA_BASE_URL` pointing off this
 * computer) is someone else's to keep running.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const LOCAL = 'http://127.0.0.1:11434';

async function answers(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(3000) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Where Ollama's own installer puts it, or null when it is not there: under the account on Windows,
 * the app in /Applications on a Mac, the system's bin folders on Linux. Fixed places only — never a
 * search of the PATH, where anybody's program could answer to the name.
 */
export function ollamaExecutable(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const candidates =
    platform === 'win32'
      ? env.LOCALAPPDATA
        ? [join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe')]
        : []
      : platform === 'darwin'
        ? ['/Applications/Ollama.app/Contents/Resources/ollama', '/usr/local/bin/ollama', '/opt/homebrew/bin/ollama']
        : ['/usr/local/bin/ollama', '/usr/bin/ollama'];
  return candidates.find((exe) => existsSync(exe)) ?? null;
}

export async function keepLocalModelsUp(): Promise<string> {
  const configured = (process.env.OLLAMA_BASE_URL ?? LOCAL).replace(/\/$/, '');
  if (!/^http:\/\/(127\.0\.0\.1|localhost):11434$/.test(configured)) return 'The model server is not on this computer; nothing to do.';
  if (await answers(configured)) return 'Ollama is running.';
  const exe = ollamaExecutable();
  if (!exe) return 'Ollama is not running and is not installed where expected.';
  const child = spawn(...serveCommand(exe), { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => undefined);
  child.unref();
  return 'Ollama was not running — started its server.';
}

/**
 * How the server is started: inside a console that has no window at all.
 *
 * Started bare and detached, the server has no console, and Ollama starts a helper for every model
 * it loads (`llama-server`, a device probe) — each of which, finding no console to share, is given
 * a new one. Where the default terminal opens a window per console, each of those is a window that flashes
 * up and shuts, over whatever the student is doing, every time a model is loaded. `conhost
 * --headless` is a console with no window: the server and every helper it starts share it.
 */
export function serveCommand(exe: string, env: NodeJS.ProcessEnv = process.env): [string, string[]] {
  // Only Windows opens a console window for a program started without one.
  if (process.platform !== 'win32') return [exe, ['serve']];
  const conhost = join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'conhost.exe');
  return existsSync(conhost) ? [conhost, ['--headless', exe, 'serve']] : [exe, ['serve']];
}

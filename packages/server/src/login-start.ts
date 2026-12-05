/**
 * Starting ATLAS when the student signs in — on Windows, a Mac and Linux alike.
 *
 * Not for convenience alone. Syncing with the other computers, the phone reaching the desk, the
 * weekly copy: each happens only while the core runs, and a core that waits for somebody to open
 * a window is a core that is not running in the week it matters.
 *
 * Each system's own place for it, in the student's own account — nothing machine-wide, nothing
 * that needs an administrator:
 *
 *   - **Windows:** a value under HKCU\…\CurrentVersion\Run.
 *   - **Mac:** a LaunchAgent in ~/Library/LaunchAgents (the system lists it under Login Items).
 *   - **Linux:** a desktop entry in ~/.config/autostart (the freedesktop rule every desktop follows).
 *
 * What it starts is the installed window program with `--background`: it brings the core up the
 * way it always does (data folder, recovery password, the right port) and then leaves without a
 * window — or opens one, if the student asked for that. The program's path comes from the window
 * that started this core (ATLAS_SHELL_EXE); a core run from source has none, and says so.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { randomBytes } from 'node:crypto';

export type LoginStartMode = 'off' | 'background' | 'window';

export interface LoginStartView {
  /** False when this core was not started by the installed program (from source, in a test). */
  readonly available: boolean;
  readonly mode: LoginStartMode;
}

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_VALUE = 'ATLAS';
const AGENT = 'dev.atlas.desktop.login';

/** The installed window program, if this core was started by it — checked, not just believed. */
export function shellProgram(env: NodeJS.ProcessEnv = process.env): string | null {
  const exe = env.ATLAS_SHELL_EXE?.trim();
  if (!exe || !isAbsolute(exe) || !existsSync(exe)) return null;
  // Only the program itself: a name the packaging gives it, nothing a variable could point elsewhere.
  if (!/^(ATLAS|atlas)(\.exe)?$/.test(basename(exe))) return null;
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/["\r\n\u0000]/.test(exe)) return null;
  return exe;
}

const agentPath = (): string => join(homedir(), 'Library', 'LaunchAgents', `${AGENT}.plist`);
const desktopPath = (env: NodeJS.ProcessEnv): string => {
  const config = env.XDG_CONFIG_HOME?.trim();
  return join(config && isAbsolute(config) ? config : join(homedir(), '.config'), 'autostart', 'atlas.desktop');
};

/** Written whole, then renamed: a half-written entry is never what the next sign-in reads. */
function writeWhole(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${randomBytes(4).toString('hex')}.partial`;
  writeFileSync(partial, text, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  renameSync(partial, path);
}

const xml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A desktop entry's Exec quoting: in double quotes, with these four escaped. */
const execQuote = (text: string): string => `"${text.replace(/(["`$\\])/g, '\\$1')}"`;

function reg(args: string[]): string | null {
  try {
    return execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 10_000,
    });
  } catch {
    return null;
  }
}

/** What the entry runs: the program, and `--background` unless the window should open too. */
const commandFor = (exe: string, mode: LoginStartMode): string[] => (mode === 'window' ? [exe] : [exe, '--background']);

export function loginStart(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): LoginStartView {
  const exe = shellProgram(env);
  if (!exe) return { available: false, mode: 'off' };
  let text: string | null = null;
  try {
    if (platform === 'win32') {
      const out = reg(['query', RUN_KEY, '/v', RUN_VALUE]);
      text = out ? (/REG_SZ\s+(.+)$/m.exec(out)?.[1]?.trim() ?? null) : null;
    } else if (platform === 'darwin') {
      text = existsSync(agentPath()) ? readFileSync(agentPath(), 'utf8') : null;
    } else {
      text = existsSync(desktopPath(env)) ? readFileSync(desktopPath(env), 'utf8') : null;
    }
  } catch {
    text = null;
  }
  // Ours only if it starts this program; an entry left by an older install elsewhere is "off".
  const written = platform === 'darwin' ? xml(exe) : platform === 'win32' ? exe : execQuote(exe);
  if (!text || !text.includes(written)) return { available: true, mode: 'off' };
  return { available: true, mode: text.includes('--background') ? 'background' : 'window' };
}

export function setLoginStart(mode: LoginStartMode, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): LoginStartView {
  const exe = shellProgram(env);
  if (!exe) return { available: false, mode: 'off' };
  const command = commandFor(exe, mode);

  if (platform === 'win32') {
    if (mode === 'off') reg(['delete', RUN_KEY, '/v', RUN_VALUE, '/f']);
    else reg(['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', [`"${exe}"`, ...command.slice(1)].join(' '), '/f']);
  } else if (platform === 'darwin') {
    if (mode === 'off') rmSync(agentPath(), { force: true });
    else {
      writeWhole(
        agentPath(),
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
          '<plist version="1.0">',
          '<dict>',
          `  <key>Label</key><string>${AGENT}</string>`,
          '  <key>ProgramArguments</key>',
          '  <array>',
          ...command.map((part) => `    <string>${xml(part)}</string>`),
          '  </array>',
          '  <key>RunAtLoad</key><true/>',
          '  <key>ProcessType</key><string>Interactive</string>',
          '</dict>',
          '</plist>',
          '',
        ].join('\n'),
      );
    }
  } else {
    if (mode === 'off') rmSync(desktopPath(env), { force: true });
    else {
      writeWhole(
        desktopPath(env),
        [
          '[Desktop Entry]',
          'Type=Application',
          'Name=ATLAS',
          'Comment=Starts ATLAS when you sign in',
          `Exec=${command.map(execQuote).join(' ')}`,
          'Terminal=false',
          'NoDisplay=true',
          'X-GNOME-Autostart-enabled=true',
          '',
        ].join('\n'),
      );
    }
  }
  return loginStart(env, platform);
}

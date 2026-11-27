/**
 * `pnpm app:install` — put ATLAS in the Start menu.
 *
 * A window you can only open by typing a command in a terminal is not really an application, and
 * the point of the shell is that ATLAS stops being something you have to remember how to launch.
 * So: a shortcut with the icon, in the Start menu, and optionally on the desktop.
 *
 * It launches Electron directly rather than going through pnpm, for two reasons. A shortcut that
 * runs a package manager opens a console window and keeps it open for as long as the application
 * lives, which is a black rectangle in the taskbar next to the real one. And it adds a process
 * whose only job is to start another process — one more thing to fail on a morning when the
 * network is slow and pnpm decides to check something.
 *
 *   pnpm app:install          Start menu, and ask about the desktop
 *   pnpm app:install --desktop    both, no question
 *   pnpm app:install --off        remove them again
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, '..', '..', '..');
const SHELL_DIR = resolve(here, '..');
const ICON = join(SHELL_DIR, 'assets', 'atlas.ico');

const NAME = 'ATLAS';

const args = process.argv.slice(2);
const remove = args.includes('--off');
const alsoDesktop = args.includes('--desktop');

if (process.platform !== 'win32') {
  console.error(
    '\n  This writes Windows shortcuts. Elsewhere, point your launcher at:\n' +
      `    electron ${SHELL_DIR}\n`,
  );
  process.exit(1);
}

/**
 * Run PowerShell and believe what the script says rather than what the exit code says.
 *
 * `powershell -Command` exits 0 even when the cmdlet inside it failed — the lesson from the
 * autostart work, where a scheduled task that was never registered was reported as created.
 *
 * @param {string} script
 * @returns {{ ok: boolean, message: string }}
 */
function powershell(script) {
  const wrapped = `try { ${script}; Write-Output 'ATLAS-OK' } catch { Write-Output "ATLAS-FAILED: $($_.Exception.Message)" }`;
  try {
    // By full path: a bare name is looked for in the current directory first on Windows.
    const out = execFileSync(`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', wrapped], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const failure = out.split('\n').find((line) => line.includes('ATLAS-FAILED'));
    if (failure) return { ok: false, message: failure.replace('ATLAS-FAILED:', '').trim() };
    return { ok: out.includes('ATLAS-OK'), message: out.trim() };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error),
    };
  }
}

/** Single quotes are PowerShell's literal string; the only escape needed is a doubled quote.
 * @param {string} value @returns {string} */
const ps = (value) => `'${value.replace(/'/g, "''")}'`;

/** @param {'Programs' | 'Desktop'} folder @returns {string} */
function specialFolder(folder) {
  const result = powershell(`Write-Output ([Environment]::GetFolderPath(${ps(folder)}))`);
  const line = result.message.split('\n').find((l) => l.trim().length > 0 && !l.includes('ATLAS-'));
  return (line ?? '').trim();
}

/**
 * Where Electron actually is.
 *
 * pnpm puts the real binary under `.pnpm` and links it into `node_modules/.bin`, and a `.lnk`
 * cannot point at a shell script — so the executable itself is what the shortcut needs.
 *
 * @returns {string | null}
 */
function findElectron() {
  const candidates = [
    join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe'),
    join(SHELL_DIR, 'node_modules', 'electron', 'dist', 'electron.exe'),
  ];
  return candidates.find((path) => existsSync(path)) ?? null;
}

/** @param {string} folder @param {string} target @returns {{ ok: boolean, message: string, path: string }} */
function writeShortcut(folder, target) {
  const path = join(folder, `${NAME}.lnk`);
  const script = [
    '$shell = New-Object -ComObject WScript.Shell',
    `$link = $shell.CreateShortcut(${ps(path)})`,
    `$link.TargetPath = ${ps(target)}`,
    `$link.Arguments = ${ps(`"${SHELL_DIR}"`)}`,
    `$link.WorkingDirectory = ${ps(REPO)}`,
    `$link.IconLocation = ${ps(ICON)}`,
    `$link.Description = 'ATLAS — your academic system'`,
    '$link.Save()',
  ].join('; ');
  return { ...powershell(script), path };
}

/** @param {string} folder @returns {boolean} */
function removeShortcut(folder) {
  const path = join(folder, `${NAME}.lnk`);
  if (!existsSync(path)) return false;
  return powershell(`Remove-Item -LiteralPath ${ps(path)} -Force -ErrorAction Stop`).ok;
}

// --- do it ------------------------------------------------------------------------

console.log('');

const programs = specialFolder('Programs');
const desktop = specialFolder('Desktop');

if (remove) {
  const gone = [programs, desktop].filter((folder) => folder && removeShortcut(folder));
  console.log(
    gone.length > 0
      ? `  Removed   ${gone.length} shortcut${gone.length === 1 ? '' : 's'}. ATLAS still runs; "pnpm app" opens it.`
      : '  Nothing   there was no shortcut to remove.',
  );
  console.log('');
  process.exit(0);
}

const electron = findElectron();
if (!electron) {
  console.error('  Electron is not installed. Run "pnpm install" first.\n');
  process.exit(1);
}
if (!existsSync(ICON)) {
  console.error('  The icon is missing. Run "pnpm --filter @atlas/shell icon" first.\n');
  process.exit(1);
}
if (!programs) {
  console.error('  Could not find the Start menu folder.\n');
  process.exit(1);
}

const made = [writeShortcut(programs, electron)];
if (alsoDesktop && desktop) made.push(writeShortcut(desktop, electron));

const failed = made.filter((result) => !result.ok);
for (const result of made.filter((r) => r.ok)) console.log(`  Created   ${result.path}`);
for (const result of failed) console.error(`  Failed    ${result.path}: ${result.message}`);

if (failed.length === 0) {
  console.log('');
  console.log('  Search for "ATLAS" in the Start menu, or pin it to the taskbar.');
  console.log('  The window connects to the core that already runs in the background; if it is');
  console.log('  not running, it starts it.');
  if (!alsoDesktop) console.log('\n  Add a desktop shortcut too with: pnpm app:install --desktop');
  console.log('  Remove them with: pnpm app:install --off');
}
console.log('');
process.exit(failed.length === 0 ? 0 : 1);

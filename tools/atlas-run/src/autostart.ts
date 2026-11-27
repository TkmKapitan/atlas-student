/**
 * `pnpm autostart` — start ATLAS when this account logs in, and stop having to remember.
 *
 * The point is not convenience. A backup that depends on somebody opening a terminal is a backup
 * that stops happening in the week it matters, and a phone that can only reach the desk when
 * somebody started the desk is a phone showing yesterday's plan.
 *
 * Two mechanisms, tried in that order, because the better one is not always allowed:
 *
 *   **A scheduled task.** It can start late if the machine was busy, restart itself if the
 *   process dies, and be listed and removed by name. It needs the right to register tasks, which
 *   a standard Windows account does not always have.
 *
 *   **The Startup folder.** No privileges at all. A `.vbs` stub launches Node with the window
 *   hidden, which is what makes it a background service rather than a console somebody closes by
 *   accident. `wscript.exe` is deprecated but present; if it ever goes, a `.cmd` is written
 *   instead and the only difference is a visible window.
 *
 * Whichever is used is reported, along with what it will run — an autostart nobody can see the
 * shape of is one nobody can turn off.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TASK = 'ATLAS';
const STUB = 'ATLAS-autostart';

const args = process.argv.slice(2);
const off = args.includes('--off');
const bind = args.includes('--local') ? '127.0.0.1' : '0.0.0.0';
/** Open the ATLAS window too, once the core answers — unless told not to. */
const withWindow = !args.includes('--no-window');

const here = fileURLToPath(import.meta.url);
const entry = resolve(here, '../cli.ts');
const repo = resolve(here, '../../../..');
const node = process.execPath;
const electron = resolve(repo, 'apps', 'shell', 'node_modules', 'electron', 'dist', 'electron.exe');
const shellApp = resolve(repo, 'apps', 'shell');

if (process.platform !== 'win32') {
  console.error(
    '\n  This registers a Windows startup entry. On another system, use its own service\n' +
      '  manager to run: node tools/atlas-run/src/cli.ts\n',
  );
  process.exit(1);
}

/**
 * Run PowerShell and find out what actually happened.
 *
 * `powershell -Command` exits 0 even when the cmdlet inside it failed, so the exit code is not
 * evidence of anything. The script says OK or FAILED itself, and that is what is believed —
 * a lesson learned by registering a task that was never registered and reporting success.
 */
function powershell(script: string): { ok: boolean; message: string } {
  const wrapped = `try { ${script}; Write-Output 'ATLAS-OK' } catch { Write-Output "ATLAS-FAILED: $($_.Exception.Message)" }`;
  try {
    // By full path: a bare name is looked for in the current directory first on Windows.
    const out = execFileSync(`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', wrapped], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const failure = out.split('\n').find((line) => line.includes('ATLAS-FAILED'));
    if (failure) return { ok: false, message: failure.replace('ATLAS-FAILED:', '').trim() };
    return { ok: out.includes('ATLAS-OK'), message: out.trim() };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e) };
  }
}

/** Single quotes are PowerShell's literal string; the only escape needed is a doubled quote. */
const ps = (value: string): string => `'${value.replace(/'/g, "''")}'`;

function startupDir(): string {
  const result = powershell("Write-Output ([Environment]::GetFolderPath('Startup'))");
  const line = result.message.split('\n').find((l) => l.trim().length > 0 && !l.includes('ATLAS-'));
  return (line ?? '').trim();
}

const stubPaths = (dir: string): string[] => [join(dir, `${STUB}.vbs`), join(dir, `${STUB}.cmd`)];

console.log('');

// --- removing ----------------------------------------------------------------

if (off) {
  const task = powershell(`Unregister-ScheduledTask -TaskName ${ps(TASK)} -Confirm:$false -ErrorAction Stop`);
  const dir = startupDir();
  const removed = stubPaths(dir).filter((path) => existsSync(path));
  for (const path of removed) rmSync(path, { force: true });

  if (task.ok || removed.length > 0) {
    console.log('  Removed   ATLAS will no longer start on its own. Start it with "pnpm start".');
  } else {
    console.log('  Nothing   there was no startup entry to remove.');
  }
  console.log('');
  process.exit(0);
}

// --- a scheduled task, if this account is allowed one -------------------------

const taskScript = [
  `$action = New-ScheduledTaskAction -Execute ${ps(node)} -Argument ${ps(`"${entry}" --bind ${bind}`)} -WorkingDirectory ${ps(repo)}`,
  '$trigger = New-ScheduledTaskTrigger -AtLogOn',
  // A minute's grace so the network is up before the first pull is attempted.
  "$trigger.Delay = 'PT1M'",
  `$principal = New-ScheduledTaskPrincipal -UserId ${ps(`${process.env.USERDOMAIN ?? '.'}\\${process.env.USERNAME ?? ''}`)} -LogonType S4U -RunLevel Limited`,
  '$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval ([TimeSpan]::FromMinutes(5))',
  `Register-ScheduledTask -TaskName ${ps(TASK)} -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Starts ATLAS at logon: pulls the backup, serves the app, keeps pushing.' -Force -ErrorAction Stop | Out-Null`,
].join('; ');

const task = powershell(taskScript);

function report(how: string, where: string): void {
  console.log(`  ATLAS will start when you log in`);
  console.log('');
  console.log(`    How         ${how}`);
  console.log(`    Where       ${where}`);
  console.log(`    Runs        ${node}`);
  console.log(`    With        ${entry} --bind ${bind}`);
  console.log(`    In          ${repo}`);
  if (withWindow) console.log('    Then        the ATLAS window opens as soon as the core answers (--no-window to skip)');
  console.log('');
  console.log(`    The phone needs this machine's own address on the network, not 127.0.0.1.`);
  console.log('    Turn it off again with "pnpm autostart --off".');
  console.log('');
}

if (task.ok) {
  report('a scheduled task at logon', `Task Scheduler → ${TASK}`);
  process.exit(0);
}

// --- otherwise the Startup folder, which needs no permission ------------------

const dir = startupDir();
if (!dir || !existsSync(dir)) {
  console.error('  Could not register a task, and could not find the Startup folder either.');
  console.error(`  The task manager said: ${task.message}`);
  console.error('');
  console.error('  Start ATLAS by hand with "pnpm start", or put a shortcut to it in the folder');
  console.error('  that opens with Win+R → shell:startup.');
  console.error('');
  process.exit(1);
}

const hidden = existsSync('C:/Windows/System32/wscript.exe');
const [vbs, cmd] = stubPaths(dir);
for (const path of stubPaths(dir)) rmSync(path, { force: true });

if (hidden && vbs) {
  /*
   * Hidden, and not waited for.
   *
   * The `0` is what keeps a console window from appearing at every logon, and `False` is what
   * stops the logon from waiting for a server that is meant to run all day.
   */
  writeFileSync(
    vbs,
    [
      "' Starts ATLAS in the background at logon. Written by: pnpm autostart",
      "' Remove it with: pnpm autostart --off",
      'Set shell = CreateObject("WScript.Shell")',
      `shell.CurrentDirectory = "${repo}"`,
      `shell.Run """${node}"" ""${entry}"" --bind ${bind}", 0, False`,
      ...(withWindow && existsSync(electron)
        ? [
            '',
            "' Then the window, as soon as the core answers (it pulls the backup first; up to three minutes).",
            "' Waiting here rather than letting the window start a second core of its own.",
            'Dim http, up, i',
            'up = False',
            'For i = 1 To 90',
            '  WScript.Sleep 2000',
            '  On Error Resume Next',
            '  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")',
            '  http.setTimeouts 1000, 1000, 1000, 1000',
            '  http.Open "GET", "http://127.0.0.1:4317/api/session", False',
            '  http.Send',
            '  If Err.Number = 0 Then',
            '    If http.Status = 200 Then up = True',
            '  End If',
            '  Err.Clear',
            '  On Error GoTo 0',
            '  If up Then Exit For',
            'Next',
            `If up Then shell.Run """${electron}"" ""${shellApp}""", 1, False`,
          ]
        : []),
      '',
    ].join('\r\n'),
    'utf8',
  );
  report('a hidden launcher in the Startup folder', vbs);
} else if (cmd) {
  writeFileSync(
    cmd,
    [
      '@echo off',
      'rem Starts ATLAS at logon. Written by: pnpm autostart',
      'rem Remove it with: pnpm autostart --off',
      `cd /d "${repo}"`,
      `start "" /min "${node}" "${entry}" --bind ${bind}`,
      '',
    ].join('\r\n'),
    'utf8',
  );
  report('a minimised launcher in the Startup folder', cmd);
}

console.log(`    (A scheduled task was refused: ${task.message})`);
console.log('');

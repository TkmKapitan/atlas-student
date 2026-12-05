/**
 * ATLAS as an application.
 *
 * Until now the desktop client was a page you had to remember the address of. Everything worked —
 * the core starts itself at logon, the phone can reach it — but using it meant opening a browser
 * and typing `localhost:4317`, which is the difference between a system you use every morning and
 * one you use when you remember it exists.
 *
 * This is the window around it, and it is deliberately thin: no renderer code of its own, no
 * preload, no IPC channel. The page it shows is the same page the browser was showing, talking to
 * the same local HTTP API. A shell that started injecting privileged functions into the page would
 * be handing the renderer capabilities the browser version never had, and then the two clients
 * would quietly stop being the same client.
 *
 * What it does add is worth having, and each part is here for a reason rather than for polish:
 *
 *   **It refuses to navigate anywhere else.** A note can contain a link, and a chromeless window
 *   that follows one to an arbitrary site still looks exactly like ATLAS — no address bar to
 *   disagree with it. So the only origin this window will ever load is the local core; anything
 *   else opens in the real browser, where the address bar can be read.
 *
 *   **It starts the core if the core is not running.** Normally it already is, from the logon
 *   entry. When it is not, an application that says "nothing is running, go and type a command"
 *   is an application that has failed at the one thing it exists for.
 *
 *   **It remembers where it was.** A window that opens in the middle of the screen at a default
 *   size every morning is one somebody drags every morning.
 *
 *   **It opens a friend's share file.** Setup registers `.atlas` for this account, so a file
 *   double-clicked in Explorer (or opened from WhatsApp on the desktop) starts ATLAS with its path,
 *   or reaches the ATLAS already open. The window reads it and hands it to the core exactly as the
 *   page would upload it; the page is told only the id the core gave it, in its address, and asks
 *   the core for the rest. Nothing is added until the student says so on the page.
 *
 * The renderer runs sandboxed with no Node integration and no preload, which is the browser's own
 * security posture rather than a weakened version of it. The one exception is a small window of
 * the shell's own (`unlock.html`), shown only when the data folder is locked to another computer:
 * it asks for the recovery password through a single channel and never shows the ATLAS page.
 */

import { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, session, shell } from 'electron';
import { spawn, execFileSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { coreBinding, externalTarget, isSameApp } from './policy.js';

const here = dirname(fileURLToPath(import.meta.url));

/** The window's own words follow the computer's language: Turkish on a Turkish Windows, else English. */
const turkish = () => {
  try {
    return app.getLocale().toLowerCase().startsWith('tr');
  } catch {
    return false;
  }
};
/**
 * @param {string} en
 * @param {string} tr
 */
const say = (en, tr) => (turkish() ? tr : en);

/** The repository root: `apps/shell/src` → three levels up. Meaningless once installed. */
const REPO = resolve(here, '..', '..', '..');

/**
 * Installed by Setup.exe or unpacked from the zip, there is no repository: the core is one bundled
 * file beside a Node runtime of its own, and the pages it serves are in the resources folder too.
 * `tools/package/build.mjs` is what puts them there.
 */
const INSTALLED = app.isPackaged;

const PORT = Number(process.env.ATLAS_PORT ?? 4317);

/**
 * Loopback, always — never the LAN address the phone uses.
 *
 * The core may be bound to `0.0.0.0` so a phone can reach it, but this window is on the machine
 * itself and has no reason to take the long way round. It also makes the origin check exact:
 * one address, not a family of them.
 */
const ORIGIN = `http://127.0.0.1:${PORT}`;

/**
 * What a core started *by this window* binds to — a different question from where this window
 * connects, and one a drill had to teach. The reasoning is in `policy.js`, where it is tested.
 */
const BIND = coreBinding(process.env);

/** How long to wait for a core that is still starting: it opens a database and pulls a backup. */
const START_TIMEOUT_MS = 40_000;

// --- is the core there? ---------------------------------------------------------

/**
 * A cheap, credential-free endpoint. Answering it is the definition of "the core is up".
 *
 * @param {number} timeoutMs
 */
async function coreState(timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${ORIGIN}/api/session`, { signal: controller.signal });
    if (!response.ok) return 'down';
    if (!INSTALLED) return 'up';
    // Installed, the window shows only the installed core: a copy of ATLAS run from its source
    // code on the same port is somebody else's data folder.
    const session = await response.json().catch(() => null);
    return session?.installed === true ? 'up' : 'foreign';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

/** @param {number} [timeoutMs] */
const coreIsUp = async (timeoutMs) => (await coreState(timeoutMs)) === 'up';

/**
 * Whether the process with this id is an installed ATLAS core (by its own name, `atlas-core`), so
 * a number read from a port is never enough to stop some other program.
 *
 * @param {number} pid
 */
function isCoreProcess(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe'),
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
      );
      return /^"atlas-core\.exe"/i.test(out.trim());
    }
    const out = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 10_000 }).trim();
    return basename(out) === 'atlas-core';
  } catch {
    return false;
  }
}

/**
 * A core still running from the version before this one, stopped so this version's starts.
 *
 * The core outlives the window, so an update can leave the old one answering. Setup on Windows
 * stops it by name; a Mac's drag into Applications and a Linux package do not, and a window would
 * then show the new pages over an old core. It is asked to stop the way a log-out asks (SIGTERM:
 * it closes the database cleanly), and only when it says it is an installed core of another
 * version and its process is called what an ATLAS core is called.
 */
async function retireOlderCore() {
  /** @type {{ installed?: unknown; version?: unknown; pid?: unknown } | null} */
  let session = null;
  try {
    const response = await fetch(`${ORIGIN}/api/session`, { signal: AbortSignal.timeout(1500) });
    session = response.ok ? await response.json() : null;
  } catch {
    return;
  }
  if (!session || session.installed !== true || typeof session.version !== 'string' || session.version === app.getVersion()) return;
  const pid = Number(session.pid);
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || !isCoreProcess(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && (await coreState(800)) !== 'down') await new Promise((done) => setTimeout(done, 300));
}

/**
 * Where Node is.
 *
 * `process.execPath` inside Electron is Electron, not Node, so it cannot be used to run the
 * launcher — and the launcher is a TypeScript file that the installed Node runs directly, which
 * is how everything else in this repository is started. Hence an actual lookup.
 */
function findNode() {
  const declared = process.env.ATLAS_NODE;
  if (declared && existsSync(declared)) return declared;

  try {
    const command = process.platform === 'win32' ? 'where' : 'which';
    const found = execFileSync(command, ['node'], { encoding: 'utf8', windowsHide: true })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && existsSync(line));
    if (found) return found;
  } catch {
    // Not on the PATH. Fall through to the honest failure below.
  }
  return null;
}

/**
 * Start the core and wait for it to answer.
 *
 * Detached and unreferenced on purpose: the core outlives this window. Closing the application
 * must not stop the thing the phone talks to, and must not stop the backup that pushes on a
 * timer — a student who shuts a window has not asked for either.
 */
function coreCommand() {
  if (INSTALLED) {
    const res = process.resourcesPath;
    return {
      data: join(res, 'core', 'atlas-data.mjs'),
      // Its own name, so an installer can stop exactly this process and no other Node.
      node: join(res, 'runtime', process.platform === 'win32' ? 'atlas-core.exe' : 'atlas-core'),
      entry: join(res, 'core', 'atlas-core.mjs'),
      cwd: join(res, 'core'),
      env: {
        ATLAS_PACKAGED: '1',
        // So the core can register this program to start at sign-in (login-start.ts).
        ATLAS_SHELL_EXE: process.execPath,
        ATLAS_CLIENT_DIR: join(res, 'ui', 'desktop'),
        ATLAS_PHONE_DIR: join(res, 'ui', 'phone'),
      },
    };
  }
  return { data: null, node: findNode(), entry: join(REPO, 'tools', 'atlas-run', 'src', 'cli.ts'), cwd: REPO, env: {} };
}

/** What the installed core last said, kept so a failure to start can be explained. */
const coreLog = () => join(app.getPath('userData'), 'core.log');

async function startCore() {
  const { node, entry, cwd, env } = coreCommand();

  if (!node || !existsSync(node) || !existsSync(entry)) return false;

  // Installed, its output goes to a file in the window's own folder: when it will not start, that
  // is the only place the reason exists. From source, the terminal it was started from has it.
  let out = null;
  if (INSTALLED) {
    try {
      mkdirSync(dirname(coreLog()), { recursive: true });
      out = openSync(coreLog(), 'w');
    } catch {
      out = null;
    }
  }
  const child = spawn(node, [entry], {
    cwd,
    detached: true,
    stdio: out === null ? 'ignore' : ['ignore', out, out],
    windowsHide: true,
    env: { ...process.env, ...env, ATLAS_BIND: BIND },
  });
  child.unref();
  if (out !== null) closeSync(out);
  // A core that refuses to start exits at once; there is no point waiting out the timeout.
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 700));
    if (await coreIsUp()) return true;
    if (exited) return false;
  }
  return false;
}

// --- when the installed core will not start ----------------------------------------

/** The reason the core gave, from the end of its log: the lines after "could not start". */
function startFailure() {
  try {
    const text = readFileSync(coreLog(), 'utf8');
    const at = text.lastIndexOf('could not start');
    // No such line: the core did not refuse to start (it hung, or lost its port) — nothing to say.
    if (at < 0) return '';
    const tail = text.slice(at + 'could not start'.length).trim();
    // The core's message is written for a terminal: the sentences that say what happened stay,
    // the ones that name commands to run (there is no terminal here) and long folder lists go.
    return tail
      .replace(/\s+/g, ' ')
      .split(/(?<=\.)\s+/)
      .filter((s) => !/\brun\b|pnpm|ATLAS_ALLOW_EMPTY|backup\(s\) found/i.test(s))
      .slice(0, 3)
      .join(' ');
  } catch {
    return '';
  }
}

/**
 * The data tool, run with the installed runtime. Returns its standard output, or null.
 *
 * @param {string[]} args
 */
function dataTool(args) {
  const { node, data, cwd, env } = coreCommand();
  if (!node || !data || !existsSync(node) || !existsSync(data)) return null;
  try {
    return execFileSync(node, [data, ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120_000,
      env: { ...process.env, ...env },
    });
  } catch {
    return null;
  }
}

/**
 * The core would not start. If the data tool finds a backup, say what went wrong and offer the
 * newest one — restoring keeps a copy of the current database first, so it can itself be undone.
 * Resolves to true when a backup was restored and starting again is worth trying.
 */
async function offerRestore() {
  const reason = startFailure();
  let info = null;
  try {
    info = JSON.parse(dataTool(['info', '--json']) ?? 'null');
  } catch {
    info = null;
  }
  const newest = info?.backups?.[0];
  if (!newest || typeof newest.path !== 'string') return false;
  // Only when what the core said is about its data: a core that hung or lost its port is not a
  // broken database, and offering to replace one would be the wrong advice.
  if (!reason || !/data|database|missing|corrupt|backup|schema|migration/i.test(reason)) return false;

  const when = String(newest.createdAt ?? '').replace('T', ' ').slice(0, 16);
  const choice = await dialog.showMessageBox({
    type: 'warning',
    title: 'ATLAS',
    message: say('ATLAS could not open its data.', 'ATLAS verilerini açamadı.'),
    detail:
      (reason ? `${reason}\n\n` : '') +
      say(
        `The newest backup is from ${when} (${newest.eventHead} changes). Restoring it keeps a copy of ` +
          'the current database first, so this can be undone.',
        `En yeni yedek ${when} tarihli (${newest.eventHead} değişiklik). Geri yüklemek önce mevcut veritabanının ` +
          'bir kopyasını saklar; yani bu işlem geri alınabilir.',
      ),
    buttons: [say('Restore this backup', 'Bu yedeği geri yükle'), say('Not now', 'Şimdi değil')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (choice.response !== 0) return false;

  const restored = dataTool(['restore', newest.path]);
  if (restored === null) {
    await dialog.showMessageBox({ type: 'error', title: 'ATLAS', message: say('The backup could not be restored.', 'Yedek geri yüklenemedi.'), buttons: [say('OK', 'Tamam')] });
    return false;
  }
  return true;
}

// --- a data folder locked to another computer ---------------------------------------

/** Whether the data folder opens on this computer: `{ state, recovery }` from the data tool, or null. */
function lockState() {
  try {
    const parsed = JSON.parse(dataTool(['lock-state']) ?? 'null');
    return parsed && typeof parsed.state === 'string' ? /** @type {{ state: string; recovery: boolean }} */ (parsed) : null;
  } catch {
    return null;
  }
}

/**
 * The data tool with a secret on standard input — never in its arguments, where any process on the
 * computer could read it. Resolves with the tool's one-line JSON answer, or null.
 *
 * @param {string[]} args
 * @param {string} secret
 * @returns {Promise<{ ok?: boolean; kind?: string } | null>}
 */
function dataToolSecret(args, secret) {
  const { node, data, cwd, env } = coreCommand();
  if (!node || !data || !existsSync(node) || !existsSync(data)) return Promise.resolve(null);
  return new Promise((done) => {
    const child = spawn(node, [data, ...args], { cwd, windowsHide: true, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
      if (out.length > 10_000) child.kill();
    });
    child.on('error', () => {
      clearTimeout(timer);
      done(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        done(JSON.parse(out.trim().split('\n').pop() ?? 'null'));
      } catch {
        done(null);
      }
    });
    child.stdin.end(`${secret}\n`);
  });
}

/**
 * The folder was locked on another computer (or by another Windows user): ask for the recovery
 * password in a small window of the shell's own, and hold the key for this user once it opens.
 * Resolves to true when the folder is unlocked and starting the core again is worth trying.
 *
 * @param {boolean} recovery whether the folder has a recovery copy of its key at all
 * @returns {Promise<boolean>}
 */
async function unlockFolder(recovery) {
  if (!recovery) {
    await dialog.showMessageBox({
      type: 'warning',
      title: 'ATLAS',
      message: say('This data folder is locked to another computer.', 'Bu veri klasörü başka bir bilgisayara kilitli.'),
      detail: say(
        'It has no recovery password, so it cannot be opened here. Open ATLAS on the computer it was made on, ' +
          'or bring your data with an exported copy (Data page → Export), imported in the setup wizard.',
        'Kurtarma parolası olmadığı için burada açılamaz. ATLAS’ı klasörün oluşturulduğu bilgisayarda aç ya da ' +
          'verilerini dışa aktarılmış bir kopyayla getir (Veri ekranı → Dışa aktar) ve kurulum sihirbazında içe aktar.',
      ),
      buttons: [say('OK', 'Tamam')],
      noLink: true,
    });
    return false;
  }

  const page = pathToFileURL(join(here, 'unlock.html')).href;
  return new Promise((resolveUnlock) => {
    let tries = 0;
    let settled = false;
    const win = new BrowserWindow({
      width: 500,
      height: 340,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'ATLAS',
      icon: join(here, '..', 'assets', 'atlas.png'),
      backgroundColor: ground(),
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: join(here, 'unlock-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    win.setMenu(null);
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    /** @param {boolean} value */
    const finish = (value) => {
      if (settled) return;
      settled = true;
      ipcMain.removeHandler('atlas-unlock');
      ipcMain.removeAllListeners('atlas-unlock-cancel');
      if (!win.isDestroyed()) win.close();
      resolveUnlock(value);
    };

    ipcMain.handle('atlas-unlock', async (event, password) => {
      // Only this window's own page may ask.
      if (event.sender !== win.webContents || !event.senderFrame || !event.senderFrame.url.startsWith(page)) return null;
      if (typeof password !== 'string' || password.length === 0 || password.length > 1024) {
        return { ok: false, message: say('Type the recovery password.', 'Kurtarma parolasını yaz.') };
      }
      tries++;
      const answer = await dataToolSecret(['unlock'], password);
      if (answer?.ok) {
        setTimeout(() => finish(true), 700);
        return { ok: true, message: say('Unlocked. ATLAS is starting…', 'Kilit açıldı. ATLAS başlıyor…') };
      }
      if (tries >= 5) {
        setTimeout(() => finish(false), 1800);
        return { ok: false, message: say('Five tries did not open it. Try again later.', 'Beş denemede açılmadı. Daha sonra yeniden dene.') };
      }
      return {
        ok: false,
        message:
          answer?.kind === 'forbidden'
            ? say('That recovery password does not open this folder.', 'Bu kurtarma parolası bu klasörü açmıyor.')
            : say('The folder could not be unlocked.', 'Klasörün kilidi açılamadı.'),
      };
    });
    ipcMain.on('atlas-unlock-cancel', (event) => {
      if (event.sender === win.webContents) finish(false);
    });
    win.on('closed', () => finish(false));
    win.once('ready-to-show', () => win.show());
    void win.loadURL(`${page}?lang=${turkish() ? 'tr' : 'en'}`);
  });
}

// --- a copy in a folder others can change -------------------------------------------

/**
 * Whether anyone besides this account, SYSTEM and the administrators may change the installed
 * files. The installer locks its folder; an unzipped copy straight on C:\ or on a second drive inherits
 * "every signed-in account may change this" — and then another account could change the core this
 * student runs. Read by SID, so it holds on a Windows in any language.
 *
 * @param {string} dir
 */
function othersCanChange(dir) {
  if (process.platform !== 'win32') return othersCanChangeUnix(dir);
  // Rules read as SIDs (no name lookups, which can fail or hang); any right that writes, deletes or
  // changes permissions or owner counts; the owner counts too (an owner can always change the
  // permissions). Trusted: this account, SYSTEM, Administrators, CREATOR OWNER, TrustedInstaller.
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    "$ok = @($me, 'S-1-5-18', 'S-1-5-32-544', 'S-1-3-0', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')",
    '$a = Get-Acl -LiteralPath $env:ATLAS_ACL_DIR',
    '$sid = [Security.Principal.SecurityIdentifier]',
    '$owner = $a.GetOwner($sid).Value',
    'if ($ok -notcontains $owner) { "owner $owner" }',
    '$a.GetAccessRules($true, $true, $sid) | Where-Object { $_.AccessControlType -eq "Allow" -and ([int64]$_.FileSystemRights -band 0x500D0156) -and ($ok -notcontains $_.IdentityReference.Value) } | ForEach-Object { $_.IdentityReference.Value }',
    '"checked"',
  ].join('; ');
  try {
    const out = execFileSync(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 15_000, env: { ...process.env, ATLAS_ACL_DIR: dir } },
    ).trim();
    // Only a check that ran to its end and found no one else says "no".
    return out !== 'checked';
  } catch {
    // A check that could not run is not a reason to say the folder is safe.
    return true;
  }
}

/**
 * The same question on a Mac or Linux: the folder and every folder above it must belong to this
 * user or to root, and none may be writable by everyone (a sticky folder like /tmp still lets
 * anyone add a folder there, so it counts too) or by a group other than the administrators' (a
 * Mac's /Applications is writable by "admin", who can change anything on the computer anyway).
 * Above the program too, because a folder that can be renamed away can be replaced.
 *
 * @param {string} dir
 */
function othersCanChangeUnix(dir) {
  const me = typeof process.getuid === 'function' ? process.getuid() : -1;
  const adminGroup = (gid) => gid === 0 || (process.platform === 'darwin' && gid === 80);
  let at = resolve(dir);
  for (;;) {
    try {
      const st = statSync(at);
      if (st.uid !== me && st.uid !== 0) return true;
      if ((st.mode & 0o002) !== 0) return true;
      if ((st.mode & 0o020) !== 0 && !adminGroup(st.gid)) return true;
    } catch {
      return true;
    }
    const up = dirname(at);
    if (up === at) return false;
    at = up;
  }
}

// --- where the window was last time ----------------------------------------------

const boundsFile = () => join(app.getPath('userData'), 'window.json');

/** @returns {{ x?: number, y?: number, width: number, height: number, maximised?: boolean } | null} */
function rememberedBounds() {
  try {
    const saved = JSON.parse(readFileSync(boundsFile(), 'utf8'));
    if (!Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return null;
    return saved;
  } catch {
    // No file, or a file written by something else. A default window is not worth an error.
    return null;
  }
}

/** @param {import('electron').BrowserWindow} win */
function rememberBounds(win) {
  try {
    const bounds = win.getNormalBounds();
    mkdirSync(dirname(boundsFile()), { recursive: true });
    writeFileSync(
      boundsFile(),
      JSON.stringify({ ...bounds, maximised: win.isMaximized() }, null, 2),
      'utf8',
    );
  } catch {
    // Read-only profile, or a disk that is full. Losing the window position is not worth a dialog.
  }
}

// --- the window --------------------------------------------------------------------

/**
 * Everything that is not this application, handed to the real browser.
 *
 * The decision of what may be handed over lives in `policy.js`, where it is tested; this is
 * only the part that needs Electron.
 *
 * @param {string} url
 */
function openOutside(url) {
  const target = externalTarget(url);
  if (target !== null) void shell.openExternal(target);
}

/** @param {string} url */
const isThisApp = (url) => isSameApp(url, ORIGIN);

/**
 * The interface's own background, so opening a window is not a flash of the wrong colour before
 * the page has painted. The page follows Windows' light or dark setting unless the student chose
 * otherwise, so that setting is the best guess here.
 */
const ground = () => (nativeTheme.shouldUseDarkColors ? '#0b0d12' : '#f4f5fa');

function createWindow() {
  const saved = rememberedBounds();

  const win = new BrowserWindow({
    width: saved?.width ?? 1280,
    height: saved?.height ?? 860,
    ...(saved && Number.isFinite(saved.x) ? { x: saved.x, y: saved.y } : {}),
    minWidth: 940,
    minHeight: 620,
    title: 'ATLAS',
    icon: join(here, '..', 'assets', 'atlas.png'),
    backgroundColor: ground(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // No preload: the page gets exactly what it would get in a browser, and no more.
    },
  });

  if (saved?.maximised) win.maximize();

  win.once('ready-to-show', () => win.show());
  win.on('close', () => rememberBounds(win));

  // The page could not load (its core gone — Electron then shows an empty window) or its renderer
  // died: bring the core back and load the page again, rather than leave a blank window.
  win.webContents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
    // -3 is a load that another navigation replaced: nothing failed.
    if (!isMainFrame || code === -3 || !isThisApp(url)) return;
    void recover(win);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') void recover(win);
  });

  harden(win);
  void win.loadURL(ORIGIN);
  return win;
}

/** The core, up: started again if it went away. One attempt at a time, however many ask. */
/** @type {Promise<boolean> | null} */
let ensuring = null;
function ensureCore() {
  ensuring ??= (async () => (await coreIsUp()) || (await startCore()))().finally(() => {
    ensuring = null;
  });
  return ensuring;
}

/** When the window last recovered: a page that keeps failing with its core up is not retried forever. */
/** @type {number[]} */
let recoveries = [];

/**
 * A window whose core went away behind it — stopped from a terminal, killed at sign-out, crashed.
 * Electron shows a page that cannot load as an empty window, and opening ATLAS again only raises
 * that window; so the core is started again and the page loaded again. If that cannot be done, the
 * student is told so, with a way to try again, and never left with a blank window.
 *
 * @param {BrowserWindow} win
 */
async function recover(win) {
  const now = Date.now();
  recoveries = [...recoveries.filter((at) => now - at < 60_000), now];
  let up = recoveries.length <= 3 && (await ensureCore());
  while (!up) {
    if (win.isDestroyed()) return;
    const choice = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'ATLAS',
      message: say('The ATLAS core is not running.', 'ATLAS çekirdeği çalışmıyor.'),
      detail: say(
        `Nothing answered on ${ORIGIN}, and the core could not be started again. Try again in a moment.`,
        `${ORIGIN} adresinde hiçbir şey cevap vermedi ve çekirdek yeniden başlatılamadı. Biraz sonra yeniden dene.`,
      ),
      buttons: [say('Try again', 'Yeniden dene'), say('Quit', 'Çık')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (choice.response === 1) {
      app.quit();
      return;
    }
    recoveries = [];
    up = await ensureCore();
  }
  if (!win.isDestroyed()) void win.loadURL(ORIGIN);
}

/**
 * The rules every ATLAS window lives by: it navigates only within the app, anything else opens in
 * the real browser, and the one window it may open itself is the calendar — this app's own page
 * at `#calendar`, with the same locked-down settings as the main window.
 *
 * @param {BrowserWindow} win
 */
function harden(win) {
  win.webContents.on('will-navigate', (event, url) => {
    if (isThisApp(url)) return;
    event.preventDefault();
    openOutside(url);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isThisApp(url) && new URL(url).hash === '#calendar') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1200,
          height: 860,
          minWidth: 720,
          minHeight: 520,
          title: 'ATLAS — Calendar',
          icon: join(here, '..', 'assets', 'atlas.png'),
          backgroundColor: ground(),
          autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
        },
      };
    }
    openOutside(url);
    return { action: 'deny' };
  });

  win.webContents.on('did-create-window', (child) => harden(child));
}

// --- a friend's share file, double-clicked --------------------------------------------

/** The most the core takes in one share file (MAX_SHARE_BYTES in services/share.ts). */
const MAX_SHARE_BYTES = 200 * 1024 * 1024;

/**
 * A share file named on a command line: how Windows starts ATLAS for a double-clicked `.atlas`
 * file, `ATLAS.exe "<path>"`, and Linux too (`atlas <path>`, or a `file://` address from a file
 * manager). Only a full path to a file that is there, ending in .atlas; the switches Chromium adds
 * to a second launch's line are not paths and are passed over.
 *
 * @param {readonly string[]} argv
 * @returns {string | null}
 */
function shareFileIn(argv) {
  for (const arg of argv.slice(1)) {
    const file = asShareFile(arg);
    if (file) return file;
  }
  return null;
}

/**
 * One path (or `file://` address) as a share file that is there, or null.
 *
 * @param {unknown} arg
 * @returns {string | null}
 */
function asShareFile(arg) {
  if (typeof arg !== 'string') return null;
  let path = arg;
  if (/^file:\/\//i.test(path)) {
    try {
      path = fileURLToPath(path);
    } catch {
      return null;
    }
  }
  if (!/\.atlas$/i.test(path) || !isAbsolute(path)) return null;
  try {
    if (statSync(path).isFile()) return path;
  } catch {
    // Gone since it was clicked: nothing to open.
  }
  return null;
}

/**
 * Why a share file could not be opened, said in the window's own words.
 *
 * @param {BrowserWindow | null} win
 * @param {string} file
 * @param {'big' | 'newer' | 'not' | 'read' | 'core'} why
 */
async function shareProblem(win, file, why) {
  const name = basename(file);
  const detail = {
    big: say(`${name} is larger than 200 MB, more than ATLAS opens.`, `${name} 200 MB’tan büyük; ATLAS bu kadarını açmaz.`),
    newer: say(`${name} was made by a newer ATLAS. Update ATLAS, then open it again.`, `${name} daha yeni bir ATLAS ile yapılmış. ATLAS’ı güncelle, sonra yeniden aç.`),
    not: say(`${name} is not an ATLAS share file, or it was damaged on the way.`, `${name} bir ATLAS paylaşım dosyası değil ya da yolda bozulmuş.`),
    read: say(`${name} could not be read.`, `${name} okunamadı.`),
    core: say('The ATLAS core did not answer. Try again in a moment.', 'ATLAS çekirdeği cevap vermedi. Biraz sonra yeniden dene.'),
  }[why];
  const options = {
    type: /** @type {const} */ ('warning'),
    title: 'ATLAS',
    message: say('This file could not be opened.', 'Bu dosya açılamadı.'),
    detail,
    buttons: [say('OK', 'Tamam')],
    noLink: true,
  };
  await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
}

/**
 * Open a friend's file with the core — the same upload the page makes, from this machine, with
 * the session token — and show it in the window. The page is handed nothing but the id the core
 * gave the opened file, in its address; it asks the core for what is inside and lets the student
 * choose. No channel into the page is opened for this.
 *
 * @param {BrowserWindow} win
 * @param {string} file
 */
async function handShare(win, file) {
  /** @type {Uint8Array<ArrayBuffer>} */
  let data;
  try {
    // One handle: the size is checked on the very file that is read, so it cannot grow in between.
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      if (size > MAX_SHARE_BYTES) return shareProblem(win, file, 'big');
      const bytes = new Uint8Array(size);
      let got = 0;
      while (got < size) {
        const n = readSync(fd, bytes, got, size - got, got);
        if (n === 0) break;
        got += n;
      }
      data = got === size ? bytes : bytes.slice(0, got);
    } finally {
      closeSync(fd);
    }
  } catch {
    return shareProblem(win, file, 'read');
  }
  /** @type {string | null} */
  let id = null;
  try {
    const session = await (await fetch(`${ORIGIN}/api/session`)).json().catch(() => null);
    const form = new FormData();
    form.append('file', new Blob([data]), basename(file));
    const response = await fetch(`${ORIGIN}/api/share/open`, {
      method: 'POST',
      headers: { 'x-atlas-token': String(session?.token ?? '') },
      body: form,
    });
    const answer = await response.json().catch(() => null);
    if (response.ok && typeof answer?.pendingId === 'string' && /^[0-9a-f-]{36}$/i.test(answer.pendingId)) {
      id = answer.pendingId;
    } else {
      const said = String(answer?.message ?? '');
      return shareProblem(win, file, /newer ATLAS/.test(said) ? 'newer' : /at most/.test(said) ? 'big' : 'not');
    }
  } catch {
    return shareProblem(win, file, 'core');
  }
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  // Run once the page has loaded (Electron waits for that): the address changes, nothing reloads.
  await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#share-open=${id}`)}`).catch(() => undefined);
}

/**
 * A menu that is hidden but present.
 *
 * Hidden because a study application does not need a File menu; present because without one the
 * accelerators go too, and reload and the inspector are how anything gets diagnosed. Alt shows it.
 */
function installMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'ATLAS',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { role: 'quit' },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
    ]),
  );
}

// --- lifecycle -----------------------------------------------------------------------

/**
 * Started at sign-in (login-start.ts in the server): bring the core up and leave without a window.
 * Anything that would need the student — a lock, a warning, a core that will not start — is left
 * for the next time they open ATLAS themselves, rather than put in front of them at sign-in.
 */
const BACKGROUND = process.argv.includes('--background');

// One ATLAS. A second launch raises the window that is already open rather than opening a
// second view of the same database.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  /** @type {import('electron').BrowserWindow | null} */
  let mainWindow = null;
  /** Opened by the student while a sign-in start was still bringing the core up: show the window. */
  let wanted = !BACKGROUND;
  if (BACKGROUND && process.platform === 'darwin') app.dock?.hide();
  /** A share file named before the window was there (this launch's, or a second one's): shown once it is. */
  let waitingShare = shareFileIn(process.argv);

  // A Mac hands a double-clicked file to the running application as an event, not on a command line.
  app.on('open-file', (event, path) => {
    event.preventDefault();
    const file = asShareFile(path);
    if (!file) return;
    if (mainWindow) void handShare(mainWindow, file);
    else waitingShare = file;
  });

  app.on('second-instance', (_event, argv) => {
    const file = shareFileIn(argv);
    if (!mainWindow) {
      if (file) waitingShare = file;
      if (!argv.includes('--background')) wanted = true;
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    // Opened again over a window whose core went away: bring the core and the page back.
    const win = mainWindow;
    void coreState().then((state) => {
      if (state === 'down' && !win.isDestroyed()) void recover(win);
    });
    if (file) void handShare(mainWindow, file);
  });

  // Windows groups taskbar buttons and finds the icon by this id rather than by the executable.
  app.setAppUserModelId('dev.atlas.desktop');

  // Nothing in this window should ever attach a webview or a second renderer with more privilege
  // than the first, so the guard is applied to every web contents rather than only the one.
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  // Awaited by nobody: this is the top of the application. A failure here has no caller to
  // return to, so it is caught, said out loud, and the application stops rather than sitting
  // there as an icon that never opens a window.
  void app.whenReady().then(async () => {
    installMenu();
    // Electron grants every permission a page asks for unless told otherwise. This one asks for
    // notifications (a break's end); camera, microphone, location and the rest are refused.
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'notifications'));
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'notifications');

    if (BACKGROUND && INSTALLED && othersCanChange(process.resourcesPath)) {
      app.quit();
      return;
    }
    if (INSTALLED && othersCanChange(process.resourcesPath)) {
      const choice = await dialog.showMessageBox({
        type: 'warning',
        title: 'ATLAS',
        message: say('Other accounts on this computer can change this copy of ATLAS.', 'Bu bilgisayardaki başka hesaplar ATLAS’ın bu kopyasını değiştirebilir.'),
        detail:
          process.platform === 'win32'
            ? say(
                `It is in ${dirname(process.resourcesPath)}, a folder every signed-in account may change — so another ` +
                  'account could change the program that opens your data. Install ATLAS with Setup, or move this folder ' +
                  'into your own user folder (for example Documents), and open it from there.',
                `${dirname(process.resourcesPath)} klasöründe; oturum açan her hesap bu klasörü değiştirebilir — yani başka bir ` +
                  'hesap verilerini açan programı değiştirebilir. ATLAS’ı Setup ile kur ya da bu klasörü kendi kullanıcı ' +
                  'klasörüne (örneğin Belgeler) taşıyıp oradan aç.',
              )
            : say(
                `It is in ${dirname(process.resourcesPath)}, where another account on this computer may change it — and so ` +
                  'change the program that opens your data. On a Mac, drag ATLAS into Applications and open it from there; ' +
                  'on Linux, install the .deb package.',
                `${dirname(process.resourcesPath)} klasöründe; bu bilgisayardaki başka bir hesap orayı değiştirebilir — yani ` +
                  'verilerini açan programı da. Mac’te ATLAS’ı Uygulamalar klasörüne sürükleyip oradan aç; Linux’ta .deb ' +
                  'paketini kur.',
              ),
        buttons: [say('Quit', 'Çık'), say('Open it anyway', 'Yine de aç')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (choice.response === 0) {
        app.quit();
        return;
      }
    }

    if (BACKGROUND && (await coreState()) === 'foreign') {
      app.quit();
      return;
    }
    while ((await coreState()) === 'foreign') {
      const choice = await dialog.showMessageBox({
        type: 'warning',
        title: 'ATLAS',
        message: say(`Another copy of ATLAS is using port ${PORT}.`, `ATLAS’ın başka bir kopyası ${PORT} portunu kullanıyor.`),
        detail: say(
          'It is a copy run from its source code, with its own data folder, not this installed one. Close it, then try again.',
          'Bu, kaynak kodundan çalıştırılan, kendi veri klasörü olan bir kopya; kurulu olan değil. Onu kapat, sonra yeniden dene.',
        ),
        buttons: [say('Try again', 'Yeniden dene'), say('Quit', 'Çık')],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response === 1) {
        app.quit();
        return;
      }
    }

    if (INSTALLED) await retireOlderCore();
    let up = await coreIsUp();
    if (!up) up = await startCore();
    // Started at sign-in: the core is up (or will be asked for again when the student opens ATLAS).
    if (BACKGROUND && !wanted) {
      app.quit();
      return;
    }
    // A folder locked to another computer is not a broken database: it wants its recovery
    // password, not a backup (which would be locked the same way).
    let locked = false;
    if (!up && INSTALLED) {
      const lock = lockState();
      if (lock?.state === 'locked') {
        locked = true;
        if (await unlockFolder(lock.recovery === true)) up = await startCore();
      }
    }
    if (!up && INSTALLED && !locked && (await offerRestore())) up = await startCore();

    while (!up) {
      // What the core said, when it refused to start (its data missing, say): that, and not a guess
      // about ports, is what the student needs to read.
      const why = INSTALLED ? startFailure() : '';
      const choice = await dialog.showMessageBox({
        type: 'warning',
        title: 'ATLAS',
        message: say('The ATLAS core is not running.', 'ATLAS çekirdeği çalışmıyor.'),
        detail: why
          ? `${why}\n\n${say('ATLAS has changed nothing.', 'ATLAS hiçbir şeyi değiştirmedi.')}`
          : INSTALLED
          ? say(
              `Nothing answered on ${ORIGIN}, and the core could not be started.\n\n` +
                'Try again in a moment. If it keeps happening, another program may be using port ' +
                `${PORT}, or the data folder may be locked by a second copy of ATLAS.`,
              `${ORIGIN} adresinde hiçbir şey cevap vermedi ve çekirdek başlatılamadı.\n\n` +
                `Biraz sonra yeniden dene. Böyle sürerse ${PORT} portunu başka bir program kullanıyor olabilir ` +
                'ya da veri klasörü ATLAS’ın ikinci bir kopyası tarafından kilitlenmiş olabilir.',
            )
          : `Nothing answered on ${ORIGIN}.\n\n` +
            'It normally starts by itself when you log in. If it has been turned off, start it ' +
            `by double-clicking restart.cmd (or running "atlas restart") in ${REPO}, then try again.`,
        buttons: [say('Try again', 'Yeniden dene'), say('Quit', 'Çık')],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response === 1) {
        app.quit();
        return;
      }
      if (INSTALLED && lockState()?.state === 'locked') {
        const again = lockState();
        if (await unlockFolder(again?.recovery === true)) up = await startCore();
        continue;
      }
      up = (await coreIsUp()) || (await startCore());
    }

    mainWindow = createWindow();
    if (waitingShare) {
      const file = waitingShare;
      waitingShare = null;
      void handShare(mainWindow, file);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  }).catch((error) => {
    dialog.showErrorBox(
      say('ATLAS could not start', 'ATLAS başlatılamadı'),
      error instanceof Error ? error.message : String(error),
    );
    app.quit();
  });

  // Closing the window closes the application — but not the core behind it, which the phone
  // still talks to and which is still pushing the backup.
  app.on('window-all-closed', () => app.quit());
}

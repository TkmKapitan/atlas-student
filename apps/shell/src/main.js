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
 * The renderer runs sandboxed with no Node integration and no preload, which is the browser's own
 * security posture rather than a weakened version of it.
 */

import { app, BrowserWindow, Menu, dialog, session, shell } from 'electron';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreBinding, externalTarget, isSameApp } from './policy.js';

const here = dirname(fileURLToPath(import.meta.url));

/** The repository root: `apps/shell/src` → three levels up. */
const REPO = resolve(here, '..', '..', '..');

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
async function coreIsUp(timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${ORIGIN}/api/session`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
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
async function startCore() {
  const node = findNode();
  const entry = join(REPO, 'tools', 'atlas-run', 'src', 'cli.ts');

  if (!node || !existsSync(entry)) return false;

  const child = spawn(node, [entry], {
    cwd: REPO,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, ATLAS_BIND: BIND },
  });
  child.unref();

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 700));
    if (await coreIsUp()) return true;
  }
  return false;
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
    // The interface's own background, so opening the window is not a flash of white at seven in
    // the morning before the page has painted.
    backgroundColor: '#0b0d12',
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

  harden(win);
  void win.loadURL(ORIGIN);
  return win;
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
          backgroundColor: '#0b0d12',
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

// One ATLAS. A second launch raises the window that is already open rather than opening a
// second view of the same database.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  /** @type {import('electron').BrowserWindow | null} */
  let mainWindow = null;

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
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

    let up = await coreIsUp();
    if (!up) up = await startCore();

    while (!up) {
      const choice = await dialog.showMessageBox({
        type: 'warning',
        title: 'ATLAS',
        message: 'The ATLAS core is not running.',
        detail:
          `Nothing answered on ${ORIGIN}.\n\n` +
          'It normally starts by itself when you log in. If it has been turned off, start it ' +
          `by double-clicking restart.cmd (or running "atlas restart") in ${REPO}, then try again.`,
        buttons: ['Try again', 'Quit'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response === 1) {
        app.quit();
        return;
      }
      up = (await coreIsUp()) || (await startCore());
    }

    mainWindow = createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  }).catch((error) => {
    dialog.showErrorBox(
      'ATLAS could not start',
      error instanceof Error ? error.message : String(error),
    );
    app.quit();
  });

  // Closing the window closes the application — but not the core behind it, which the phone
  // still talks to and which is still pushing the backup.
  app.on('window-all-closed', () => app.quit());
}

# @atlas/shell — ATLAS as an application

A window around the desktop client, so ATLAS stops being a page you have to remember the address
of. Same interface, same local HTTP API; what changes is that it has its own icon, its own window,
and no address bar.

```bash
pnpm app                  # open it
pnpm app:install          # put it in the Start menu
pnpm app:install --desktop   # and on the desktop
pnpm app:install --off    # take the shortcuts away again
```

## What it is not

It has **no renderer code, no preload and no IPC channel**. The page inside is byte for byte the
page a browser would load, talking to `http://127.0.0.1:4317` exactly as before. That is
deliberate: the moment a shell starts injecting privileged functions into the page, the two
clients stop being the same client, and a bug only reproduces in one of them.

So this is not a port of the application. It is a window, plus three decisions.

## The three decisions

**It will not navigate anywhere else.** A note can contain a link, notes arrive from the phone,
and one day they may be written by a model. In a browser the address bar is what tells you where
you are; a window without one shows whatever it loads under the name ATLAS. So the only origin
this window ever loads is the local core — compared as a parsed origin, not a prefix — and
anything else opens in the real browser, where the address bar can be read. `http` and `https`
only: a `file:` link would open something on this disk, and the more exotic schemes hand the
operating system a string to interpret.

That rule is the one part of this package with tests (`src/policy.spec.ts`), because it is the one
part that could let the application lie about what it is.

**It starts the core if the core is not running.** Normally it already is — the logon entry from
`pnpm autostart` sees to that. When it is not, an application whose answer is "nothing is running,
go and type a command" has failed at the only thing it exists for. The core it starts is
detached: closing this window does not stop the thing the phone talks to, and does not stop the
backup that pushes on a timer.

**It remembers where it was.** Size, position and whether it was maximised, in the Electron user
data folder. A window that opens at a default size in the middle of the screen every morning is a
window somebody drags every morning.

## The renderer's privileges

`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, no preload. That is the
browser's own posture rather than a weakened version of it, which is the point: the desktop client
was written to run in a browser and should not quietly acquire more than that.

## The icon

Drawn by a program (`tools/make-icon.mjs`), not downloaded — a committed binary nobody can
regenerate is a small mystery in a repository that otherwise explains itself. It writes
`assets/atlas.png` for the window and `assets/atlas.ico` for the Windows shortcut, in the same
near-black and accent blue the interface uses.

```bash
pnpm --filter @atlas/shell icon
```

## JavaScript, in a TypeScript repository

Electron runs its main process itself and cannot strip types the way Node 24 does, so `main.js`
and `policy.js` are JavaScript. They are still type-checked — `checkJs` in `tsconfig.json`, with
JSDoc annotations — so the discipline is the same even though the syntax is not.

## Installed: Setup.exe and the zip

`pnpm package` (`tools/package/build.mjs`) turns this window into something a student installs
without Node, pnpm or a terminal. The window is the same file; `app.isPackaged` is the only switch.
Installed, it finds beside itself, in `resources/`:

- `core/atlas-core.mjs` — the whole core, bundled by esbuild, started with
  `runtime/atlas-core.exe` (the Node runtime the repository is tested on, renamed so the installer
  can stop exactly this process when it updates or removes ATLAS, and no other Node);
- `core/atlas-data.mjs` — the data tool, for when the core will not start;
- `core/node_modules/` — only the database engine and pdf.js, which cannot be bundled;
- `ui/desktop`, `ui/phone` — the built pages, which the core is told about in its environment.

Three things change when installed, each for a reason:

- **The core's output goes to `core.log`** in the window's own folder, because when the core
  refuses to start that is the only place the reason exists.
- **When it refuses to start, the window offers the newest backup.** It explains what the core
  said (without the terminal commands), and restoring keeps a copy of the current database first.
  This replaces "run `pnpm data restore`", which an installed copy has no terminal for.
- **It attaches only to an installed core.** A copy run from source on the same port is somebody
  else's data folder; the window says so instead of showing it.

The build turns off the Electron switches an application like this never needs (running the
executable as Node, `NODE_OPTIONS`, the inspector flags) and checks the integrity of its own
code archive. It never reads a `.env`: four folders above an installed core is not a repository.

## If the shortcut stops working

It points at the Electron binary inside `node_modules`, whose exact path pnpm decides. If a
reinstall moves it, run `pnpm app:install` again.

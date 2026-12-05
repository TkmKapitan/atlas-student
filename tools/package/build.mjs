/**
 * `node tools/package/build.mjs` — ATLAS as something a student installs, for the system it runs on,
 * in `release/` at the repository root:
 *
 *   Windows   `ATLAS-Setup-<v>.exe` and a portable `ATLAS-<v>-win-x64.zip`
 *   macOS     `ATLAS-<v>-mac-<arch>.dmg` (arm64 on Apple silicon, x64 on Intel), signed ad hoc:
 *             not notarized, so the first open goes through System Settings → Privacy & Security
 *   Linux     `ATLAS-<v>-linux-amd64.deb` (Debian, Ubuntu, Mint…) and `ATLAS-<v>-linux-x64.pacman`
 *             (Arch, Manjaro, EndeavourOS: `pacman -U`). Not an AppImage: the core outlives the
 *             window, and an AppImage's files vanish when its window closes.
 *
 * Nobody who downloads ATLAS should need Node, pnpm or a terminal. So the installed application
 * carries everything the repository otherwise borrows from the machine:
 *
 *   resources/core/atlas-core.mjs   the whole core (server, services, store, sync), one file,
 *                                   bundled by esbuild from tools/atlas-run/src/cli.ts
 *   resources/core/node_modules/    the two packages that cannot be bundled: the encrypted
 *                                   database engine (a native Node-API module) and pdf.js (it
 *                                   loads its worker, fonts and maps from its own folder)
 *   resources/runtime/atlas-core(.exe) the Node runtime this repository is tested on, renamed so
 *                                   an installer stops exactly this process and no other Node
 *   resources/ui/desktop, ui/phone  the built pages the core serves
 *
 * and the window (`apps/shell`) finds them through `app.isPackaged`.
 *
 * Every step happens in a build folder outside the repository (by default
 * `<home>/atlas-student-build/desktop`; set ATLAS_DESKTOP_BUILD_DIR to change it), so a build
 * never leaves generated files beside the source. Only the two finished files are copied back.
 *
 *   --dir     stop after the unpacked application (resources and the window), no installer
 *   --skip-ui use the pages already built in apps/desktop/dist and apps/mobile/dist
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(ROOT, 'package.json'));
const args = new Set(process.argv.slice(2));

const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const PLATFORM = process.platform;
if (!['win32', 'darwin', 'linux'].includes(PLATFORM)) throw new Error(`no package for ${PLATFORM}`);
if (!['x64', 'arm64'].includes(process.arch)) throw new Error(`no package for ${process.arch}`);
/** The core's runtime, by its own name (see apps/shell/src/main.js, which starts it). */
const RUNTIME = PLATFORM === 'win32' ? 'atlas-core.exe' : 'atlas-core';
const VERSION = rootPkg.version;
const BUILD = resolve(process.env.ATLAS_DESKTOP_BUILD_DIR?.trim() || join(homedir(), 'atlas-student-build', 'desktop'));
const STAGE = join(BUILD, 'stage');
const RES = join(STAGE, 'resources');
const APP = join(STAGE, 'app');
const OUT = join(BUILD, 'out');

// The build folder is wiped on every run; refuse anything that could be the repository or a home.
if (BUILD === ROOT || ROOT.startsWith(BUILD + '\\') || ROOT.startsWith(BUILD + '/') || BUILD === homedir() || BUILD.length < 12) {
  throw new Error(`refusing to build in ${BUILD}: it would wipe the repository or a home folder`);
}

const step = (text) => console.log(`\n  ${text}`);

function vite(appDir) {
  const bin = join(ROOT, appDir, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [bin, 'build'], { cwd: join(ROOT, appDir), stdio: 'inherit' });
}

/** The folder an installed package lives in, followed through pnpm's links. */
function packageDir(name, from = ROOT) {
  return dirname(createRequire(join(from, 'package.json')).resolve(`${name}/package.json`));
}

// --- 0. a clean build folder ----------------------------------------------------

rmSync(STAGE, { recursive: true, force: true });
rmSync(OUT, { recursive: true, force: true });
mkdirSync(RES, { recursive: true });
mkdirSync(APP, { recursive: true });

// --- 1. the pages ---------------------------------------------------------------

if (!args.has('--skip-ui')) {
  step('Building the desktop pages');
  vite('apps/desktop');
  step('Building the phone page');
  vite('apps/mobile');
}
for (const [from, to] of [['apps/desktop/dist', 'ui/desktop'], ['apps/mobile/dist', 'ui/phone']]) {
  if (!existsSync(join(ROOT, from, 'index.html'))) throw new Error(`${from} is not built`);
  cpSync(join(ROOT, from), join(RES, to), { recursive: true });
}

// --- 2. the core, one file ------------------------------------------------------

/*
 * At the top of each bundled file. An ES module has no `require`, and a few dependencies still call
 * it for Node's own modules. And a hook on every load: whatever asks for a package, the file it
 * resolves to must be inside this install. Node would otherwise look in node_modules folders all
 * the way up to the drive's root, and run whatever somebody left there, as the student, in the
 * process that holds the database key.
 */
const BANNER = [
  "import { createRequire as __atlasRequire, registerHooks as __atlasHooks } from 'node:module';",
  "import { fileURLToPath as __atlasPath } from 'node:url';",
  "import { dirname as __atlasDir, resolve as __atlasResolve, sep as __atlasSep } from 'node:path';",
  'const require = __atlasRequire(import.meta.url);',
  "const __atlasRoot = __atlasResolve(__atlasDir(__atlasPath(import.meta.url)), '..').toLowerCase() + __atlasSep;",
  '__atlasHooks({ resolve(specifier, context, next) {',
  '  const found = next(specifier, context);',
  "  if (found.url.startsWith('file:') && !__atlasResolve(__atlasPath(found.url)).toLowerCase().startsWith(__atlasRoot)) {",
  "    throw new Error('ATLAS will not load ' + specifier + ' from outside its own folder');",
  '  }',
  '  return found;',
  '} });',
].join('\n');

step('Bundling the core');
const esbuild = require('esbuild');
await esbuild.build({
  entryPoints: [join(ROOT, 'tools', 'atlas-run', 'src', 'cli.ts')],
  outfile: join(RES, 'core', 'atlas-core.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // Loaded at run time from their own folders (below).
  external: ['better-sqlite3-multiple-ciphers', 'pdfjs-dist', 'pdfjs-dist/*'],
  // An ES module has no `require`; a few dependencies still call it for Node's own modules.
  banner: { js: BANNER },
  // The version this installer is, so the core can tell when a newer one is published.
  define: { 'process.env.ATLAS_APP_VERSION': JSON.stringify(VERSION) },
  legalComments: 'linked',
  logLevel: 'warning',
});

// The data tool, for the window's recovery offer when the core will not start: it must run
// when the application does not.
await esbuild.build({
  entryPoints: [join(ROOT, 'packages', 'store', 'src', 'cli', 'atlas-data.ts')],
  outfile: join(RES, 'core', 'atlas-data.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['better-sqlite3-multiple-ciphers'],
  banner: { js: BANNER },
  legalComments: 'linked',
  logLevel: 'warning',
});

// The core's own package.json: Node looks for one when a package refers to itself, and without
// one here the search would go on into the folders above the install.
writeFileSync(join(RES, 'core', 'package.json'), JSON.stringify({ name: 'atlas-core', private: true, type: 'module' }, null, 2));

// --- 3. what cannot be bundled ----------------------------------------------------

step('Copying the database engine and pdf.js');
const mods = join(RES, 'core', 'node_modules');
const sqlite = packageDir('better-sqlite3-multiple-ciphers', join(ROOT, 'packages', 'store'));
const sqliteTo = join(mods, 'better-sqlite3-multiple-ciphers');
for (const part of ['package.json', 'LICENSE', 'lib']) cpSync(join(sqlite, part), join(sqliteTo, part), { recursive: true });
mkdirSync(join(sqliteTo, 'prebuilds'), { recursive: true });
// Only the one this package runs on: `<platform>-<arch>.node`, as the package names them.
const prebuild = `${PLATFORM}-${process.arch}.node`;
copyFileSync(join(sqlite, 'prebuilds', prebuild), join(sqliteTo, 'prebuilds', prebuild));

const pdfjs = packageDir('pdfjs-dist', join(ROOT, 'packages', 'ingestion'));
const pdfjsTo = join(mods, 'pdfjs-dist');
// The legacy build is the one Node runs; the browser build, viewer and types stay behind.
for (const part of ['package.json', 'LICENSE', 'legacy', 'cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  if (existsSync(join(pdfjs, part))) cpSync(join(pdfjs, part), join(pdfjsTo, part), { recursive: true, filter: (p) => !p.endsWith('.map') });
}

/*
 * Node looks for a package in node_modules beside the file, then in every parent folder up to the
 * drive's root — C:\node_modules, a Downloads folder, the root of a USB stick. A package the
 * shipped code asks for and the install does not hold would be loaded from wherever somebody put
 * one, as the student, in the process that holds the database key. pdf.js asks for one optional
 * package; a stub that refuses ends the search here, and pdf.js carries on without it.
 */
const stub = join(mods, '@napi-rs', 'canvas');
mkdirSync(stub, { recursive: true });
writeFileSync(join(stub, 'package.json'), JSON.stringify({ name: '@napi-rs/canvas', version: '0.0.0-atlas-stub', main: 'index.js' }, null, 2));
writeFileSync(join(stub, 'index.js'), "throw new Error('not shipped with ATLAS: pages are drawn by the window, not by the core');\n");

// Every bare name the shipped JavaScript can load must resolve inside the install.
{
  const { builtinModules } = await import('node:module');
  const builtins = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
  const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:\/[\w./-]+)?$/i;
  // Text inside code that ajv and fast-json-stringify generate for "standalone" output, which ATLAS
  // never writes: never loaded. (The load hook above would refuse them anyway.)
  const CODEGEN_TEXT = /^(?:ajv\/dist\/runtime\/|ajv-formats\/dist\/formats$|fast-json-stringify\/lib\/)/;
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(m?js|cjs)$/.test(entry.name)) files.push(p);
    }
  };
  walk(join(RES, 'core'));
  const found = new Map();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    // require("x"), import("x"), and a static import or export … from "x" at the start of a line;
    // only what looks like a package name (template text and prose are not imports).
    for (const m of text.matchAll(/\b(?:require|import)\s*\(\s*["']([^"'\n]+)["']\s*\)|^\s*(?:import|export)\s[^'"\n;]*?\bfrom\s*["']([^"'\n]+)["']/gm)) {
      const name = m[1] ?? m[2];
      if (!name || !PACKAGE_NAME.test(name) || CODEGEN_TEXT.test(name) || builtins.has(name) || builtins.has(name.split('/')[0])) continue;
      if (!found.has(name)) found.set(name, file);
    }
  }
  const outside = [];
  for (const [name, file] of found) {
    let at = null;
    try {
      at = createRequire(file).resolve(name);
    } catch {
      at = null;
    }
    if (at === null || !resolve(at).startsWith(resolve(RES))) outside.push(`${name} (asked for by ${file.slice(RES.length + 1)})`);
  }
  if (outside.length > 0) throw new Error(`the installed core would look outside the install for:\n  ${outside.join('\n  ')}`);
}

// --- 4. a Node runtime of its own --------------------------------------------------

step(`Copying the Node runtime (${process.version})`);
mkdirSync(join(RES, 'runtime'), { recursive: true });
copyFileSync(process.execPath, join(RES, 'runtime', RUNTIME));
if (PLATFORM !== 'win32') chmodSync(join(RES, 'runtime', RUNTIME), 0o755);
writeFileSync(
  join(RES, 'runtime', 'NOTICE.txt'),
  `${RUNTIME} is Node.js ${process.version} (https://nodejs.org), renamed.

Node.js is licensed under the MIT license:

Copyright Node.js contributors. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The licenses of the libraries Node.js itself includes are listed at
https://github.com/nodejs/node/blob/${process.version}/LICENSE
`,
);
copyFileSync(join(ROOT, 'LICENSE'), join(RES, 'LICENSE.txt'));
if (PLATFORM === 'win32') copyFileSync(join(ROOT, 'apps', 'shell', 'assets', 'atlas.ico'), join(RES, 'atlas.ico'));

// --- 5. the window ----------------------------------------------------------------

step('Preparing the window');
cpSync(join(ROOT, 'apps', 'shell', 'src'), join(APP, 'src'), { recursive: true, filter: (p) => !p.endsWith('.spec.ts') });
cpSync(join(ROOT, 'apps', 'shell', 'assets'), join(APP, 'assets'), { recursive: true });
writeFileSync(
  join(APP, 'package.json'),
  JSON.stringify(
    {
      name: 'atlas',
      productName: 'ATLAS',
      version: VERSION,
      description: 'A free, local-first study system for university students.',
      author: 'ATLAS contributors',
      license: 'AGPL-3.0-or-later',
      type: 'module',
      main: 'src/main.js',
    },
    null,
    2,
  ),
);

const electronDir = packageDir('electron', join(ROOT, 'apps', 'shell'));
const electronVersion = JSON.parse(readFileSync(join(electronDir, 'package.json'), 'utf8')).version;
// Since Electron 42 installing the package fetches nothing (no install script); the runtime comes
// on first use, checked against the checksums the package itself ships. Fetch it here if no run
// has done so yet, so the packager always has a dist to use.
if (!existsSync(join(electronDir, 'path.txt')) || !existsSync(join(electronDir, 'dist'))) {
  step('Fetching the Electron runtime (checksum-verified)');
  execFileSync(process.execPath, [join(electronDir, 'install.js')], { cwd: electronDir, stdio: 'inherit' });
}

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'dev.atlas.desktop',
  productName: 'ATLAS',
  copyright: 'ATLAS contributors — AGPL-3.0-or-later',
  electronVersion,
  // The runtime already installed for the shell: no second download of Electron.
  electronDist: join(electronDir, 'dist'),
  directories: { app: APP, output: OUT },
  files: ['src/**', 'assets/**', 'package.json'],
  extraResources: [{ from: RES, to: '.', filter: ['**/*'] }],
  // A friend's share file opens in ATLAS on a double-click. Setup registers `.atlas` for this account
  // only (under HKCU, no administrator), and takes it away again on uninstall; the window opens
  // the file it is started with (apps/shell/src/main.js). The portable zip registers nothing.
  // On a Mac the same comes from the application's Info.plist; on Linux from the package's MIME type.
  fileAssociations: [{ ext: 'atlas', name: 'ATLAS.Share', description: 'ATLAS share file', role: 'Editor', mimeType: 'application/x-atlas-share' }],
  asar: true,
  // Nothing native in the window itself; the database engine is the core's, prebuilt.
  npmRebuild: false,
  nodeGypRebuild: false,
  buildDependenciesFromSource: false,
  // The switches inside Electron that a local application has no use for, turned off: nobody
  // can run ATLAS.exe as a bare Node, pass it an inspector, or swap the code inside it.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  win: {
    icon: join(APP, 'assets', 'atlas.ico'),
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'zip', arch: ['x64'] },
    ],
    artifactName: '${productName}-${version}-win-${arch}.${ext}',
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'ATLAS',
    artifactName: '${productName}-Setup-${version}.${ext}',
    // The student's data is in their own folder, never inside the program's: uninstalling the
    // program does not touch it.
    deleteAppDataOnUninstall: false,
    include: join(ROOT, 'tools', 'package', 'installer.nsh'),
  },
  mac: {
    icon: join(APP, 'assets', 'atlas.png'),
    category: 'public.app-category.education',
    // Node 24, which the core runs on, needs macOS 13.5.
    minimumSystemVersion: '13.5',
    darkModeSupport: true,
    // Signed ad hoc ("-"): every binary inside is sealed, so a changed file is refused, but there is
    // no Apple developer identity and no notarization. The hardened runtime is left off: it buys
    // nothing without notarization and would stop the core's JavaScript engine from compiling.
    identity: '-',
    hardenedRuntime: false,
    gatekeeperAssess: false,
    notarize: false,
    extendInfo: {
      NSLocalNetworkUsageDescription: 'ATLAS lets your own phone reach this computer on your home network.',
    },
    artifactName: '${productName}-${version}-mac-${arch}.${ext}',
  },
  dmg: {
    artifactName: '${productName}-${version}-mac-${arch}.${ext}',
    writeUpdateInfo: false,
  },
  linux: {
    icon: join(APP, 'assets', 'atlas.png'),
    category: 'Education',
    executableName: 'atlas',
    synopsis: 'A free, local-first study system for university students',
    description: 'A free, local-first study system for university students.',
    maintainer: 'ATLAS contributors <https://github.com/TkmKapitan/atlas-student>',
    artifactName: '${productName}-${version}-linux-${arch}.${ext}',
  },
  deb: {
    // secret-tool keeps the data key in the desktop's keyring (packages/store/src/keyring.ts).
    recommends: ['libsecret-tools'],
  },
  pacman: {
    // Named here, not left to electron-builder: its own list still holds packages Arch has dropped
    // (http-parser, libappindicator-gtk3), and pacman refuses a package whose dependency it cannot
    // find. What the bundled Electron links against, all in core/extra; libsecret carries secret-tool.
    depends: ['gtk3', 'nss', 'alsa-lib', 'mesa', 'libnotify', 'libxss', 'libxtst', 'xdg-utils', 'at-spi2-core', 'util-linux-libs', 'libsecret'],
  },
  publish: null,
};

step('Building with electron-builder');
const builder = require('electron-builder');
const ARCH = process.arch === 'arm64' ? builder.Arch.arm64 : builder.Arch.x64;
const TARGETS = {
  win32: { platform: builder.Platform.WINDOWS, kinds: ['nsis', 'zip'], files: /\.(exe|zip)$/i },
  darwin: { platform: builder.Platform.MAC, kinds: ['dmg'], files: /\.dmg$/i },
  linux: { platform: builder.Platform.LINUX, kinds: ['deb', 'pacman'], files: /\.(deb|pacman)$/i },
}[PLATFORM];
if (PLATFORM === 'win32' && process.arch !== 'x64') throw new Error('the Windows package is built on x64');
const made = await builder.build({
  targets: TARGETS.platform.createTarget(args.has('--dir') ? ['dir'] : TARGETS.kinds, ARCH),
  config,
  publish: 'never',
});

if (args.has('--dir')) {
  console.log(`\n  Unpacked: ${OUT}\n`);
} else {
  const release = join(ROOT, 'release');
  mkdirSync(release, { recursive: true });
  for (const file of made) {
    if (!TARGETS.files.test(file) || /__uninstaller/i.test(file)) continue;
    const to = join(release, file.split(/[\\/]/).pop());
    copyFileSync(file, to);
    console.log(`  ${to}  (${Math.round(statSync(to).size / 1048576)} MB)`);
  }
  console.log('');
}

// A short inventory, so a missing piece shows here and not on somebody's computer.
const listing = readdirSync(RES);
for (const need of ['core', 'runtime', 'ui', 'LICENSE.txt']) {
  if (!listing.includes(need)) throw new Error(`resources/${need} is missing`);
}

/**
 * `node tools/package/build.mjs` — ATLAS as something a student installs: `ATLAS-Setup-<v>.exe`
 * and a portable `ATLAS-<v>-win-x64.zip`, in `release/` at the repository root.
 *
 * Nobody who downloads ATLAS should need Node, pnpm or a terminal. So the installed application
 * carries everything the repository otherwise borrows from the machine:
 *
 *   resources/core/atlas-core.mjs   the whole core (server, services, store, sync), one file,
 *                                   bundled by esbuild from tools/atlas-run/src/cli.ts
 *   resources/core/node_modules/    the two packages that cannot be bundled: the encrypted
 *                                   database engine (a native Node-API module) and pdf.js (it
 *                                   loads its worker, fonts and maps from its own folder)
 *   resources/runtime/atlas-core.exe   the Node runtime this repository is tested on, renamed so
 *                                   an installer stops exactly this process and no other Node
 *   resources/ui/desktop, ui/phone  the built pages the core serves
 *
 * and the window (`apps/shell`) finds them through `app.isPackaged`.
 *
 * Every step happens in a build folder outside the repository (by default
 * `<home>/atlas-student-build/desktop`; set ATLAS_DESKTOP_BUILD_DIR to change it), so a build
 * never leaves generated files beside the source. Only the two finished files are copied back.
 *
 *   --dir     stop after the unpacked application (resources and ATLAS.exe), no installer or zip
 *   --skip-ui use the pages already built in apps/desktop/dist and apps/mobile/dist
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(ROOT, 'package.json'));
const args = new Set(process.argv.slice(2));

const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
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
  banner: { js: "import { createRequire as __atlasRequire } from 'node:module'; const require = __atlasRequire(import.meta.url);" },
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
  banner: { js: "import { createRequire as __atlasRequire } from 'node:module'; const require = __atlasRequire(import.meta.url);" },
  legalComments: 'linked',
  logLevel: 'warning',
});

// --- 3. what cannot be bundled ----------------------------------------------------

step('Copying the database engine and pdf.js');
const mods = join(RES, 'core', 'node_modules');
const sqlite = packageDir('better-sqlite3-multiple-ciphers', join(ROOT, 'packages', 'store'));
const sqliteTo = join(mods, 'better-sqlite3-multiple-ciphers');
for (const part of ['package.json', 'LICENSE', 'lib']) cpSync(join(sqlite, part), join(sqliteTo, part), { recursive: true });
mkdirSync(join(sqliteTo, 'prebuilds'), { recursive: true });
copyFileSync(join(sqlite, 'prebuilds', 'win32-x64.node'), join(sqliteTo, 'prebuilds', 'win32-x64.node'));

const pdfjs = packageDir('pdfjs-dist', join(ROOT, 'packages', 'ingestion'));
const pdfjsTo = join(mods, 'pdfjs-dist');
// The legacy build is the one Node runs; the browser build, viewer and types stay behind.
for (const part of ['package.json', 'LICENSE', 'legacy', 'cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  if (existsSync(join(pdfjs, part))) cpSync(join(pdfjs, part), join(pdfjsTo, part), { recursive: true, filter: (p) => !p.endsWith('.map') });
}

// --- 4. a Node runtime of its own --------------------------------------------------

step(`Copying the Node runtime (${process.version})`);
mkdirSync(join(RES, 'runtime'), { recursive: true });
copyFileSync(process.execPath, join(RES, 'runtime', 'atlas-core.exe'));
writeFileSync(
  join(RES, 'runtime', 'NOTICE.txt'),
  `atlas-core.exe is Node.js ${process.version} (https://nodejs.org), renamed.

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
copyFileSync(join(ROOT, 'apps', 'shell', 'assets', 'atlas.ico'), join(RES, 'atlas.ico'));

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
  publish: null,
};

step('Building with electron-builder');
const builder = require('electron-builder');
const made = await builder.build({
  targets: builder.Platform.WINDOWS.createTarget(args.has('--dir') ? ['dir'] : ['nsis', 'zip'], builder.Arch.x64),
  config,
  publish: 'never',
});

if (args.has('--dir')) {
  console.log(`\n  Unpacked: ${join(OUT, 'win-unpacked')}\n`);
} else {
  const release = join(ROOT, 'release');
  mkdirSync(release, { recursive: true });
  for (const file of made) {
    if (!/\.(exe|zip)$/i.test(file) || /__uninstaller/i.test(file)) continue;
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

/**
 * `node tools/package/smoke.mjs` — after `build.mjs`, start the packaged core from the unpacked
 * application, with an empty data folder of its own, and check that it answers: its health, the
 * desktop pages, and how it holds the new folder's key. The release workflow runs it on every
 * system it builds for, so a package whose core cannot start is never attached to a release.
 *
 * It never touches a real ATLAS: its own port (not 4317), its own data folder and guard registry
 * under the system's temporary folder, bound to loopback only.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BUILD = resolve(process.env.ATLAS_DESKTOP_BUILD_DIR?.trim() || join(homedir(), 'atlas-student-build', 'desktop'));
const RUNTIME = process.platform === 'win32' ? 'atlas-core.exe' : 'atlas-core';
const PORT = 4399;
const ORIGIN = `http://127.0.0.1:${PORT}`;

/** The unpacked application's resources folder (`resources`, or `Contents/Resources` in a Mac app). */
function findResources(dir, depth = 0) {
  if (depth > 5 || !existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (/^resources$/i.test(entry.name) && existsSync(join(path, 'runtime', RUNTIME))) return path;
    const found = findResources(path, depth + 1);
    if (found) return found;
  }
  return null;
}

const res = findResources(join(BUILD, 'out'));
if (!res) throw new Error(`no unpacked application with ${RUNTIME} under ${join(BUILD, 'out')}`);
console.log(`  core: ${res}`);

const scratch = mkdtempSync(join(tmpdir(), 'atlas-smoke-'));
const dataDir = join(scratch, 'data');
const child = spawn(join(res, 'runtime', RUNTIME), [join(res, 'core', 'atlas-core.mjs')], {
  cwd: join(res, 'core'),
  env: {
    ...process.env,
    ATLAS_PACKAGED: '1',
    ATLAS_CLIENT_DIR: join(res, 'ui', 'desktop'),
    ATLAS_PHONE_DIR: join(res, 'ui', 'phone'),
    ATLAS_BIND: '127.0.0.1',
    ATLAS_PORT: String(PORT),
    ATLAS_DATA_DIR: dataDir,
    ATLAS_REGISTRY_DIR: join(scratch, 'registry'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
let exited = null;
child.on('exit', (code) => (exited = code));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function get(path) {
  try {
    const response = await fetch(`${ORIGIN}${path}`, { signal: AbortSignal.timeout(3000) });
    return { status: response.status, type: response.headers.get('content-type') ?? '', body: await response.text() };
  } catch {
    return null;
  }
}

let failure = null;
try {
  let health = null;
  for (let i = 0; i < 90 && exited === null; i++) {
    health = await get('/api/health');
    if (health?.status === 200) break;
    await sleep(1000);
  }
  if (health?.status !== 200) throw new Error(exited !== null ? `the core exited (${exited})` : 'the core did not answer in 90 s');
  const verdict = JSON.parse(health.body);
  if (verdict.ok !== true) throw new Error(`the core is up but not healthy: ${health.body}`);
  console.log(`  health: ${health.body}`);

  const page = await get('/');
  if (page?.status !== 200 || !page.type.includes('text/html')) throw new Error(`the desktop page did not load (${page?.status ?? 'no answer'})`);
  console.log('  desktop page: 200');

  const key = JSON.parse(readFileSync(join(dataDir, 'atlas.key'), 'utf8'));
  console.log(`  data key held by: ${key.holder}`);
  if (key.holder === 'test') throw new Error('the packaged core held its key the way only tests may');
  // The release workflow names the holder it expects where it has made one available (a Keychain, a keyring).
  const expected = process.env.ATLAS_SMOKE_EXPECT_HOLDER?.trim();
  if (expected && key.holder !== expected) throw new Error(`the key went to "${key.holder}", not "${expected}"`);
} catch (e) {
  failure = e;
} finally {
  child.kill();
  await sleep(1500);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}

if (failure) {
  console.error(`\n  The packaged core failed its smoke test: ${failure.message}\n\n--- core output ---\n${log.slice(-6000)}`);
  process.exit(1);
}
console.log('\n  Smoke test passed.\n');

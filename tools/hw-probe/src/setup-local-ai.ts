/**
 * `pnpm ai:setup` — install Ollama and pull the recommended roster.
 *
 * Deliberately not run automatically at any point. This downloads several gigabytes and
 * installs software; that is the student's decision, and ATLAS is fully usable without it.
 */

import { execSync, spawnSync } from 'node:child_process';
import { platform } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { report } from './index.ts';

const gb = (n: number) => `${n.toFixed(1)} GB`;

const r = await report();
const h = r.hardware;

console.log('');
console.log('  ATLAS — local AI setup');
console.log('');
console.log(`    GPU              ${h.gpu ? `${h.gpu.name} (${gb(h.gpu.vramGb)} VRAM)` : 'none detected'}`);
console.log(`    Usable VRAM      ${gb(r.usableVramGb)}`);
console.log(`    Ollama installed ${h.ollama.installed ? 'yes' : 'no'}`);
console.log('');
console.log('    Models to pull:');
for (const rec of r.recommendations) {
  console.log(`      ${rec.model.padEnd(20)} ~${rec.approxSizeGb.toFixed(1)} GB   ${rec.role}`);
}
console.log(`    Total download: ~${r.totalDownloadGb.toFixed(1)} GB`);
console.log('');

const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = (await rl.question('    Proceed? [y/N] ')).trim().toLowerCase();
rl.close();

if (answer !== 'y' && answer !== 'yes') {
  console.log('\n    Cancelled. Nothing was downloaded or installed.\n');
  process.exit(0);
}

if (!h.ollama.installed) {
  console.log('\n    Installing Ollama...');
  const installed = installOllama();
  if (!installed) {
    console.error(
      '\n    Could not install Ollama automatically. Install it from https://ollama.com/download,\n' +
        '    then run this command again.\n',
    );
    process.exit(1);
  }
}

for (const rec of r.recommendations) {
  console.log(`\n    Pulling ${rec.model} (~${rec.approxSizeGb.toFixed(1)} GB)...`);
  const pulled = spawnSync('ollama', ['pull', rec.model], { stdio: 'inherit', shell: true });
  if (pulled.status !== 0) {
    // One failed pull is not fatal: the roster degrades by role, and the router simply routes
    // around a role it cannot serve.
    console.error(`    Could not pull ${rec.model}. Skipping — ATLAS will route around it.`);
  }
}

console.log('\n    Done. Run "pnpm hw:probe" to confirm what is installed.\n');

function installOllama(): boolean {
  if (platform() === 'win32') {
    const result = spawnSync(
      'winget',
      ['install', '--id', 'Ollama.Ollama', '--silent', '--accept-package-agreements', '--accept-source-agreements'],
      { stdio: 'inherit', shell: true },
    );
    if (result.status !== 0) return false;
    // winget does not update this process's PATH, so verify through the shell it will use next.
    try {
      execSync('ollama --version', { stdio: 'ignore', shell: 'powershell.exe' });
      return true;
    } catch {
      console.log('\n    Ollama installed. Open a new terminal so PATH picks it up, then re-run.');
      return false;
    }
  }

  if (platform() === 'darwin') {
    return spawnSync('brew', ['install', 'ollama'], { stdio: 'inherit', shell: true }).status === 0;
  }

  return (
    spawnSync('sh', ['-c', 'curl -fsSL https://ollama.com/install.sh | sh'], {
      stdio: 'inherit',
    }).status === 0
  );
}

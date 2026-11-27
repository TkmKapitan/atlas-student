/**
 * `pnpm hw:probe` — what this machine can actually run.
 *
 * With `--benchmark` it goes further and measures the models that are installed, writing the
 * results to `benchmark_result` so the router ranks by evidence from this GPU rather than by a
 * guess about which model is best.
 */

import { isErr } from '@atlas/contracts';
import { AtlasApp } from '@atlas/services';
import { report } from './index.ts';
import { runBenchmarks, loadEnvFile } from '@atlas/services';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The cloud keys live in .env, as for the core: without them every cloud model is "not registered"
// and only the local ones are measured.
loadEnvFile(resolve(fileURLToPath(import.meta.url), '..', '..', '..', '..'));

const wantsBenchmark = process.argv.includes('--benchmark');
/** --cloud N: at most N cloud models (four requests each, from a free daily allowance). --fresh N: skip models measured in the last N days. */
const flag = (name: string): number | undefined => {
  const at = process.argv.indexOf(name);
  const value = at >= 0 ? Number(process.argv[at + 1]) : Number.NaN;
  return Number.isFinite(value) && value >= 0 ? value : undefined;
};
const cloudLimit = flag('--cloud');
/** --only a,b: just these models, by exact name. */
const onlyAt = process.argv.indexOf('--only');
const only = onlyAt >= 0 ? (process.argv[onlyAt + 1] ?? '').split(',').map((m) => m.trim()).filter(Boolean) : undefined;
const freshDays = flag('--fresh');

const r = await report();
const h = r.hardware;
const gb = (n: number) => `${n.toFixed(1)} GB`;

console.log('');
console.log('  HARDWARE');
console.log(`    CPU        ${h.cpu}`);
console.log(`    Threads    ${h.threads}`);
console.log(`    RAM        ${gb(h.ramGb)} (${gb(h.freeRamGb)} free)`);
console.log(`    GPU        ${h.gpu ? `${h.gpu.name} — ${gb(h.gpu.vramGb)} VRAM` : 'none detected'}`);
if (h.gpu?.computeCapability) console.log(`    Compute    ${h.gpu.computeCapability}`);
console.log(`    OS         ${h.os}`);

console.log('');
console.log('  OLLAMA');
console.log(`    Installed  ${h.ollama.installed ? 'yes' : 'no'}`);
console.log(`    Running    ${h.ollama.reachable ? 'yes' : 'no'}`);
if (h.ollama.models.length > 0) {
  console.log(`    Models     ${h.ollama.models.join(', ')}`);
}

if (h.gpu) {
  console.log('');
  console.log('  BUDGET');
  console.log(`    Usable VRAM after display, driver and KV cache: ${gb(r.usableVramGb)}`);
  console.log('    A model sized to the raw VRAM figure would spill to system RAM and run');
  console.log('    roughly ten times slower, so the roster below reserves headroom.');
}

console.log('');
console.log('  RECOMMENDED ROSTER');
for (const rec of r.recommendations) {
  console.log(`    ${rec.role.padEnd(11)} ${rec.model.padEnd(20)} ~${rec.approxSizeGb.toFixed(1)} GB`);
  console.log(`                ${rec.why}`);
}
console.log(`    Total download: ~${r.totalDownloadGb.toFixed(1)} GB`);

if (r.warnings.length > 0) {
  console.log('');
  console.log('  NOTES');
  for (const w of r.warnings) console.log(`    - ${w}`);
}

if (wantsBenchmark) {
  await benchmark();
} else {
  console.log('');
  console.log('  Add --benchmark to measure the models that are installed. It takes a few minutes');
  console.log('  and records the results, after which the router ranks by measurement rather than');
  console.log('  by the roster above, which is only a defensible guess.');
}

console.log('');
console.log('  ATLAS works fully without any of this — local AI adds explanation, grading and');
console.log('  question generation on top of a system that already plans and measures.');
console.log('');

async function benchmark(): Promise<void> {
  console.log('');
  console.log('  MEASURING');
  console.log('    Every score below is a comparison against an answer known before the model was');
  console.log('    asked — text drawn onto a page, values written in a passage, labels chosen by');
  console.log('    hand. No model grades another model.');
  console.log('');

  // Opens the real database, because the results have to outlive this process to be worth
  // anything: the registry reads them on every startup from here on.
  const opened = AtlasApp.open({ autoBackup: false });
  if (isErr(opened)) {
    console.error(`\n    Could not open the ATLAS data: ${opened.error.message}\n`);
    process.exitCode = 1;
    return;
  }
  const app = opened.value;

  try {
    const result = await runBenchmarks(app, {
      onProgress: (line) => console.log(`  ${line}`),
      ...(cloudLimit !== undefined ? { cloud: cloudLimit } : {}),
      ...(freshDays !== undefined ? { freshDays } : {}),
      ...(only && only.length > 0 ? { only } : {}),
    });
    if (isErr(result)) {
      console.error(`\n    Benchmark failed: ${result.error.message}\n`);
      process.exitCode = 1;
      return;
    }

    const { benchmarks, skipped, note } = result.value;
    if (note) {
      console.log('');
      console.log(`    ${note}`);
      return;
    }

    console.log('');
    console.log('  RESULTS');
    for (const b of benchmarks) {
      const quality = b.quality === null ? '   -' : `${Math.round(b.quality * 100)}%`.padStart(4);
      const speed = b.tokensPerSec === null ? '' : `  ${b.tokensPerSec.toFixed(1)} tok/s`;
      console.log(`    ${b.model.padEnd(24)} ${b.role.padEnd(11)} ${quality}${speed}`);
      for (const c of b.cases) {
        console.log(`        ${c.label.padEnd(30)} ${c.detail}`);
      }
      if (b.vramUsedGb !== null) {
        console.log(`        GPU memory in use while this ran: ${gb(b.vramUsedGb)} (approximate —`);
        console.log('        another model may still have been resident)');
      }
      if (b.error) console.log(`        FAILED: ${b.error}`);
    }

    for (const s of skipped) {
      console.log(`    ${s.model.padEnd(24)} skipped — ${s.reason}`);
    }

    console.log('');
    console.log('    Recorded. The router now prefers these models by measured quality for the');
    console.log('    role each was tested on.');
  } finally {
    app.close();
  }
}

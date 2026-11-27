/**
 * Hardware probe and local-model recommendation.
 *
 * The point of this tool is to replace a guess with a measurement. My training has a cutoff and
 * the local-model landscape moves monthly, so the roster written into `AI_ARCHITECTURE.md` is a
 * *defensible default*, not a benchmark result. What actually decides the roster is the VRAM on
 * this machine — and the number that matters is not "does the model load" but "does it load
 * **with its KV cache** and still run at an interactive speed".
 *
 * The rule that does most of the work: a model whose weights nearly fill VRAM will load, spill
 * to system RAM, and drop to a fraction of its speed. That is not "a bit slower" — it makes
 * interactive tutoring unusable. So the recommendation reserves headroom rather than maximising
 * parameter count.
 */

import { execSync } from 'node:child_process';
import { cpus, totalmem, freemem, platform, release } from 'node:os';

export interface GpuInfo {
  readonly name: string;
  readonly vramGb: number;
  readonly driver: string | null;
  readonly computeCapability: string | null;
}

export interface HardwareProfile {
  readonly cpu: string;
  readonly cores: number;
  readonly threads: number;
  readonly ramGb: number;
  readonly freeRamGb: number;
  readonly gpu: GpuInfo | null;
  readonly os: string;
  readonly ollama: { installed: boolean; reachable: boolean; models: string[] };
}

export interface ModelRecommendation {
  readonly role: 'reasoning' | 'vision_ocr' | 'light' | 'embedding';
  readonly model: string;
  readonly approxSizeGb: number;
  readonly why: string;
}

export interface ProbeReport {
  readonly hardware: HardwareProfile;
  /** VRAM assumed available after display and driver overhead. */
  readonly usableVramGb: number;
  readonly recommendations: readonly ModelRecommendation[];
  readonly totalDownloadGb: number;
  readonly warnings: readonly string[];
}

const run = (command: string): string | null => {
  try {
    return execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 15_000 }).trim();
  } catch {
    return null;
  }
};

export function detectGpu(): GpuInfo | null {
  const nvidia = run(
    'nvidia-smi --query-gpu=name,memory.total,driver_version,compute_cap --format=csv,noheader,nounits',
  );
  if (!nvidia) return null;

  const [name, vramMb, driver, cc] = nvidia.split('\n')[0]!.split(',').map((s) => s.trim());
  if (!name || !vramMb) return null;

  return {
    name,
    vramGb: Number(vramMb) / 1024,
    driver: driver ?? null,
    computeCapability: cc ?? null,
  };
}

export async function detectOllama(
  baseUrl = process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434',
): Promise<HardwareProfile['ollama']> {
  const installed = run('ollama --version') !== null;
  try {
    const response = await fetch(`${baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return { installed, reachable: false, models: [] };
    const body = (await response.json()) as { models?: { name: string }[] };
    return { installed, reachable: true, models: (body.models ?? []).map((m) => m.name) };
  } catch {
    return { installed, reachable: false, models: [] };
  }
}

export async function probe(): Promise<HardwareProfile> {
  const cpuList = cpus();
  return {
    cpu: cpuList[0]?.model.trim() ?? 'unknown',
    // `os.cpus()` reports logical processors; physical core count is not portably available.
    cores: Math.max(1, Math.floor(cpuList.length / 2)),
    threads: cpuList.length,
    ramGb: totalmem() / 1024 ** 3,
    freeRamGb: freemem() / 1024 ** 3,
    gpu: detectGpu(),
    os: `${platform()} ${release()}`,
    ollama: await detectOllama(),
  };
}

/**
 * Reserve for the display, the driver and the KV cache.
 *
 * ~1 GB goes to the desktop and driver on Windows; the rest of the reservation is context.
 * A 16k-token cache on a 7–8B model is roughly 1–2 GB, and running out of it mid-generation is
 * exactly the spill this whole calculation exists to avoid.
 */
export function usableVram(vramGb: number): number {
  return Math.max(0, vramGb - 1.0 - Math.min(2.0, vramGb * 0.18));
}

/**
 * Pick a roster for the measured VRAM.
 *
 * Deliberately conservative: the largest model that fits with headroom, never the largest that
 * technically loads. Every entry names a concrete Ollama tag so `ai:setup` can pull it, and the
 * sizes are Q4_K_M quantisations.
 */
export function recommend(usableGb: number): ModelRecommendation[] {
  const out: ModelRecommendation[] = [];

  if (usableGb >= 8.5) {
    out.push({
      role: 'reasoning',
      model: 'qwen3:14b',
      approxSizeGb: 9.0,
      why: 'enough headroom for a 14B at Q4 with a working KV cache',
    });
  } else if (usableGb >= 4.6) {
    out.push({
      role: 'reasoning',
      model: 'qwen3:8b',
      approxSizeGb: 5.2,
      why: 'strongest reasoning that fits with its KV cache; a 14B would spill to RAM and run ~10× slower',
    });
  } else if (usableGb >= 2.4) {
    out.push({
      role: 'reasoning',
      model: 'qwen3:4b',
      approxSizeGb: 2.6,
      why: 'the largest model this GPU can hold without spilling',
    });
  } else {
    out.push({
      role: 'reasoning',
      model: 'qwen3:1.7b',
      approxSizeGb: 1.4,
      why: 'CPU-or-tiny-GPU fallback; expect modest quality on multi-step reasoning',
    });
  }

  if (usableGb >= 5.4) {
    out.push({
      role: 'vision_ocr',
      model: 'qwen2.5vl:7b',
      approxSizeGb: 6.0,
      why: 'handwriting, LaTeX and diagram reading — the strongest maths-capable VLM that fits',
    });
  } else if (usableGb >= 2.8) {
    out.push({
      role: 'vision_ocr',
      model: 'qwen2.5vl:3b',
      approxSizeGb: 3.2,
      why: 'smaller VLM; expect more low-confidence handwriting results that ask you to confirm',
    });
  }

  out.push({
    role: 'light',
    model: 'qwen3:1.7b',
    approxSizeGb: 1.4,
    why: 'classification, tagging and short rewrites — fast, and cheap to keep resident',
  });

  out.push({
    role: 'embedding',
    model: 'nomic-embed-text',
    approxSizeGb: 0.3,
    why: 'retrieval over your own documents; small enough to stay loaded permanently',
  });

  return out;
}

export async function report(): Promise<ProbeReport> {
  const hardware = await probe();
  const vram = hardware.gpu?.vramGb ?? 0;
  const usable = usableVram(vram);
  const recommendations = recommend(usable);
  const warnings: string[] = [];

  if (!hardware.gpu) {
    warnings.push(
      'No NVIDIA GPU detected. Local inference will run on the CPU — usable for classification, painfully slow for tutoring.',
    );
  } else if (vram < 6) {
    warnings.push(
      `Only ${vram.toFixed(1)} GB of VRAM. Vision OCR will be limited; consider enabling cloud escalation for handwriting.`,
    );
  }

  if (hardware.ramGb < 16) {
    warnings.push(
      `${hardware.ramGb.toFixed(1)} GB of system RAM. Close other applications before long study sessions.`,
    );
  }

  // Only one model fits in VRAM at a time at this size, so the router controls residency
  // rather than letting callers thrash weights between roles.
  if (vram > 0 && vram < 12) {
    warnings.push(
      'Only one model fits in VRAM at a time. ATLAS batches same-model work and manages keep_alive to avoid reload thrash.',
    );
  }

  if (!hardware.ollama.installed) {
    warnings.push('Ollama is not installed. Run "pnpm ai:setup" to install it and pull the roster.');
  } else if (!hardware.ollama.reachable) {
    warnings.push('Ollama is installed but not running. Start it, then re-run this probe.');
  }

  return {
    hardware,
    usableVramGb: usable,
    recommendations,
    totalDownloadGb: recommendations.reduce((a, r) => a + r.approxSizeGb, 0),
    warnings,
  };
}

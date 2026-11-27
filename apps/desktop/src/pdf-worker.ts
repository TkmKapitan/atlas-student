/**
 * The pdf.js worker — the legacy build, like the page side in `pdf.tsx`.
 *
 * pdfjs-dist's modern build assumes the newest JavaScript (`Map.prototype.getOrInsertComputed`,
 * `Math.sumPrecise`, …) and has no fallback of its own. This application ships on Electron 38
 * (Chromium 140, V8 14.0), which has neither. The first one stopped every document from opening;
 * the second was quieter and worse: every font a page embeds is rebuilt with `Math.sumPrecise`,
 * the call threw, and pdf.js drew the page in a substitute font — so a textbook's ≥, ∞ and set
 * braces came out as "Ú", "q" and "5 … 6", with nothing on screen saying anything was wrong.
 *
 * The legacy build carries polyfills for all of it, in whichever realm it runs — and a worker is
 * its own realm, which is why this file exists rather than a polyfill on the main thread.
 */
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';

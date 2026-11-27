/**
 * HTML, plain text and Markdown.
 *
 * HTML is handled with a small purpose-built extractor rather than a DOM library: the job is to
 * recover readable text and heading structure from a course page, not to render it. Scripts,
 * styles and navigation are removed first — a university page is mostly chrome, and feeding
 * that to an extraction model buys nothing but tokens and noise.
 */

import { normaliseText, type ParsedDocument } from './types.ts';

const BLOCK_TAGS =
  /<\/?(p|div|section|article|header|footer|li|tr|h[1-6]|br|hr|table|blockquote|pre)\b[^>]*>/gi;

/** Removed entirely, contents included. */
const DROP_NAMES = new Set(['script', 'style', 'noscript', 'svg', 'iframe', 'nav', 'form', 'template']);

/**
 * Comments and the dropped elements, removed in one forward pass.
 *
 * Written as a scan rather than as `<(script|…)>[\s\S]*?</\1>`: on a page with thousands of
 * unclosed `<style>` or `<!--`, that regex retries the rest of the page from every one of them
 * and a few megabytes hold the process for minutes. Here every search starts where the last one
 * ended; an element that never closes takes the rest of the page with it.
 */
function stripNoise(raw: string): string {
  const out: string[] = [];
  const open = /<!--|<([a-z]+)\b[^>]*>/gi;
  let at = 0;
  for (;;) {
    open.lastIndex = at;
    const m = open.exec(raw);
    if (!m) break;
    if (m[0] === '<!--') {
      out.push(raw.slice(at, m.index));
      const end = raw.indexOf('-->', open.lastIndex);
      if (end === -1) return out.join(' ');
      at = end + 3;
      continue;
    }
    const name = (m[1] ?? '').toLowerCase();
    if (!DROP_NAMES.has(name)) {
      out.push(raw.slice(at, open.lastIndex));
      at = open.lastIndex;
      continue;
    }
    out.push(raw.slice(at, m.index), ' ');
    const close = new RegExp(`</${name}\\s*>`, 'gi');
    close.lastIndex = open.lastIndex;
    const c = close.exec(raw);
    if (!c) return out.join('');
    at = close.lastIndex;
  }
  out.push(raw.slice(at));
  return out.join('');
}

/**
 * Every remaining tag replaced, in one pass: a heading opens two new lines (so the structure
 * survives), a block tag one, anything else a space. A `<` that never closes ends the text.
 */
function tagsToText(html: string): string {
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const lt = html.indexOf('<', at);
    if (lt === -1) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, lt));
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) break;
    const tag = html.slice(lt, gt + 1);
    out.push(/^<h[1-6]\b/i.test(tag) ? '\n\n' : (BLOCK_TAGS.lastIndex = 0, BLOCK_TAGS.test(tag)) ? '\n' : ' ');
    at = gt + 1;
  }
  return out.join('');
}

/** The page's title: the first `<title>`, up to its closing tag (searched once, forwards). */
function titleOf(raw: string): string | null {
  const open = /<title\b[^>]*>/i.exec(raw);
  if (!open) return null;
  const from = open.index + open[0].length;
  const close = /<\/title\s*>/gi;
  close.lastIndex = from;
  const c = close.exec(raw);
  return c ? raw.slice(from, c.index).trim() : null;
}

export function parseHtml(data: Uint8Array): ParsedDocument {
  const raw = Buffer.from(data).toString('utf8');

  const title = titleOf(raw);

  const text = normaliseText(
    decodeEntities(
      tagsToText(stripNoise(raw)),
    ),
  );

  return {
    kind: 'html',
    pages: text ? [{ pageNo: 1, text, needsOcr: false }] : [],
    title: title && title.length > 0 ? decodeEntities(title) : null,
    meta: { characters: text.length },
    pagesNeedingOcr: [],
  };
}

export function parseText(data: Uint8Array, kind: 'text' | 'markdown' = 'text'): ParsedDocument {
  const text = normaliseText(Buffer.from(data).toString('utf8'));
  const heading = kind === 'markdown' ? /^#\s+(.+)$/m.exec(text)?.[1]?.trim() : undefined;

  return {
    kind,
    pages: text ? [{ pageNo: 1, text, needsOcr: false }] : [],
    title: heading ?? null,
    meta: { characters: text.length },
    pagesNeedingOcr: [],
  };
}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘',
  ldquo: '“', rdquo: '”', deg: '°', times: '×', divide: '÷',
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => safeChar(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeChar(parseInt(hex, 16)))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED[name.toLowerCase()] ?? match);
}

function safeChar(code: number): string {
  // A malformed entity must not become a crash or a lone surrogate.
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

export const looksLikeHtml = (data: Uint8Array): boolean => {
  const head = Buffer.from(data.subarray(0, 1024)).toString('utf8').toLowerCase();
  return /<!doctype html|<html\b|<head\b|<body\b/.test(head);
};

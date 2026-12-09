import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { parseMarkdown, safeUrl, type Block, type BlockStyle, type Inline, type NoteColor } from '@atlas/kernel/markdown';
import { api } from './api.ts';
import { t } from './i18n.ts';

/**
 * A note editor that works like a word processor: what is on the screen is the note, formatted —
 * bold is bold, a colour is a colour, a clip is the picture — and there is no markup to look at.
 *
 * Underneath, the note is still the kernel's Markdown (with its `{color=… bg=… size=…}…{/}` spans
 * and `{:align=… line=… indent=…}` paragraphs), so it reads the same on the phone, syncs as text
 * and searches as words. The editor turns that text into elements and back:
 *
 *   - into the page, every node is made with `createElement` from the kernel's parsed tree, and
 *     every attribute value has already passed the parser's patterns or its URL allowlist; there
 *     is no `innerHTML` anywhere, so a note from a synced device or a PDF cannot become markup;
 *   - out of the page, only what the editor understands is read back — bold, italic, underline,
 *     strike, a hex colour, a highlight, a size, a link through `safeUrl`, a picture — and
 *     everything else (a pasted page's classes, scripts, event handlers) is simply not carried;
 *   - pasted HTML is parsed in an inert document, written out as Markdown by the same reader, and
 *     only then put into the note, so it is held to the same rules as anything typed.
 */

const SWATCH: Readonly<Record<NoteColor, string>> = {
  red: '#ff7a8a',
  orange: '#ffae66',
  yellow: '#ffd166',
  green: '#5fd69c',
  blue: '#7ab4ff',
  purple: '#c49bff',
  gray: '#9aa3b8',
};

/** The colours offered, as in a word processor's palette: dark row, mid row, light row. */
const TEXT_COLORS = [
  '#000000', '#434343', '#666666', '#999999', '#cccccc', '#ffffff',
  '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#2980b9', '#8e44ad',
  '#ff7a8a', '#ffae66', '#ffd166', '#5fd69c', '#7ab4ff', '#c49bff',
];
const HIGHLIGHTS = ['#fff59d', '#ffe082', '#c5e1a5', '#80deea', '#90caf9', '#f48fb1', '#ce93d8', '#bcaaa4', '#e0e0e0'];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const LINES = [1, 1.15, 1.5, 2];
const BASE_SIZE = 14;
/**
 * A zero-width space: the place a size waits in until the next letter is typed — a word processor
 * keeps that size for the caret; a page needs a character to hang it on. Never saved.
 */
const ZW = '\u200B';
const ZW_ALL = /\u200B/g;

// Colours that mean "take the colour off": applied with the browser's own command so the undo
// history stays whole, then found and removed.
const NO_COLOR = '#010203';
const NO_HIGHLIGHT = '#010204';

// --- Markdown → elements -----------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, children: readonly Node[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const child of children) node.append(child);
  return node;
}

function textNodes(text: string): Node[] {
  const out: Node[] = [];
  text.split('\n').forEach((part, i) => {
    if (i > 0) out.push(document.createElement('br'));
    if (part.length > 0) out.push(document.createTextNode(part));
  });
  return out;
}

function inlineNodes(nodes: readonly Inline[]): Node[] {
  const out: Node[] = [];
  for (const node of nodes) {
    switch (node.kind) {
      case 'text':
        out.push(...textNodes(node.text));
        break;
      case 'strong':
        out.push(el('b', inlineNodes(node.children)));
        break;
      case 'em':
        out.push(el('i', inlineNodes(node.children)));
        break;
      case 'strike':
        out.push(el('s', inlineNodes(node.children)));
        break;
      case 'underline':
        out.push(el('u', inlineNodes(node.children)));
        break;
      case 'mark':
        out.push(el('mark', inlineNodes(node.children)));
        break;
      case 'color': {
        const span = el('span', inlineNodes(node.children));
        span.style.color = SWATCH[node.color];
        out.push(span);
        break;
      }
      case 'style': {
        const span = el('span', inlineNodes(node.children));
        if (node.color) span.style.color = node.color;
        if (node.bg) span.style.backgroundColor = node.bg;
        if (node.size) span.style.fontSize = `${node.size}px`;
        if (node.note) {
          span.dataset['note'] = node.note;
          span.title = node.note;
          span.className = 'note-comment';
        }
        out.push(span);
        break;
      }
      case 'code': {
        const code = el('code');
        code.textContent = node.text;
        out.push(code);
        break;
      }
      case 'wikiLink': {
        const span = el('span');
        span.className = 'wiki-ref';
        span.contentEditable = 'false';
        span.dataset['target'] = node.target;
        span.textContent = node.label;
        out.push(span);
        break;
      }
      case 'tag': {
        const span = el('span');
        span.className = 'tag-ref';
        span.contentEditable = 'false';
        span.dataset['tag'] = node.name;
        span.textContent = `#${node.name}`;
        out.push(span);
        break;
      }
      case 'link': {
        const a = el('a', textNodes(node.label));
        a.setAttribute('href', node.href);
        out.push(a);
        break;
      }
      case 'image': {
        const img = el('img');
        img.setAttribute('src', node.src);
        img.alt = node.alt;
        img.className = 'note-image';
        out.push(img);
        break;
      }
    }
  }
  return out;
}

function applyBlockStyle(node: HTMLElement, style: BlockStyle | undefined): void {
  if (!style) return;
  if (style.align) node.style.textAlign = style.align;
  if (style.line) node.style.lineHeight = String(style.line);
  if (style.indent > 0) setIndent(node, style.indent);
}

function setIndent(node: HTMLElement, indent: number): void {
  if (indent > 0) {
    node.dataset['indent'] = String(indent);
    node.style.marginLeft = `${indent * 2}em`;
  } else {
    delete node.dataset['indent'];
    node.style.marginLeft = '';
  }
}

function blockNodes(blocks: readonly Block[]): Node[] {
  const out: Node[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case 'heading': {
        const h = el((['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[block.level - 1] ?? 'h6', inlineNodes(block.children));
        applyBlockStyle(h, block.style);
        out.push(h);
        break;
      }
      case 'paragraph': {
        const children = inlineNodes(block.children);
        const div = el('div', children.length > 0 ? children : [el('br')]);
        applyBlockStyle(div, block.style);
        out.push(div);
        break;
      }
      case 'quote':
        out.push(el('blockquote', blockNodes(block.blocks)));
        break;
      case 'code': {
        const pre = el('pre');
        pre.textContent = block.text;
        out.push(pre);
        break;
      }
      case 'rule':
        out.push(el('hr'));
        break;
      case 'list': {
        const list = block.ordered ? el('ol') : el('ul');
        if (block.ordered && block.start !== 1) list.setAttribute('start', String(block.start));
        const tasks = block.items.some((item) => item.checked !== null);
        if (tasks) list.className = 'checklist';
        for (const item of block.items) {
          const li = el('li');
          if (item.checked) li.dataset['checked'] = 'true';
          let first = true;
          for (const inner of item.blocks) {
            if (inner.kind === 'paragraph') {
              if (!first) li.append(el('br'));
              li.append(...inlineNodes(inner.children));
            } else {
              li.append(...blockNodes([inner]));
            }
            first = false;
          }
          if (li.childNodes.length === 0) li.append(el('br'));
          list.append(li);
        }
        out.push(list);
        break;
      }
      case 'table': {
        const table = el('table');
        const row = (cells: readonly (readonly Inline[])[], tag: 'th' | 'td') => el('tr', cells.map((cell) => el(tag, inlineNodes(cell))));
        table.append(el('thead', [row(block.header, 'th')]), el('tbody', block.rows.map((r) => row(r, 'td'))));
        out.push(table);
        break;
      }
    }
  }
  return out;
}

export function markdownToNodes(source: string): Node[] {
  return blockNodes(parseMarkdown(source));
}

// --- elements → Markdown -----------------------------------------------------------------------

interface Fmt {
  b: boolean;
  i: boolean;
  u: boolean;
  s: boolean;
  mark: boolean;
  code: boolean;
  color: string | null;
  bg: string | null;
  size: number | null;
  note: string | null;
  href: string | null;
}

type Run = { kind: 'text'; text: string; fmt: Fmt } | { kind: 'image'; src: string; alt: string } | { kind: 'raw'; md: string } | { kind: 'br' };

const PLAIN: Fmt = { b: false, i: false, u: false, s: false, mark: false, code: false, color: null, bg: null, size: null, note: null, href: null };
const BLOCK_TAGS = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'HR', 'TABLE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN']);

/** A CSS colour as six hex digits, or null for none or one this editor cannot carry. */
export function hexColor(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(v) ?? /^#([0-9a-f]{3})$/.exec(v);
  if (hex) {
    const h = hex[1] ?? '';
    return h.length === 3 ? `#${[...h].map((c) => c + c).join('')}` : `#${h}`;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(v);
  if (!rgb) return null;
  const alpha = rgb[4];
  if (alpha !== undefined && (alpha.endsWith('%') ? Number(alpha.slice(0, -1)) : Number(alpha)) === 0) return null;
  return `#${[rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('')}`;
}

function pxSize(value: string): number | null {
  const m = /^([\d.]+)(px|pt)$/.exec(value.trim());
  if (!m) return null;
  const px = Number(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1);
  return Number.isFinite(px) ? Math.min(72, Math.max(8, Math.round(px))) : null;
}

function fmtOf(node: HTMLElement, parent: Fmt): Fmt {
  const f: Fmt = { ...parent };
  switch (node.tagName) {
    case 'B':
    case 'STRONG':
      f.b = true;
      break;
    case 'I':
    case 'EM':
      f.i = true;
      break;
    case 'U':
    case 'INS':
      f.u = true;
      break;
    case 'S':
    case 'STRIKE':
    case 'DEL':
      f.s = true;
      break;
    case 'MARK':
      f.mark = true;
      break;
    case 'CODE':
      f.code = true;
      break;
    case 'A':
      f.href = safeUrl(node.getAttribute('href') ?? '');
      break;
    case 'FONT': {
      const color = hexColor(node.getAttribute('color'));
      if (color) f.color = color;
      break;
    }
  }
  const style = node.style;
  const weight = style.fontWeight;
  if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) f.b = true;
  else if (weight === 'normal' || (weight !== '' && Number(weight) < 600)) f.b = false;
  if (style.fontStyle === 'italic') f.i = true;
  else if (style.fontStyle === 'normal') f.i = false;
  const deco = `${style.textDecorationLine} ${style.textDecoration}`;
  if (deco.includes('underline')) f.u = true;
  if (deco.includes('line-through')) f.s = true;
  const color = hexColor(style.color);
  if (color) f.color = color;
  const bg = hexColor(style.backgroundColor);
  if (bg) f.bg = bg;
  const size = style.fontSize ? pxSize(style.fontSize) : null;
  if (size) f.size = size;
  const note = node.dataset['note'];
  if (note) f.note = note.replace(/["{}\n\\]/g, ' ').trim().slice(0, 500) || null;
  return f;
}

function collectRuns(node: Node, fmt: Fmt, runs: Run[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent ?? '').replace(ZW_ALL, '').replace(/ /g, ' ').replace(/[\r\n]+/g, ' ');
    if (text.length > 0) runs.push({ kind: 'text', text, fmt });
    return;
  }
  if (!(node instanceof HTMLElement)) return;
  if (node.tagName === 'BR') {
    runs.push({ kind: 'br' });
    return;
  }
  if (node.tagName === 'IMG') {
    const src = safeUrl(node.getAttribute('src') ?? '');
    if (src) runs.push({ kind: 'image', src, alt: (node.getAttribute('alt') ?? '').replace(/[\]\n]/g, ' ').trim() });
    return;
  }
  if (node.classList.contains('wiki-ref') && node.dataset['target']) {
    const target = node.dataset['target'].replace(/[\]|\n]/g, ' ').trim().slice(0, 120);
    const label = (node.textContent ?? '').replace(/[\]|\n]/g, ' ').trim().slice(0, 120);
    if (target) runs.push({ kind: 'raw', md: label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]` });
    return;
  }
  if (node.classList.contains('tag-ref') && node.dataset['tag']) {
    runs.push({ kind: 'raw', md: `#${node.dataset['tag'].replace(/[^\p{L}\p{N}_/-]/gu, '')}` });
    return;
  }
  if (['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'SVG', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA'].includes(node.tagName)) return;
  const inner = fmtOf(node, fmt);
  const block = BLOCK_TAGS.has(node.tagName);
  if (block && runs.length > 0 && runs[runs.length - 1]?.kind !== 'br') runs.push({ kind: 'br' });
  node.childNodes.forEach((child) => collectRuns(child, inner, runs));
  if (block && runs.length > 0 && runs[runs.length - 1]?.kind !== 'br') runs.push({ kind: 'br' });
}

/** Characters that would be read as markup, escaped so the words come back as typed. */
function escapeText(text: string): string {
  // A [[link]] typed into the editor stays a link to another note, and a #tag stays a tag.
  const wiki = /\[\[[^\]|\n]{1,120}(?:\|[^\]\n]{1,120})?\]\]/g;
  let out = '';
  let from = 0;
  for (const m of text.matchAll(wiki)) {
    out += escapePlain(text.slice(from, m.index)) + m[0];
    from = (m.index ?? 0) + m[0].length;
  }
  return out + escapePlain(text.slice(from));
}

function escapePlain(text: string): string {
  let out = text.replace(/[\\`*_[\]{}|]/g, (c) => `\\${c}`).replace(/!(?=\\\[)/g, '\\!');
  out = out.replace(/#(?![\p{L}\p{N}])/gu, '\\#');
  // Doubled =, + and ~ are marks; a single one is only risky beside another mark.
  out = out.replace(/[=+~]/g, (c, i: number, all: string) => (all[i - 1] === c || all[i + 1] === c || i === 0 || i === all.length - 1 ? `\\${c}` : c));
  return out;
}

const sameFmt = (a: Fmt, b: Fmt): boolean =>
  a.b === b.b && a.i === b.i && a.u === b.u && a.s === b.s && a.mark === b.mark && a.code === b.code && a.color === b.color && a.bg === b.bg && a.size === b.size && a.note === b.note && a.href === b.href;

function wrapRun(text: string, f: Fmt): string {
  if (f.code) {
    const ticks = text.includes('`') ? '``' : '`';
    const code = `${ticks}${text.includes('`') ? ` ${text} ` : text}${ticks}`;
    return f.href ? `[${text.replace(/[\]\n]/g, ' ')}](${f.href})` : code;
  }
  // Spaces stay outside the marks: `** x**` is not bold in Markdown.
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  const lead = m?.[1] ?? '';
  let core = m?.[2] ?? '';
  const trail = m?.[3] ?? '';
  if (core.length === 0) return text;
  let out = f.href ? `[${core.replace(/[\]\n]/g, ' ')}](${f.href})` : escapeText(core);
  let after = '';
  // A mark character at the very end of a marked run would close the mark early; keep it outside.
  if (!f.href && /\\[*_~=+`]$/.test(out)) {
    after = out.slice(-2);
    out = out.slice(0, -2);
    core = core.slice(0, -1);
    if (core.trim().length === 0) return lead + out + after + trail;
  }
  const attrs = [
    f.color ? `color=${f.color}` : '',
    f.bg ? `bg=${f.bg}` : '',
    f.size && f.size !== BASE_SIZE ? `size=${f.size}` : '',
    f.note ? `note="${f.note}"` : '',
  ].filter(Boolean);
  if (attrs.length > 0) out = `{${attrs.join(' ')}}${out}{/}`;
  if (f.u) out = `++${out}++`;
  if (f.mark) out = `==${out}==`;
  if (f.s) out = `~~${out}~~`;
  if (f.b && f.i) out = `***${out}***`;
  else if (f.b) out = `**${out}**`;
  else if (f.i) out = `*${out}*`;
  return lead + out + after + trail;
}

/** Runs as lines of Markdown; a line that would start a list, quote or heading is escaped. */
function runsToLines(runs: readonly Run[]): string[] {
  // Adjacent runs that look the same are one run, so a word is not cut into marked pieces.
  const merged: Run[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (run.kind === 'text' && last?.kind === 'text' && sameFmt(last.fmt, run.fmt)) {
      merged[merged.length - 1] = { ...last, text: last.text + run.text };
    } else {
      merged.push(run);
    }
  }
  const lines: string[] = [''];
  for (const run of merged) {
    if (run.kind === 'br') {
      lines.push('');
      continue;
    }
    const piece =
      run.kind === 'text' ? wrapRun(run.text, run.fmt) : run.kind === 'image' ? `![${run.alt}](${run.src})` : run.md;
    lines[lines.length - 1] += piece;
  }
  // A trailing <br> is how the browser keeps an empty line open; it is not a line of its own.
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => line.replace(/^(\s*)([-+>]|\d{1,9}[.)])(?=\s|$)/, (_m, sp: string, mark: string) => `${sp}${mark.replace(/([-+>.)])$/, '\\$1')}`).trimEnd());
}

function blockStyleOf(node: HTMLElement): string {
  const attrs: string[] = [];
  const align = node.style.textAlign;
  if (align === 'center' || align === 'right' || align === 'justify') attrs.push(`align=${align}`);
  const line = Number(node.style.lineHeight);
  const nearest = LINES.reduce((best, l) => (Math.abs(l - line) < Math.abs(best - line) ? l : best), 1);
  if (node.style.lineHeight && Number.isFinite(line) && nearest !== 1) attrs.push(`line=${nearest}`);
  const indent = Number(node.dataset['indent'] ?? 0);
  if (indent >= 1 && indent <= 8) attrs.push(`indent=${Math.round(indent)}`);
  return attrs.join(' ');
}

function hasBlockChild(node: HTMLElement): boolean {
  return [...node.children].some((child) => BLOCK_TAGS.has(child.tagName));
}

function listToMarkdown(list: HTMLElement, depth: string): string[] {
  const ordered = list.tagName === 'OL';
  const tasks = list.classList.contains('checklist');
  const lines: string[] = [];
  let n = Number(list.getAttribute('start') ?? 1) || 1;
  for (const child of [...list.children]) {
    if (child.tagName === 'UL' || child.tagName === 'OL') {
      // A list the browser indented sits beside the items, not inside one: it belongs to the item above.
      lines.push(...listToMarkdown(child as HTMLElement, `${depth}  `));
      continue;
    }
    if (child.tagName !== 'LI') continue;
    const li = child as HTMLElement;
    const runs: Run[] = [];
    const nested: HTMLElement[] = [];
    li.childNodes.forEach((part) => {
      if (part instanceof HTMLElement && (part.tagName === 'UL' || part.tagName === 'OL')) nested.push(part);
      else collectRuns(part, PLAIN, runs);
    });
    while (runs[runs.length - 1]?.kind === 'br') runs.pop();
    const text = runsToLines(runs);
    const marker = ordered ? `${n}.` : '-';
    const box = tasks ? (li.dataset['checked'] === 'true' ? '[x] ' : '[ ] ') : '';
    lines.push(`${depth}${marker} ${box}${text[0] ?? ''}`);
    { const last = lines[lines.length - 1]!; const cut = last.trimEnd(); if (cut.length < last.length) lines[lines.length - 1] = cut + (tasks ? ' ' : ''); }
    for (const more of text.slice(1)) lines.push(`${depth}  ${more}`);
    for (const sub of nested) lines.push(...listToMarkdown(sub, `${depth}  `));
    n += 1;
  }
  return lines;
}

/** The nearest box that scrolls on its own around a node — short of the screen (`.main`) itself. */
function ownScroller(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (el.classList.contains('main')) return null;
    const overflow = getComputedStyle(el).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}

function blocksToMarkdown(container: Node): string[] {
  const out: string[] = [];
  let loose: Run[] = [];
  const flushLoose = () => {
    if (loose.length === 0) return;
    const lines = runsToLines(loose);
    loose = [];
    if (lines.some((l) => l.trim().length > 0)) out.push(lines.join('\n'));
  };
  container.childNodes.forEach((node) => {
    if (!(node instanceof HTMLElement) || !BLOCK_TAGS.has(node.tagName)) {
      collectRuns(node, PLAIN, loose);
      return;
    }
    flushLoose();
    const tag = node.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const runs: Run[] = [];
      node.childNodes.forEach((part) => collectRuns(part, PLAIN, runs));
      const text = runsToLines(runs).join(' ').trim();
      const style = blockStyleOf(node);
      if (text.length > 0) out.push(`${'#'.repeat(Number(tag[1]))} ${style ? `{:${style}} ` : ''}${text.replace(/^\\?([-+>])/, '\\$1')}`);
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      out.push(listToMarkdown(node, '').join('\n'));
      return;
    }
    if (tag === 'BLOCKQUOTE') {
      const inner = blocksToMarkdown(node).join('\n\n');
      if (inner.trim()) out.push(inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'));
      return;
    }
    if (tag === 'PRE') {
      const text = (node.textContent ?? '').replace(ZW_ALL, '').replace(/\n$/, '');
      const fence = text.includes('```') ? '~~~' : '```';
      out.push(`${fence}\n${text}\n${fence}`);
      return;
    }
    if (tag === 'HR') {
      out.push('---');
      return;
    }
    if (tag === 'TABLE') {
      const rows = [...node.querySelectorAll('tr')].map((tr) =>
        [...tr.children].map((cell) => {
          const runs: Run[] = [];
          cell.childNodes.forEach((part) => collectRuns(part, PLAIN, runs));
          return runsToLines(runs).join(' ').replace(/\|/g, '\\|').trim();
        }),
      );
      const width = Math.max(0, ...rows.map((r) => r.length));
      if (width === 0) return;
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
      out.push([line(rows[0] ?? []), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n'));
      return;
    }
    // A line: a <div> or <p>. One that holds other blocks (pasted pages nest them) is a container.
    if (hasBlockChild(node)) {
      out.push(...blocksToMarkdown(node));
      return;
    }
    const runs: Run[] = [];
    node.childNodes.forEach((part) => collectRuns(part, PLAIN, runs));
    const lines = runsToLines(runs);
    const style = blockStyleOf(node);
    const body = lines.join('\n');
    if (body.trim().length === 0) out.push(`{:${style}}`);
    else out.push(style ? `{:${style}} ${body}` : body);
  });
  flushLoose();
  return out;
}

export function nodesToMarkdown(root: Node): string {
  const blocks = blocksToMarkdown(root);
  // Empty lines at the very end are the cursor's resting place, not something written.
  while (blocks.length > 0 && blocks[blocks.length - 1] === '{:}') blocks.pop();
  return blocks.join('\n\n');
}

// --- the editor --------------------------------------------------------------------------------

function exec(command: string, value?: string): void {
  document.execCommand('styleWithCSS', false, 'true');
  document.execCommand(command, false, value);
}

/** Pick a picture, make it a PNG no wider than 1600 px, and store it as a clip. */
async function storeImage(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error(t('editor.pictureUnread'));
  const stored = await api.uploadClip(png, { width: canvas.width, height: canvas.height });
  return api.clipUrl(stored.mediaAssetId);
}

type Popup = null | 'color' | 'highlight' | 'link' | 'comment' | 'line';

export function RichEditor({
  value,
  onChange,
  onBlur,
  insertRef,
  placeholder,
  children,
  fail,
  linkTitles,
  onOpenLink,
  onOpenTag,
  onMakeCard,
  compact = false,
}: {
  value: string;
  onChange: (markdown: string) => void;
  onBlur?: () => void;
  /** Set by the editor: put Markdown (a clip, a quote) where the cursor was, as its own lines. */
  insertRef?: MutableRefObject<((markdown: string) => void) | null>;
  placeholder?: string;
  /** Extra buttons at the end of the toolbar. */
  children?: ReactNode;
  fail?: (e: unknown) => void;
  /** The notes a `[[` can link to, offered as the name is typed. Absent: no offer. */
  linkTitles?: readonly string[];
  /** A link to another note, clicked. */
  onOpenLink?: (target: string) => void;
  /** A #tag, clicked. */
  onOpenTag?: (tag: string) => void;
  /** A flashcard from the selected part of the note (its pictures and formatting kept). */
  onMakeCard?: (markdown: string) => void;
  /** One line of everyday tools, the rest behind ⋯ — for the narrow panel beside a page. */
  compact?: boolean;
}) {
  const [more, setMore] = useState(() => {
    try {
      return localStorage.getItem('atlas.editor.more') === '1';
    } catch {
      return false;
    }
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  /** An open `[[name`: where it started in its text node, what is typed so far, and where to show the list. */
  const [linking, setLinking] = useState<{ node: Text; start: number; query: string; pick: number; x: number; y: number } | null>(null);
  const linkOptions = useMemo(() => {
    if (!linking || !linkTitles) return [];
    const needle = linking.query.toLocaleLowerCase('tr');
    return linkTitles.filter((t) => t.toLocaleLowerCase('tr').includes(needle)).slice(0, 8);
  }, [linking, linkTitles]);

  /** After typing: is the cursor inside an unclosed `[[`? */
  const lookForLink = () => {
    if (!linkTitles) return;
    const sel = document.getSelection();
    const node = sel?.anchorNode;
    if (!sel || !sel.isCollapsed || !(node instanceof Text)) {
      setLinking(null);
      return;
    }
    const before = (node.textContent ?? '').slice(0, sel.anchorOffset);
    const open = /\[\[([^[\]\n]{0,80})$/.exec(before);
    if (!open) {
      setLinking(null);
      return;
    }
    const caret = sel.getRangeAt(0).getBoundingClientRect();
    const box = wrapRef.current?.getBoundingClientRect();
    setLinking((current) => ({
      node,
      start: open.index,
      query: open[1] ?? '',
      pick: current && current.node === node && current.start === open.index ? current.pick : 0,
      x: box ? caret.left - box.left : 0,
      y: box ? caret.bottom - box.top + 4 : 0,
    }));
  };

  /** Put a link to the chosen note in place of the typed `[[name`. */
  const chooseLink = (title: string) => {
    if (!linking) return;
    const sel = document.getSelection();
    const end = sel && sel.anchorNode === linking.node ? sel.anchorOffset : linking.start + 2 + linking.query.length;
    const range = document.createRange();
    range.setStart(linking.node, linking.start);
    range.setEnd(linking.node, Math.min(end, linking.node.length));
    range.deleteContents();
    const [ref] = inlineNodes([{ kind: 'wikiLink', target: title, label: title }]);
    const space = document.createTextNode('\u00a0');
    if (ref) {
      range.insertNode(space);
      range.insertNode(ref);
      const after = document.createRange();
      after.setStartAfter(space);
      after.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(after);
    }
    setLinking(null);
    emitNow();
  };
  const emitted = useRef<string | null>(null);
  const saved = useRef<Range | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [popup, setPopup] = useState<Popup>(null);
  const [field, setField] = useState('');
  const [custom, setCustom] = useState('#ff9800');
  const [size, setSize] = useState(BASE_SIZE);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [empty, setEmpty] = useState(value.trim().length === 0);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  // The text from outside (the note loaded, or changed elsewhere) is drawn; what the editor itself
  // just wrote out is not drawn again, or every keystroke would move the cursor to the start.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || value === emitted.current) return;
    emitted.current = value;
    root.replaceChildren(...markdownToNodes(value));
    setEmpty(value.trim().length === 0);
  }, [value]);

  const emit = () => {
    const root = rootRef.current;
    if (!root) return;
    const markdown = nodesToMarkdown(root);
    setEmpty(markdown.trim().length === 0 && !root.querySelector('img'));
    if (markdown === emitted.current) return;
    emitted.current = markdown;
    changeRef.current(markdown);
  };
  const emitSoon = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(emit, 250);
  };
  // Leaving (another note opened, the screen changed) cancels a write still waiting: by then the
  // owner may be showing a different note, and the text would land in it. Leaving the box has
  // already written it out (blur), so nothing typed is lost.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const emitNow = () => {
    if (timer.current) clearTimeout(timer.current);
    emit();
  };

  const inEditor = (range: Range | null): range is Range => !!range && !!rootRef.current?.contains(range.commonAncestorContainer);

  // Remember where the cursor was, so the toolbar's boxes and a clip from the page land there.
  useEffect(() => {
    const onSelection = () => {
      const sel = document.getSelection();
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      if (!inEditor(range)) return;
      saved.current = range.cloneRange();
      const states: Record<string, boolean> = {};
      for (const cmd of ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList', 'justifyLeft', 'justifyCenter', 'justifyRight', 'justifyFull']) {
        try {
          states[cmd] = document.queryCommandState(cmd);
        } catch {
          states[cmd] = false;
        }
      }
      setActive(states);
      rootRef.current?.querySelectorAll('span').forEach((span) => {
        if (span.textContent === ZW && !span.contains(range.startContainer)) span.remove();
      });
      const at = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;
      if (at) setSize(Math.round(parseFloat(getComputedStyle(at).fontSize)) || BASE_SIZE);
    };
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, []);

  const restore = (): boolean => {
    const root = rootRef.current;
    if (!root) return false;
    // Focused where it is: the screen stays on the page the student is clipping from.
    root.focus({ preventScroll: true });
    const range = saved.current;
    const sel = document.getSelection();
    if (!sel) return false;
    sel.removeAllRanges();
    if (inEditor(range)) {
      sel.addRange(range);
      return true;
    }
    const end = document.createRange();
    end.selectNodeContents(root);
    end.collapse(false);
    sel.addRange(end);
    return false;
  };

  /** The line (a direct child of the editor) holding a node. */
  const lineOf = (node: Node | null): HTMLElement | null => {
    const root = rootRef.current;
    let at: Node | null = node;
    while (at && at.parentNode !== root) at = at.parentNode;
    return at instanceof HTMLElement ? at : null;
  };

  /** The lines the selection touches, each made a line of its own first. */
  const selectedLines = (): HTMLElement[] => {
    const root = rootRef.current;
    const sel = document.getSelection();
    if (!root || !sel || sel.rangeCount === 0) return [];
    if ([...root.childNodes].some((n) => !(n instanceof HTMLElement && BLOCK_TAGS.has(n.tagName)))) exec('formatBlock', 'div');
    const range = sel.getRangeAt(0);
    return [...root.children].filter((child) => range.intersectsNode(child)) as HTMLElement[];
  };

  const run = (fn: () => void) => () => {
    restore();
    fn();
    emitNow();
  };

  /**
   * A size, the way a word processor gives one.
   *
   * With text selected, that text takes it (the browser's xxx-large is put in the size wanted).
   * With only a caret, nothing already written changes: the size waits at the caret, and what is
   * typed from there on is written in it — as in Word. (Pressing + and − before typing, again and
   * again, only changes the size that waits.)
   */
  const applySize = (px: number) => {
    restore();
    const root = rootRef.current;
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (root && selection && range && range.collapsed && root.contains(range.startContainer)) {
      const holder = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : (range.startContainer as HTMLElement);
      let waiting: HTMLSpanElement;
      let mark: Text;
      if (holder instanceof HTMLSpanElement && holder !== root && holder.textContent === ZW && holder.firstChild instanceof Text) {
        waiting = holder;
        mark = holder.firstChild;
      } else {
        waiting = document.createElement('span');
        mark = document.createTextNode(ZW);
        waiting.append(mark);
        range.insertNode(waiting);
      }
      // Set even at the base size, so typing inside larger text comes back down to it.
      waiting.style.fontSize = `${px}px`;
      const caret = document.createRange();
      caret.setStart(mark, mark.length);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
      saved.current = caret.cloneRange();
      setSize(px);
      return;
    }
    exec('fontSize', '7');
    root?.querySelectorAll<HTMLElement>('font[size="7"], span').forEach((node) => {
      if (node.tagName === 'FONT') {
        const span = document.createElement('span');
        span.style.fontSize = `${px}px`;
        span.append(...node.childNodes);
        node.replaceWith(span);
      } else if (node.style.fontSize === 'xxx-large' || node.style.fontSize === '-webkit-xxx-large') {
        node.style.fontSize = px === BASE_SIZE ? '' : `${px}px`;
      }
    });
    setSize(px);
    emitNow();
  };
  const stepSize = (dir: 1 | -1) => {
    const next = dir > 0 ? (SIZES.find((s) => s > size) ?? 72) : ([...SIZES].reverse().find((s) => s < size) ?? 8);
    applySize(next);
  };

  /** A colour, or (with the sentinel) none: the browser applies it, then the sentinel is taken off. */
  const applyColor = (kind: 'color' | 'highlight', color: string | null) => {
    restore();
    const sentinel = kind === 'color' ? NO_COLOR : NO_HIGHLIGHT;
    exec(kind === 'color' ? 'foreColor' : 'hiliteColor', color ?? sentinel);
    if (color === null) {
      rootRef.current?.querySelectorAll<HTMLElement>('span, font').forEach((node) => {
        if (kind === 'color' && (hexColor(node.style.color) === NO_COLOR || hexColor(node.getAttribute('color')) === NO_COLOR)) {
          node.style.color = '';
          node.removeAttribute('color');
        }
        if (kind === 'highlight' && hexColor(node.style.backgroundColor) === NO_HIGHLIGHT) node.style.backgroundColor = '';
        if (!node.getAttribute('style') && node.attributes.length <= 1 && node.tagName === 'SPAN') node.replaceWith(...node.childNodes);
      });
    }
    setPopup(null);
    emitNow();
  };

  const indent = (dir: 1 | -1) => {
    restore();
    const sel = document.getSelection();
    const inList = sel?.anchorNode && (sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('li');
    if (inList) {
      exec(dir > 0 ? 'indent' : 'outdent');
    } else {
      for (const line of selectedLines()) setIndent(line, Math.min(8, Math.max(0, Number(line.dataset['indent'] ?? 0) + dir)));
    }
    emitNow();
  };

  const setLine = (height: number) => {
    restore();
    for (const line of selectedLines()) line.style.lineHeight = height === 1 ? '' : String(height);
    setPopup(null);
    emitNow();
  };

  const checklist = () => {
    restore();
    const sel = document.getSelection();
    const at = sel?.anchorNode ? (sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    const list = at?.closest('ul');
    if (list && rootRef.current?.contains(list)) {
      if (list.classList.contains('checklist')) exec('insertUnorderedList');
      else list.classList.add('checklist');
    } else {
      exec('insertUnorderedList');
      const now = document.getSelection()?.anchorNode;
      const made = (now instanceof HTMLElement ? now : now?.parentElement)?.closest('ul');
      made?.classList.add('checklist');
    }
    emitNow();
  };

  const openField = (kind: 'link' | 'comment') => {
    const sel = document.getSelection();
    const at = sel?.anchorNode ? (sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    if (kind === 'link') setField(at?.closest('a')?.getAttribute('href') ?? 'https://');
    else setField(at?.closest<HTMLElement>('[data-note]')?.dataset['note'] ?? '');
    setPopup(kind);
  };

  const applyLink = (value = field) => {
    restore();
    const href = value.trim();
    if (href === '' || href === 'https://') {
      exec('unlink');
    } else {
      const safe = safeUrl(href);
      if (!safe) {
        fail?.(new Error(t('editor.badLink')));
        return;
      }
      const sel = document.getSelection();
      if (sel && sel.isCollapsed) exec('insertText', safe);
      const after = document.getSelection();
      if (after && after.isCollapsed && after.anchorNode?.nodeType === Node.TEXT_NODE) {
        const r = document.createRange();
        const end = after.anchorOffset;
        r.setStart(after.anchorNode, Math.max(0, end - safe.length));
        r.setEnd(after.anchorNode, end);
        after.removeAllRanges();
        after.addRange(r);
      }
      exec('createLink', safe);
    }
    setPopup(null);
    emitNow();
  };

  const applyComment = (value = field) => {
    restore();
    const text = value.replace(/["{}\n\\]/g, ' ').trim().slice(0, 500);
    const sel = document.getSelection();
    const at = sel?.anchorNode ? (sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    const existing = at?.closest<HTMLElement>('[data-note]');
    if (existing && rootRef.current?.contains(existing)) {
      if (text) {
        existing.dataset['note'] = text;
        existing.title = text;
      } else {
        existing.replaceWith(...existing.childNodes);
      }
    } else if (text && sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      const span = document.createElement('span');
      span.className = 'note-comment';
      span.dataset['note'] = text;
      span.title = text;
      span.append(range.extractContents());
      range.insertNode(span);
    }
    setPopup(null);
    emitNow();
  };

  /**
   * Markdown in at the cursor. `inline` (a paste) puts a single line inside the line being written;
   * otherwise (a clip, a quote, a picture) it goes in as lines of its own after that line.
   */
  const insertMarkdown = (markdown: string, inline = false) => {
    const root = rootRef.current;
    if (!root) return;
    const hadPlace = restore();
    const nodes = markdownToNodes(markdown);
    const sel = document.getSelection();
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const single = nodes.length === 1 && nodes[0] instanceof HTMLElement && nodes[0].tagName === 'DIV';
    if (inline && single && range && hadPlace) {
      const div = nodes[0] as HTMLElement;
      range.deleteContents();
      const parts = [...div.childNodes];
      const fragment = document.createDocumentFragment();
      fragment.append(...parts);
      const last = parts[parts.length - 1];
      range.insertNode(fragment);
      if (last) {
        range.setStartAfter(last);
        range.collapse(true);
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    } else {
      let anchor: Node | null = null;
      if (hadPlace && range) {
        if (range.endContainer === root) anchor = root.childNodes[range.endOffset] ?? null;
        else anchor = lineOf(range.endContainer)?.nextSibling ?? null;
      }
      for (const node of nodes) root.insertBefore(node, anchor);
      const last = nodes[nodes.length - 1];
      if (last && sel) {
        const after = document.createRange();
        after.setStartAfter(last);
        after.collapse(true);
        sel.removeAllRanges();
        sel.addRange(after);
        saved.current = after.cloneRange();
      }
      showInserted(nodes);
    }
    emitNow();
  };

  /**
   * Bring what was just put in onto the screen. A clip lands where the cursor was, which in a long
   * note is below the part being looked at — and a picture only has its height once it has loaded,
   * so it is scrolled to again then.
   */
  const showInserted = (nodes: readonly Node[]) => {
    const last = [...nodes].reverse().find((n): n is HTMLElement => n instanceof HTMLElement);
    if (!last) return;
    // Only the note's own scroller moves — never the screen, which would carry the page being
    // clipped from out of sight (scrollIntoView scrolls every ancestor).
    const reveal = () => {
      const box = ownScroller(last);
      if (!box) return;
      const r = last.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 12;
      else if (r.top < b.top) box.scrollTop -= b.top - r.top + 12;
    };
    requestAnimationFrame(reveal);
    for (const node of nodes) {
      if (!(node instanceof HTMLElement)) continue;
      for (const img of node.tagName === 'IMG' ? [node as HTMLImageElement] : [...node.querySelectorAll('img')]) {
        if (!img.complete) img.addEventListener('load', reveal, { once: true });
      }
    }
  };

  useEffect(() => {
    if (!insertRef) return;
    insertRef.current = (markdown: string) => insertMarkdown(markdown);
    return () => {
      insertRef.current = null;
    };
  });

  const addImage = async (file: Blob) => {
    try {
      const url = await storeImage(file);
      insertMarkdown(`![image](${url})`);
    } catch (e) {
      fail?.(e);
    }
  };

  const swatches = (colors: readonly string[], kind: 'color' | 'highlight') => (
    <div className="rich-pop">
      <div className="rich-swatches">
        {colors.map((c) => (
          <button key={c} className="rich-swatch" title={c} style={{ background: c }} onClick={() => applyColor(kind, c)} />
        ))}
      </div>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn small" onClick={() => applyColor(kind, null)}>{kind === 'color' ? t('richeditor.automatic') : t('richeditor.no_colour')}</button>
      </div>
      {/* Chosen first, applied with the button: the picker reports every move of the mouse, and
          applying the first one closed the menu and the picker with it. */}
      <div className="row" style={{ gap: 6, alignItems: 'center' }}>
        <span className="small" style={{ color: 'var(--dim)' }}>{t('richeditor.custom')}</span>
        <input type="color" className="rich-color-input" value={custom} title={t('richeditor.pick_any_colour')} onChange={(e) => setCustom(e.target.value)} />
        <button
          className="btn small"
          onClick={() => {
            const hex = hexColor(custom);
            if (hex) applyColor(kind, hex);
          }}
        >
          {t('richeditor.apply')}
        </button>
      </div>
    </div>
  );

  const on = (cmd: string) => (active[cmd] ? ' on' : '');

  // The toolbar's pieces, laid out in one of two ways below: everything in groups (a wide note), or
  // the everyday tools on one line and the rest one press away (the narrow panel beside a page).
  const styleBox = (
    <select
      className="rich-block"
      title={t('richeditor.paragraph_style')}
      value=""
      onChange={(e) => {
        const tag = e.target.value;
        restore();
        exec('formatBlock', tag);
        emitNow();
      }}
    >
      <option value="" disabled>{t('richeditor.style')}</option>
      <option value="div">{t('richeditor.normal')}</option>
      <option value="h1">{t('richeditor.heading_1')}</option>
      <option value="h2">{t('richeditor.heading_2')}</option>
      <option value="h3">{t('richeditor.heading_3')}</option>
      <option value="blockquote">{t('richeditor.quote')}</option>
      <option value="pre">{t('richeditor.code')}</option>
    </select>
  );
  const sizeTools = (
    <>
      <button title={t('richeditor.smaller')} onClick={() => stepSize(-1)}>−</button>
      <select
        className="rich-size"
        title={t('richeditor.font_size')}
        aria-label={t('richeditor.font_size')}
        value={size}
        onChange={(e) => applySize(Number(e.target.value))}
      >
        {(SIZES.includes(size) ? SIZES : [...SIZES, size].sort((a, b) => a - b)).map((px) => (
          <option key={px} value={px}>{px}</option>
        ))}
      </select>
      <button title={t('richeditor.larger')} onClick={() => stepSize(1)}>+</button>
    </>
  );
  const bold = <button className={on('bold')} title={t('richeditor.bold_ctrl_b')} onClick={run(() => exec('bold'))}><b>B</b></button>;
  const italic = <button className={on('italic')} title={t('richeditor.italic_ctrl_i')} onClick={run(() => exec('italic'))}><i>I</i></button>;
  const underline = <button className={on('underline')} title={t('richeditor.underline_ctrl_u')} onClick={run(() => exec('underline'))}><u>U</u></button>;
  const strike = <button className={on('strikeThrough')} title={t('richeditor.strike_through')} onClick={run(() => exec('strikeThrough'))}><s>S</s></button>;
  const colour = (
    <span className="rich-anchor">
      <button title={t('richeditor.text_colour')} onClick={() => setPopup(popup === 'color' ? null : 'color')}>
        <span className="rich-a">A</span>
      </button>
      {popup === 'color' && swatches(TEXT_COLORS, 'color')}
    </span>
  );
  const highlight = (
    <span className="rich-anchor">
      <button title={t('richeditor.highlight_colour')} onClick={() => setPopup(popup === 'highlight' ? null : 'highlight')}>
        <span className="rich-hl">🖍</span>
      </button>
      {popup === 'highlight' && swatches(HIGHLIGHTS, 'highlight')}
    </span>
  );
  const link = (
    <span className="rich-anchor">
      <button title={t('richeditor.link')} onClick={() => openField('link')}>🔗</button>
      {popup === 'link' && (
        <div className="rich-pop">
          <input
            className="input"
            autoFocus
            value={field}
            maxLength={2048}
            onChange={(e) => setField(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyLink();
              if (e.key === 'Escape') setPopup(null);
            }}
          />
          <div className="row" style={{ gap: 6 }}>
            <button className="btn small primary" onClick={() => applyLink()}>{t('richeditor.link')}</button>
            <button className="btn small" onClick={() => applyLink('')}>{t('richeditor.remove')}</button>
          </div>
        </div>
      )}
    </span>
  );
  const comment = (
    <span className="rich-anchor">
      <button title={t('richeditor.comment_on_the_selected_words')} onClick={() => openField('comment')}>💬</button>
      {popup === 'comment' && (
        <div className="rich-pop">
          <textarea
            className="input"
            autoFocus
            rows={3}
            value={field}
            maxLength={500}
            placeholder={t('richeditor.a_comment_on_the_selected')}
            onChange={(e) => setField(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                applyComment();
              }
              if (e.key === 'Escape') setPopup(null);
            }}
          />
          <div className="row" style={{ gap: 6 }}>
            <button className="btn small primary" onClick={() => applyComment()}>{t('richeditor.save')}</button>
            <button className="btn small" onClick={() => applyComment('')}>{t('richeditor.remove')}</button>
          </div>
        </div>
      )}
    </span>
  );
  const picture = <button title={t('richeditor.insert_a_picture')} onClick={() => fileRef.current?.click()}>🖼</button>;
  const card = onMakeCard && (
    <button
      title={t('richeditor.make_a_flashcard_of_the')}
      onClick={() => {
        const range = saved.current;
        const holder = document.createElement('div');
        if (range && !range.collapsed && inEditor(range)) holder.append(range.cloneContents());
        const markdown = nodesToMarkdown(holder).trim();
        if (!markdown) {
          fail?.(new Error(t('editor.selectForCard')));
          return;
        }
        onMakeCard(markdown);
      }}
    >
      🃏
    </button>
  );
  const alignTools = (
    <>
      <button className={on('justifyLeft')} title={t('richeditor.align_left')} onClick={run(() => exec('justifyLeft'))}>⯇</button>
      <button className={on('justifyCenter')} title={t('richeditor.centre')} onClick={run(() => exec('justifyCenter'))}>≡</button>
      <button className={on('justifyRight')} title={t('richeditor.align_right')} onClick={run(() => exec('justifyRight'))}>⯈</button>
      <button className={on('justifyFull')} title={t('richeditor.justify')} onClick={run(() => exec('justifyFull'))}>☰</button>
      <span className="rich-anchor">
        <button title={t('richeditor.line_spacing')} onClick={() => setPopup(popup === 'line' ? null : 'line')}>↕</button>
        {popup === 'line' && (
          <div className="rich-pop rich-menu">
            {LINES.map((l) => (
              <button key={l} onClick={() => setLine(l)}>{l}</button>
            ))}
          </div>
        )}
      </span>
    </>
  );
  const checkTool = <button title={t('richeditor.checklist')} onClick={checklist}>☑</button>;
  const bullets = <button className={on('insertUnorderedList')} title={t('richeditor.bullets')} onClick={run(() => exec('insertUnorderedList'))}>•≡</button>;
  const numbered = <button className={on('insertOrderedList')} title={t('richeditor.numbered_list')} onClick={run(() => exec('insertOrderedList'))}>1≡</button>;
  const indentTools = (
    <>
      <button title={t('richeditor.decrease_indent_shift_tab')} onClick={() => indent(-1)}>⇤</button>
      <button title={t('richeditor.increase_indent_tab')} onClick={() => indent(1)}>⇥</button>
    </>
  );
  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif"
      hidden
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void addImage(file);
      }}
    />
  );

  return (
    <div className={`rich${compact ? ' compact' : ''}`}>
      <div className="rich-bar" onMouseDown={(e) => {
        // Keep the text selected while a button is pressed; the boxes inside a popup still take focus.
        const t = e.target;
        if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) e.preventDefault();
      }}>
        {fileInput}
        {compact ? (
          <>
            <span className="rich-group">{styleBox}</span>
            <span className="rich-group">{sizeTools}</span>
            <span className="rich-group">{bold}{italic}{underline}{colour}{highlight}</span>
            <span className="rich-group">{bullets}{numbered}{checkTool}</span>
            <span className="rich-group">{link}{picture}</span>
            {children && <span className="rich-group">{children}</span>}
            <span className="rich-group rich-more-toggle">
              <button
                className={more ? 'on' : ''}
                aria-expanded={more}
                title={t('editor.more')}
                aria-label={t('editor.more')}
                onClick={() => {
                  setMore(!more);
                  try {
                    localStorage.setItem('atlas.editor.more', more ? '0' : '1');
                  } catch {
                    // not remembered
                  }
                }}
              >
                ⋯
              </button>
            </span>
            {more && (
              <div className="rich-more">
                <span className="rich-group">{strike}</span>
                <span className="rich-group">{comment}{card}</span>
                <span className="rich-group">{alignTools}</span>
                <span className="rich-group">{indentTools}</span>
              </div>
            )}
          </>
        ) : (
          <>
            <span className="rich-group">{styleBox}</span>
            <span className="rich-group">{sizeTools}</span>
            <span className="rich-group">{bold}{italic}{underline}{strike}{colour}{highlight}</span>
            <span className="rich-group">{link}{comment}{picture}{card}</span>
            <span className="rich-group">{alignTools}</span>
            <span className="rich-group">{checkTool}{bullets}{numbered}{indentTools}</span>
            {children && <span className="rich-group">{children}</span>}
          </>
        )}
      </div>
      <div className="rich-wrap" ref={wrapRef}>
        {empty && placeholder && <div className="rich-placeholder">{placeholder}</div>}
        {linking && (linkOptions.length > 0 || linking.query.trim()) && (
          <div className="suggest rich-suggest" style={{ left: linking.x, top: linking.y }} onMouseDown={(e) => e.preventDefault()}>
            {linkOptions.map((title, i) => (
              <button key={title} className={`suggest-row${i === linking.pick ? ' active' : ''}`} onClick={() => chooseLink(title)}>
                {title}
              </button>
            ))}
            {linking.query.trim() && !linkOptions.includes(linking.query.trim()) && (
              <button className={`suggest-row new${linking.pick === linkOptions.length ? ' active' : ''}`} onClick={() => chooseLink(linking.query.trim())}>
                {t('richeditor.linkToNew', { query: linking.query.trim() })}
              </button>
            )}
          </div>
        )}
        <div
          ref={rootRef}
          className="rich-page rendered"
          contentEditable
          suppressContentEditableWarning
          spellCheck
          onInput={(e) => {
            const native = e.nativeEvent as InputEvent;
            // A new item after a ticked one starts unticked.
            if (native.inputType === 'insertParagraph') {
              const sel = document.getSelection();
              const li = (sel?.anchorNode instanceof HTMLElement ? sel.anchorNode : sel?.anchorNode?.parentElement)?.closest('li');
              if (li && (li.textContent ?? '').trim() === '') delete (li as HTMLElement).dataset['checked'];
            }
            if (!native.isComposing) {
              const sel = document.getSelection();
              const node = sel?.anchorNode;
              const value = node?.nodeType === Node.TEXT_NODE ? (node.textContent ?? '') : '';
              if (sel && node && value.length > 1 && value.includes(ZW)) {
                const offset = sel.anchorOffset;
                const before = (value.slice(0, offset).match(ZW_ALL) ?? []).length;
                node.textContent = value.replace(ZW_ALL, '');
                const caret = document.createRange();
                caret.setStart(node, Math.max(0, offset - before));
                caret.collapse(true);
                sel.removeAllRanges();
                sel.addRange(caret);
              }
            }
            setEmpty(false);
            emitSoon();
            lookForLink();
          }}
          onBlur={() => {
            emitNow();
            onBlur?.();
          }}
          onFocus={() => setPopup(null)}
          onKeyDown={(e) => {
            // The list of notes to link to, while one is open.
            if (linking && linkOptions.length + (linking.query.trim() ? 1 : 0) > 0) {
              const count = linkOptions.length + (linking.query.trim() && !linkOptions.includes(linking.query.trim()) ? 1 : 0);
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setLinking({ ...linking, pick: (linking.pick + (e.key === 'ArrowDown' ? 1 : count - 1)) % count });
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                chooseLink(linkOptions[linking.pick] ?? linking.query.trim());
                return;
              }
              if (e.key === 'Escape') {
                setLinking(null);
                return;
              }
            }
            if (e.key === 'Tab') {
              e.preventDefault();
              indent(e.shiftKey ? -1 : 1);
            }
          }}
          onKeyUp={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') lookForLink();
          }}
          onMouseDown={(e) => {
            // The box in front of a checklist item ticks it.
            const li = (e.target as HTMLElement).closest?.('ul.checklist > li');
            if (li instanceof HTMLElement && e.clientX - li.getBoundingClientRect().left < 22) {
              e.preventDefault();
              if (li.dataset['checked'] === 'true') delete li.dataset['checked'];
              else li.dataset['checked'] = 'true';
              emitNow();
            }
          }}
          onClick={(e) => {
            // A link to another note, or a tag, opens it: they cannot be typed into anyway.
            const wiki = (e.target as HTMLElement).closest?.<HTMLElement>('.wiki-ref');
            if (wiki?.dataset['target'] && onOpenLink) {
              onOpenLink(wiki.dataset['target']);
              return;
            }
            const tag = (e.target as HTMLElement).closest?.<HTMLElement>('.tag-ref');
            if (tag?.dataset['tag'] && onOpenTag) {
              onOpenTag(tag.dataset['tag']);
              return;
            }
            // A link in a note opens in the browser on Ctrl+click, as in a word processor.
            const a = (e.target as HTMLElement).closest?.('a');
            if (a && (e.ctrlKey || e.metaKey)) {
              const href = safeUrl(a.getAttribute('href') ?? '');
              if (href) window.open(href, '_blank', 'noopener,noreferrer');
            }
          }}
          onPaste={(e) => {
            const data = e.clipboardData;
            const image = [...data.files].find((f) => f.type.startsWith('image/'));
            e.preventDefault();
            if (image) {
              void addImage(image);
              return;
            }
            const html = data.getData('text/html');
            if (html) {
              // Parsed where nothing runs and nothing loads, then held to the note's own rules.
              const doc = new DOMParser().parseFromString(html, 'text/html');
              const markdown = nodesToMarkdown(doc.body);
              if (markdown.trim()) {
                // A picture never goes inside the line being written (a heading with a page beside
                // it): it takes a line of its own, like a clip from the page does.
                insertMarkdown(markdown, !/!\[[^\]\n]*\]\(/.test(markdown));
                return;
              }
            }
            const plain = data.getData('text/plain');
            // A clip or a quote copied from the Library's reader goes in as the picture or the quote.
            if (/^!\[[^\]\n]*\]\(\/api\/notes\/clips\/[0-9a-fA-F-]{36}\)$/.test(plain.trim()) || /^> /.test(plain)) {
              insertMarkdown(plain.trim(), false);
              return;
            }
            exec('insertText', plain);
            emitSoon();
          }}
          onDrop={(e) => {
            e.preventDefault();
            const image = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
            if (image) void addImage(image);
            else {
              const text = e.dataTransfer.getData('text/plain');
              if (text) {
                exec('insertText', text);
                emitSoon();
              }
            }
          }}
        />
      </div>
    </div>
  );
}

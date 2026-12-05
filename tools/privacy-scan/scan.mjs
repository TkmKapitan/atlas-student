#!/usr/bin/env node
/**
 * The privacy scan: nothing personal goes into this repository.
 *
 * Run before every push (a git hook) and on every pull request (CI). It looks for what must never
 * be published, in every tracked text file:
 *
 * - e-mail addresses (other than the project's own and example ones),
 * - a Windows user's home folder written out (C:\Users\<someone>),
 * - things shaped like secrets: API keys, tokens, private keys,
 * - numbers shaped like a Turkish ID or a student number, phone numbers, IBANs,
 * - addresses on a home network (192.168.x.x) outside tests,
 * - and — only on a maintainer's own machine — the strings in a private markers file
 *   (their name, their stops, their courses…). That file lives outside the repository and is never
 *   committed; point at it with ATLAS_PRIVATE_MARKERS=<path>.
 *
 * Pictures, videos and PDFs cannot be read for text, so each one is listed for a person to look at
 * unless it is in the reviewed list (tools/privacy-scan/reviewed-binaries.txt).
 *
 * Exit code 1 when anything is found. Usage: node tools/privacy-scan/scan.mjs [--all]
 * (--all also prints the binaries already reviewed).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SELF = 'tools/privacy-scan/';

// git@github.com is the SSH address of every repository; token@ and pw@ are refused examples in the sync tests.
const ALLOWED_EMAILS = [/^atlas\.student\.app@gmail\.com$/i, /@example\.(com|org|net|edu)$/i, /^noreply@/i, /@users\.noreply\.github\.com$/i, /^(git|token|pw)@github\.com$/i];

const RULES = [
  { id: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, allow: (m) => ALLOWED_EMAILS.some((a) => a.test(m)) },
  { id: 'windows-home', re: /\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!<|%|\$|\{|\.\.\.|…|Public\b|Default\b|you\b|YOU\b|name\b|USERNAME\b|username\b)[^\\/\s'"`]+/g },
  { id: 'unix-home', re: /\/(?:home|Users)\/(?!runner\b|<|\$|\{|you\b|name\b|user\b)[a-z][a-z0-9_-]{2,}\//g },
  { id: 'api-key', re: /\b(?:sk-(?:or-v1-|ant-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abp]-[A-Za-z0-9-]{20,})\b/g },
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----/g },
  { id: 'tc-or-student-no', re: /(?<![\d.\-:/#a-fA-F])(?:[1-9]\d{10}|20[12]\d{7})(?![\d.\-])/g },
  { id: 'phone-tr', re: /(?:\+90|0)\s?5\d{2}\s?\d{3}\s?\d{2}\s?\d{2}\b/g },
  { id: 'iban', re: /\bTR\d{2}\s?(?:\d{4}\s?){5}\d{2}\b/g },
  // 192.168.1.50 and .51 are the documented example addresses.
  { id: 'lan-address', re: /\b192\.168\.\d{1,3}\.\d{1,3}\b/g, onlyOutsideTests: true, allow: (m) => m === '192.168.1.50' || m === '192.168.1.51' },
];

const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|jsonc|md|html|css|yaml|yml|txt|cmd|bat|ps1|sh|java|xml|gradle|properties|toml|ini|svg|csv|env|example|webmanifest|gitignore|gitattributes|npmrc|nvmrc|editorconfig)$/i;
const BINARY = /\.(png|jpe?g|gif|webp|bmp|ico|mp4|webm|mov|mp3|wav|ogg|pdf|zip|apk|exe|db|sqlite)$/i;

/** Lower case, Turkish letters folded to plain ones: "YILDIZ", "Yıldız" and "yildiz" are one name. */
function normalise(s) {
  return s
    .toLocaleLowerCase('tr')
    .replace(/[çğıöşü]/g, (c) => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' })[c])
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function files() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

function loadMarkers() {
  const path = process.env.ATLAS_PRIVATE_MARKERS;
  if (!path) return [];
  if (!existsSync(path)) {
    console.error(`ATLAS_PRIVATE_MARKERS points at ${path}, which does not exist.`);
    process.exit(2);
  }
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && !l.startsWith('#'))
    .map((raw) => ({ raw, norm: normalise(raw) }));
}

const reviewedPath = join(ROOT, SELF, 'reviewed-binaries.txt');
const reviewed = new Set(existsSync(reviewedPath) ? readFileSync(reviewedPath, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []);

const markers = loadMarkers();
const findings = [];
const binaries = [];
const isTest = (f) => /\.spec\.|\/fixtures\/|\/__tests__\//.test(f);
// The marker value is never printed in full: the output may be pasted somewhere.
const mask = (s) => (s.length <= 4 ? '****' : `${s.slice(0, 2)}${'*'.repeat(Math.min(8, s.length - 2))}`);

for (const file of files()) {
  // The scanner's own folder is spared the generic rules (it is full of their patterns), never the markers.
  const own = file.startsWith(SELF);
  if (BINARY.test(file)) {
    if (!reviewed.has(file)) binaries.push(file);
    continue;
  }
  if (!TEXT.test(file) && !/(^|\/)[^.]+$/.test(file)) continue;
  let text;
  try {
    text = readFileSync(join(ROOT, file), 'utf8');
  } catch {
    continue;
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (own) {
      checkMarkers(file, line, i);
      return;
    }
    // A line may vouch for itself ("privacy-scan: allow") against the generic rules — never against
    // the private markers. The lockfile's package metadata carries vendors' addresses.
    const vouched = line.includes('privacy-scan: allow');
    for (const rule of RULES) {
      if (vouched) break;
      if (rule.onlyOutsideTests && isTest(file)) continue;
      if (rule.id === 'email' && file === 'pnpm-lock.yaml') continue;
      for (const m of line.matchAll(rule.re)) {
        if (rule.allow?.(m[0])) continue;
        findings.push(`${file}:${i + 1}  [${rule.id}]  ${mask(m[0])}`);
      }
    }
    checkMarkers(file, line, i);
  });
}

function checkMarkers(file, line, i) {
    if (markers.length > 0) {
      // The project's own public address names its owner's account; that is public by design.
      const n = normalise(line.split('github.com/TkmKapitan/atlas-student').join(' '));
      // Whole words only: "Lale" is a stop, "lalezar" is not.
      for (const mk of markers) {
        let at = n.indexOf(mk.norm);
        while (at !== -1) {
          const before = n[at - 1] ?? ' ';
          const after = n[at + mk.norm.length] ?? ' ';
          if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) {
            findings.push(`${file}:${i + 1}  [private-marker]  ${mask(mk.raw)}`);
            break;
          }
          at = n.indexOf(mk.norm, at + 1);
        }
      }
    }
}

for (const f of findings) console.log(f);
if (binaries.length > 0) {
  console.log(`\n${binaries.length} picture/video/PDF file(s) not yet reviewed by a person (add to ${SELF}reviewed-binaries.txt once checked):`);
  for (const b of binaries) console.log(`  ${b}`);
}
const total = findings.length + binaries.length;
console.log(`\nprivacy scan: ${findings.length} finding(s), ${binaries.length} unreviewed binary file(s)${markers.length ? `, ${markers.length} private markers checked` : ' (no private markers file given)'}.`);
process.exit(total > 0 ? 1 : 0);

/**
 * The template mechanism for core sentences built around a value: the matcher reads values out
 * of a message by walking forward only, and the window fills the Turkish of the first template
 * that fits. The interesting cases are the ways a message can almost fit — a missing prefix or
 * suffix, an empty value, two slots with nothing between them — and the promise that a value is
 * inserted as plain text, never read again as a template.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { SERVER_TR_TEMPLATES, matchTemplate } from './i18n-server-templates.ts';
import { serverText, setLang } from './i18n.ts';

function slotNames(template: string): string[] {
  const names: string[] = [];
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open === -1) break;
    const close = template.indexOf('}', open + 1);
    if (close === -1) break;
    names.push(template.slice(open + 1, close));
    i = close + 1;
  }
  return names;
}

describe('matchTemplate', () => {
  it('reads one slot', () => {
    expect(matchTemplate('rate limited; retry in {sec}s', 'rate limited; retry in 30s')).toEqual({ sec: '30' });
    expect(matchTemplate('file is larger than the {mb} MB limit', 'file is larger than the 25 MB limit')).toEqual({ mb: '25' });
  });

  it('reads several slots', () => {
    expect(
      matchTemplate(
        'could not bind {host}:{port} — is ATLAS already running?',
        'could not bind 127.0.0.1:4317 — is ATLAS already running?',
      ),
    ).toEqual({ host: '127.0.0.1', port: '4317' });
    expect(
      matchTemplate("the feed's {name} could not be read: {reason}", "the feed's stops.txt could not be read: not a zip"),
    ).toEqual({ name: 'stops.txt', reason: 'not a zip' });
  });

  it('lets a value carry spaces and dots up to the next literal piece', () => {
    expect(matchTemplate('Nothing could be taken: {files}.', 'Nothing could be taken: notes.pdf, board.jpg.')).toEqual({
      files: 'notes.pdf, board.jpg',
    });
  });

  it('refuses a message with the wrong prefix or suffix', () => {
    expect(matchTemplate('rate limited; retry in {sec}s', 'too many attempts; retry in 30s')).toBeNull();
    expect(matchTemplate('rate limited; retry in {sec}s', 'rate limited; retry in 30')).toBeNull();
    expect(matchTemplate('file is larger than the {mb} MB limit', 'file is larger')).toBeNull();
  });

  it('refuses an empty slot value', () => {
    expect(matchTemplate('rate limited; retry in {sec}s', 'rate limited; retry ins')).toBeNull();
    expect(matchTemplate('could not bind {host}:{port} — is ATLAS already running?', 'could not bind :4317 — is ATLAS already running?')).toBeNull();
    expect(matchTemplate('file is larger than the {mb} MB limit', 'file is larger than the  MB limit')).toBeNull();
  });

  it('refuses two slots with no literal between them', () => {
    expect(matchTemplate('{a}{b}', 'xy')).toBeNull();
    expect(matchTemplate('x{a}{b}y', 'x12y')).toBeNull();
  });

  it('refuses a 5000-character message quickly', () => {
    const message = 'x'.repeat(5000);
    const started = performance.now();
    expect(matchTemplate('rate limited; retry in {sec}s', message)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('refuses a malformed template', () => {
    expect(matchTemplate('{sec', 'anything')).toBeNull();
    expect(matchTemplate('{a1}', 'anything')).toBeNull();
    expect(matchTemplate('{}', 'anything')).toBeNull();
  });

  it('treats a template with no slots as the whole sentence', () => {
    expect(matchTemplate('bad request', 'bad request')).toEqual({});
    expect(matchTemplate('bad request', 'bad requests')).toBeNull();
  });
});

describe('the template table', () => {
  it('has the same slot names in English and Turkish, letters only', () => {
    for (const [en, tr] of SERVER_TR_TEMPLATES) {
      const enNames = [...new Set(slotNames(en))].sort();
      const trNames = [...new Set(slotNames(tr))].sort();
      expect(enNames, en).toEqual(trNames);
      expect(enNames.length, en).toBeGreaterThan(0);
      for (const name of enNames) {
        expect(name, en).toMatch(/^[a-zA-Z]+$/);
      }
    }
  });

  it('matches a message built from each template and reads the values back', () => {
    for (const [en] of SERVER_TR_TEMPLATES) {
      const names = slotNames(en);
      const values: Record<string, string> = {};
      let message = en;
      names.forEach((name, i) => {
        const value = `VAL${i + 1}`;
        values[name] = value;
        message = message.split(`{${name}}`).join(value);
      });
      expect(matchTemplate(en, message), en).toEqual(values);
    }
  });
});

describe('serverText with templates', () => {
  afterEach(() => setLang('en'));

  it('leaves English mode exactly as it was', () => {
    setLang('en');
    expect(serverText('rate limited; retry in 30s')).toBe('rate limited; retry in 30s');
    expect(serverText('bad request')).toBe('bad request');
  });

  it('still translates a fixed sentence word for word', () => {
    setLang('tr');
    expect(serverText('bad request')).toBe('geçersiz istek');
  });

  it('translates a sentence built around a value', () => {
    setLang('tr');
    expect(serverText('rate limited; retry in 30s')).toBe('hız sınırına takıldın; 30 sn sonra tekrar dene');
    expect(serverText('could not bind 127.0.0.1:4317 — is ATLAS already running?')).toBe(
      '127.0.0.1:4317 adresine bağlanılamadı — ATLAS zaten çalışıyor mu?',
    );
    expect(serverText('file is larger than the 25 MB limit')).toBe('dosya 25 MB sınırından büyük');
  });

  it('leaves a message no template fits in English', () => {
    setLang('tr');
    expect(serverText('a sentence the core never wrote')).toBe('a sentence the core never wrote');
    expect(serverText('rate limited; retry in 30')).toBe('rate limited; retry in 30');
  });

  it('inserts a value containing {x} literally', () => {
    setLang('tr');
    expect(serverText('could not download the feed: {x}')).toBe('akış indirilemedi: {x}');
  });

  it('never re-reads an inserted value as another slot', () => {
    setLang('tr');
    expect(serverText('could not bind {port}:4317 — is ATLAS already running?')).toBe(
      '{port}:4317 adresine bağlanılamadı — ATLAS zaten çalışıyor mu?',
    );
  });
});

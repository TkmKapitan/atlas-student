import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { SyncActivity, moving, stepText, elapsed } from './SyncProgress.tsx';
import type { SyncView } from '../api.ts';
import { setLang, t } from '../i18n.ts';

const base: SyncView = { available: true, on: true, running: true };

describe('a sync run on the screen', () => {
  beforeAll(() => setLang('en'));

  it('says which way, which step and how far, with a bar to match', () => {
    const view: SyncView = { ...base, progress: { way: 'nearby', step: 'files', done: 3, total: 12, bytes: 45 * 1024 * 1024, seconds: 70 } };
    const html = renderToStaticMarkup(createElement(SyncActivity, { view, starting: false }));
    expect(html).toContain('Receiving files: 3 of 12 · 45.0 MB');
    expect(html).toContain('1 min 10 s so far');
    expect(html).toContain('width:25%');
  });

  it('shows something the moment the button is pressed, before the core has said anything', () => {
    const html = renderToStaticMarkup(createElement(SyncActivity, { view: { ...base, running: false }, starting: true }));
    expect(html).toContain('Starting…');
    expect(html).toContain('busy');
  });

  it('says what the other computer is fetching from this one', () => {
    const view: SyncView = { ...base, running: false, serving: { batches: 2, files: 5, bytes: 3 * 1024 * 1024, seconds: 4 } };
    const html = renderToStaticMarkup(createElement(SyncActivity, { view, starting: false }));
    expect(html).toContain('2 packets of changes, 5 files · 3.0 MB');
  });

  it('says it in Turkish too', () => {
    setLang('tr');
    expect(stepText({ way: 'nearby', step: 'files', done: 3, total: 12, bytes: 0, seconds: 0 })).toBe('Dosyalar alınıyor: 3 / 12');
    expect(t('sync.pulse')).toBe('Eşitleniyor');
    setLang('en');
  });

  it('is quiet when nothing is going on, and the minute’s quick look is not "moving"', () => {
    expect(renderToStaticMarkup(createElement(SyncActivity, { view: { ...base, running: false }, starting: false }))).toBe('');
    expect(moving({ ...base, progress: { way: 'folder', step: 'look', done: 0, total: null, bytes: 0, seconds: 1 } })).toBe(false);
    expect(moving({ ...base, progress: { way: 'folder', step: 'send', done: 0, total: 40, bytes: 0, seconds: 1 } })).toBe(true);
    expect(stepText({ way: 'git', step: 'receive', done: 0, total: null, bytes: 0, seconds: 0 })).toBe('Receiving changes: 0 of ? packets');
    expect(elapsed(9)).toBe('9 s so far');
  });
});

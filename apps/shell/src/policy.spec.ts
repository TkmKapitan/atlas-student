/**
 * The shell's one security claim, tested.
 *
 * A window with no address bar cannot be argued with: whatever it shows, it shows under the name
 * ATLAS. So the set of things it will load has to be exactly one origin, and the interesting cases
 * are all the ways a string can look like that origin without being it.
 */

import { describe, it, expect } from 'vitest';
import { coreBinding, externalTarget, isSameApp } from './policy.js';

const ORIGIN = 'http://127.0.0.1:4317';

describe('what the window may load', () => {
  it('accepts the core it was pointed at', () => {
    expect(isSameApp('http://127.0.0.1:4317/', ORIGIN)).toBe(true);
    expect(isSameApp('http://127.0.0.1:4317/api/session', ORIGIN)).toBe(true);
    expect(isSameApp('http://127.0.0.1:4317/notes?tag=proof#top', ORIGIN)).toBe(true);
  });

  it('refuses a host that merely begins with it', () => {
    // The reason the check is an origin comparison rather than a prefix match.
    expect(isSameApp('http://127.0.0.1:4317.example.com/', ORIGIN)).toBe(false);
    expect(isSameApp('http://127.0.0.1:43170/', ORIGIN)).toBe(false);
  });

  it('refuses another port, another host, and another scheme', () => {
    expect(isSameApp('http://127.0.0.1:4318/', ORIGIN)).toBe(false);
    expect(isSameApp('http://localhost:4317/', ORIGIN)).toBe(false);
    expect(isSameApp('https://127.0.0.1:4317/', ORIGIN)).toBe(false);
  });

  it('refuses the LAN address the phone uses', () => {
    // The core may be bound to 0.0.0.0 for the phone; this window is on the machine itself.
    expect(isSameApp('http://192.168.1.51:4317/', ORIGIN)).toBe(false);
  });

  /* eslint-disable no-script-url -- these strings are the input being refused, not a URL in use */
  it('refuses everything that is not a URL at all', () => {
    for (const url of ['', 'about:blank', 'not a url', 'javascript:alert(1)', '//example.com']) {
      expect(isSameApp(url, ORIGIN), url).toBe(false);
    }
  });
});

describe('what leaves for a browser', () => {
  it('sends the web out', () => {
    expect(externalTarget('https://example.com/paper.pdf')).toBe('https://example.com/paper.pdf');
    expect(externalTarget('http://example.com/')).toBe('http://example.com/');
  });

  /* eslint-disable no-script-url -- these strings are the input being refused, not a URL in use */
  it('opens nothing for a scheme that is not the web', () => {
    // `file:` would open something on this disk, and the rest hand the operating system a string
    // to interpret. A note should not be able to do either by being clicked.
    for (const url of [
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'ms-settings:',
      'vbscript:msgbox(1)',
      'not a url',
      '',
    ]) {
      expect(externalTarget(url), url).toBeNull();
    }
  });
});

describe('what a core started from here binds to', () => {
  // The defect a cold-start drill found: with nothing running, the shortcut started a core on
  // loopback while the logon entry starts one on 0.0.0.0, so whether the phone worked in the
  // morning depended on which of the two had started it — and the screen looked identical.
  it('matches the logon entry rather than quietly cutting the phone off', () => {
    expect(coreBinding({})).toBe('0.0.0.0');
  });

  it('lets the machine say otherwise', () => {
    expect(coreBinding({ ATLAS_BIND: '127.0.0.1' })).toBe('127.0.0.1');
  });

  it('treats an empty setting as not having been set', () => {
    // An unset variable and one set to nothing are the same intention, and a server asked to
    // bind to the empty string fails in a way nobody would connect to this.
    expect(coreBinding({ ATLAS_BIND: '' })).toBe('0.0.0.0');
    expect(coreBinding({ ATLAS_BIND: '   ' })).toBe('0.0.0.0');
  });
});

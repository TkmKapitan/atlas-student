import { describe, it, expect } from 'vitest';
import { withoutPaths } from './no-keys.ts';

describe('an AI error shown to the student', () => {
  it('has the paths on this computer taken out, spaces in folder names and server shares too', () => {
    expect(withoutPaths('open C:\\Users\\Ali Kaya\\.ollama\\models\\blobs\\sha256-ab: no such file')).toBe('open [path]: no such file'); // privacy-scan: allow (made-up test values)
    expect(withoutPaths('read \\\\NAS01\\home\\alikaya\\notes.pdf failed')).toBe('read [path]'); // privacy-scan: allow (made-up test values)
    expect(withoutPaths('see /home/alikaya/.ollama/x: gone')).toBe('see [path]: gone'); // privacy-scan: allow (made-up test values)
    expect(withoutPaths('could not reach http://127.0.0.1:11434')).toBe('could not reach http://127.0.0.1:11434');
  });
});

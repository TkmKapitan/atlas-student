import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginStart, setLoginStart, shellProgram } from './login-start.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-login-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('starting at sign-in', () => {
  it('is only offered for the installed program, named as packaging names it', () => {
    expect(shellProgram({})).toBeNull();
    const other = join(dir, 'calc.exe');
    writeFileSync(other, '');
    expect(shellProgram({ ATLAS_SHELL_EXE: other })).toBeNull();
    expect(shellProgram({ ATLAS_SHELL_EXE: 'atlas' })).toBeNull();
    const atlas = join(dir, 'atlas');
    writeFileSync(atlas, '');
    expect(shellProgram({ ATLAS_SHELL_EXE: atlas })).toBe(atlas);
    expect(loginStart({}, 'linux')).toEqual({ available: false, mode: 'off' });
  });

  it('writes, reads and removes a Linux autostart entry in the account’s own folder', () => {
    const program = join(dir, 'opt dir', 'atlas');
    // A path with a space, as an install folder may have.
    mkdirSync(join(dir, 'opt dir'));
    writeFileSync(program, '');
    const env = { ATLAS_SHELL_EXE: program, XDG_CONFIG_HOME: join(dir, 'config') };
    const entry = join(dir, 'config', 'autostart', 'atlas.desktop');

    expect(loginStart(env, 'linux').mode).toBe('off');
    expect(setLoginStart('background', env, 'linux')).toEqual({ available: true, mode: 'background' });
    const text = readFileSync(entry, 'utf8');
    expect(text).toContain(`Exec="${program.replace(/\\/g, '\\\\')}" "--background"`);
    expect(text).toContain('NoDisplay=true');
    expect(setLoginStart('window', env, 'linux').mode).toBe('window');
    expect(setLoginStart('off', env, 'linux').mode).toBe('off');
    expect(existsSync(entry)).toBe(false);
  });
});

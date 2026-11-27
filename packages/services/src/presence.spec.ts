import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { systemContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { isLead, notePresence, thisDevice } from './presence.ts';
import { defineTask, clearTasks, registerTasks, runDue } from './scheduler.ts';

let app: AtlasApp;
afterEach(() => {
  clearTasks();
  app?.close();
});

function open(): AtlasApp {
  const clock: Clock = { now: () => instant('2026-10-07T12:00:00.000Z'), timeZone: () => 'UTC', today: () => calendarDate('2026-10-07') };
  const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry: new ProviderRegistry(0) });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
}

const setDevice = (id: string) =>
  app.store.db.run(`INSERT INTO setting (key, value_json, scope, updated_at) VALUES ('device_id', ?, 'device', ?)`, [JSON.stringify(id), app.now]);

const otherSeen = (id: string, at: string) => {
  const r = app.store.repo('device_presence').insert(systemContext(app.now), { device_id: id, name: 'desk', platform: 'win32', seen_at: at } as never);
  if (isErr(r)) throw new Error(r.error.message);
};

describe('the lead machine', () => {
  it('is this one with no sync, and with no other machine seen lately', () => {
    app = open();
    expect(thisDevice(app)).toBeNull();
    expect(isLead(app)).toBe(true);
    setDevice('bbbb');
    otherSeen('aaaa', '2026-10-07T09:00:00.000Z'); // three hours ago: switched off
    expect(isLead(app)).toBe(true);
    expect(notePresence(app)).toBe('This machine does the shared work.');
  });

  it('is the smallest id among the machines seen in the last ninety minutes, and the shared jobs wait for it', async () => {
    app = open();
    setDevice('bbbb');
    otherSeen('aaaa', '2026-10-07T11:40:00.000Z');
    expect(isLead(app)).toBe(false);
    expect(notePresence(app)).toMatch(/Another machine \(desk\) does the shared work/);

    const ran: string[] = [];
    defineTask({ key: 'shared.job', label: 'shared', schedule: { kind: 'interval', everyMinutes: 5 }, shared: true, handler: () => { ran.push('shared'); return 'ok'; } });
    defineTask({ key: 'own.job', label: 'own', schedule: { kind: 'interval', everyMinutes: 5 }, handler: () => { ran.push('own'); return 'ok'; } });
    registerTasks(app);
    // New interval tasks first come due one interval after they are registered.
    await runDue(app, instant('2026-10-19T08:25:00.000Z'));
    expect(ran).toEqual(['own']);
  });
});

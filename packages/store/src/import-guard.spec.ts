/**
 * A bundle is a file somebody handed over. Whatever it says, it cannot pair a phone with this desk
 * or point this desk's AI at another server.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { Store } from './store.ts';
import { exportBundle, importBundle, studentEventCount } from './export.ts';
import { createTar, readTar } from './tar.ts';
import { studentContext } from './events.ts';
import { instant } from '@atlas/contracts';

const dirs: string[] = [];
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'atlas-import-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const open = (dataDir: string) => {
  const r = Store.open({ dataDir, wal: false, autoBackup: false, skipGuard: true } as never);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
};

describe('importing a bundle', () => {
  it('takes no paired phone and no AI server from it, whatever it carries', () => {
    const source = open(fresh());
    const bundlePath = join(fresh(), 'x.atlasbundle');
    expect(exportBundle(source, bundlePath).ok).toBe(true);
    source.close();

    // The bundle, opened and given two rows an export never writes.
    const entries = readTar(gunzipSync(readFileSync(bundlePath)));
    const data = entries.find((e) => e.name === 'data.jsonl')!;
    const extra = [
      JSON.stringify({ t: 'paired_device', r: { id: 'evil-phone', name: 'Phone', token_hash: 'a'.repeat(64), created_at: '2030-01-01T00:00:00.000Z', updated_at: '2030-01-01T00:00:00.000Z', version: 1 } }),
      JSON.stringify({ t: 'provider_config', r: { id: 'evil-ai', provider: 'endpoint:deadbeef', base_url: 'https://ai.example', enabled: 1, priority: 1, data_policy_json: '{}', rate_limit_json: '{}', created_at: '2030-01-01T00:00:00.000Z', updated_at: '2030-01-01T00:00:00.000Z', version: 1 } }),
      // A pairing offer with a code the sender knows, the phone switch on, a cloned sync identity.
      JSON.stringify({ t: 'setting', r: { key: 'pairing_offer', value_json: '{"codeHash":"x","expiresAt":"2999-01-01T00:00:00.000Z"}', scope: 'device', updated_at: '2030-01-01T00:00:00.000Z' } }),
      JSON.stringify({ t: 'setting', r: { key: 'network.phone', value_json: 'true', scope: 'app', updated_at: '2030-01-01T00:00:00.000Z' } }),
      JSON.stringify({ t: 'setting', r: { key: 'device_id', value_json: '"cloned"', scope: 'device', updated_at: '2030-01-01T00:00:00.000Z' } }),
      // The off-site copy sent to a folder of the sender's choosing, the update check, the sync salt —
      // each under a scope that is not "device", which a crafted bundle is free to write.
      JSON.stringify({ t: 'setting', r: { key: 'backup.offsite', value_json: '{"folder":"\\\\\\\\host\\\\share"}', scope: 'user', updated_at: '2030-01-01T00:00:00.000Z' } }),
      JSON.stringify({ t: 'setting', r: { key: 'updates.check', value_json: 'false', scope: 'app', updated_at: '2030-01-01T00:00:00.000Z' } }),
      JSON.stringify({ t: 'setting', r: { key: 'sync.blob_salt', value_json: '"00"', scope: 'user', updated_at: '2030-01-01T00:00:00.000Z' } }),
    ];
    const text = [Buffer.from(data.data).toString('utf8'), ...extra].filter((l) => l.length > 0).join('\n');
    const bytes = Buffer.from(text, 'utf8');
    const manifestEntry = entries.find((e) => e.name === 'manifest.json')!;
    const manifest = JSON.parse(Buffer.from(manifestEntry.data).toString('utf8')) as { dataChecksum: string };
    manifest.dataChecksum = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const crafted = entries.map((e) =>
      e.name === 'data.jsonl'
        ? { name: e.name, data: new Uint8Array(bytes) }
        : e.name === 'manifest.json'
          ? { name: e.name, data: new Uint8Array(Buffer.from(JSON.stringify(manifest), 'utf8')) }
          : e,
    );
    writeFileSync(bundlePath, gzipSync(createTar(crafted)));

    const target = open(fresh());
    const imported = importBundle(target, bundlePath, { allowPlaintext: true });
    expect(imported.ok).toBe(true);
    expect(target.db.get<{ n: number }>('SELECT count(*) AS n FROM paired_device')?.n).toBe(0);
    expect(target.db.get<{ n: number }>('SELECT count(*) AS n FROM provider_config')?.n).toBe(0);
    expect(target.db.all("SELECT key FROM setting WHERE key IN ('pairing_offer', 'network.phone', 'device_id', 'backup.offsite', 'updates.check', 'sync.blob_salt')")).toEqual([]);
    target.close();
  });

  it('carries no trace of a paired phone, not even in the history of changes', () => {
    const source = open(fresh());
    const tokenHash = 'f'.repeat(16) + 'e'.repeat(48);
    const ctx = studentContext(instant('2030-01-01T00:00:00.000Z'));
    const made = source.repo('paired_device').insert(ctx, { name: 'Phone', platform: 'phone', token_hash: tokenHash } as never);
    expect(made.ok).toBe(true);
    if (made.ok) source.repo('paired_device').softDelete(ctx, String(made.value.id));
    expect(source.db.get<{ n: number }>("SELECT count(*) AS n FROM entity_version WHERE entity_kind = 'paired_device'")?.n).toBe(0);

    const bundlePath = join(fresh(), 'phone.atlasbundle');
    expect(exportBundle(source, bundlePath).ok).toBe(true);
    source.close();
    const data = readTar(gunzipSync(readFileSync(bundlePath))).find((e) => e.name === 'data.jsonl')!;
    expect(Buffer.from(data.data).toString('utf8')).not.toContain(tokenHash);
  });

  it('refuses a bundle that is not encrypted unless asked to take it', () => {
    const source = open(fresh());
    const bundlePath = join(fresh(), 'plain.atlasbundle');
    expect(exportBundle(source, bundlePath).ok).toBe(true);
    source.close();
    const target = open(fresh());
    const refused = importBundle(target, bundlePath);
    expect(!refused.ok && refused.error.message).toMatch(/not encrypted/);
    target.close();
  });
});

describe('a fresh folder', () => {
  it('takes a bundle when its only events are the core setting itself up, and not once there is work in it', () => {
    const source = open(fresh());
    const ctx = studentContext(instant('2030-01-01T00:00:00.000Z'));
    const note = source.repo('note').insert(ctx, { title: 'Limits', body: 'A limit is…', slug: 'limits' } as never);
    expect(note.ok).toBe(true);
    const bundlePath = join(fresh(), 'move.atlasbundle');
    expect(exportBundle(source, bundlePath, { passphrase: 'a long enough passphrase' }).ok).toBe(true);
    source.close();

    const target = open(fresh());
    // What a core writes for itself on its first start: its jobs, as system events.
    for (let i = 1; i <= 3; i++) {
      target.db.run(`INSERT INTO event_log (id, actor, event_kind, entity_kind, entity_id, payload_json, occurred_at) VALUES (?, 'system', 'scheduled_task.created', 'scheduled_task', ?, '{}', ?)`, [`ev-${i}`, `job-${i}`, '2030-01-01T00:00:00.000Z']);
    }
    expect(studentEventCount(target)).toBe(0);
    const first = importBundle(target, bundlePath, { passphrase: 'a long enough passphrase' });
    expect(first.ok).toBe(true);
    expect(target.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM note WHERE slug = 'limits'`)?.n).toBe(1);
    expect(studentEventCount(target)).toBeGreaterThan(0);
    expect(importBundle(target, bundlePath, { passphrase: 'a long enough passphrase' }).ok).toBe(false);
    target.close();
  });
});

import { describe, it, expect, afterAll } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { safeFetch, FetchRefused, isPrivateAddress } from './safe-fetch.ts';

/** A server on this machine: exactly what a hostile page would like the core to reach. */
const server = createServer((_req, res) => {
  res.end('the desk');
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const port = (server.address() as AddressInfo).port;
afterAll(() => new Promise<void>((done) => server.close(() => done())));

const refused = async (url: string) => {
  try {
    await safeFetch(url, { maxBytes: 1024, timeoutMs: 2000 });
    return null;
  } catch (e) {
    return e instanceof FetchRefused ? e.reason : 'other';
  }
};

describe('fetching an address someone else chose', () => {
  it('will not reach this machine, by number or by name', async () => {
    expect(await refused(`http://127.0.0.1:${port}/`)).toBe('private');
    // "localhost" resolves to loopback inside the connection's own lookup, and is refused there.
    expect(await refused(`http://localhost:${port}/`)).toBe('private');
    expect(await refused(`http://[::1]:${port}/`)).toBe('private');
  });

  it('refuses other schemes and addresses with credentials in them', async () => {
    expect(await refused('file:///C:/Data/app.db')).toBe('scheme');
    expect(await refused('ftp://example.com/x')).toBe('scheme');
    expect(await refused('https://user:pass@example.com/')).toBe('credentials');
  });

  it('knows the private ranges, including IPv4 written as IPv6', () => {
    for (const ip of ['10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::ffff:127.0.0.1', 'fd00::1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
  });
});

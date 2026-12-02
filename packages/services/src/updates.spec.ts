import { describe, it, expect, afterEach } from 'vitest';
import { isErr } from '@atlas/contracts';
import { AtlasApp } from './app.ts';
import { isNewer, appVersion, checkForUpdate, updateStatus, setUpdateCheck } from './updates.ts';

const apps: AtlasApp[] = [];
const open = () => {
  const r = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, noProviders: true } as never);
  if (isErr(r)) throw new Error(r.error.message);
  apps.push(r.value);
  return r.value;
};
afterEach(() => {
  for (const a of apps.splice(0)) a.close();
});

const PAGE = 'https://github.com/TkmKapitan/atlas-student/releases/tag/';
const reply = (body: unknown) => {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    return { url, bytes: new TextEncoder().encode(JSON.stringify(body)), contentType: 'application/json' };
  };
  return { asked, fetcher };
};
const env = { ATLAS_APP_VERSION: '0.1.0' };

describe('is there a newer ATLAS', () => {
  it('compares versions number by number', () => {
    expect(isNewer('0.2.0', '0.1.0')).toBe(true);
    expect(isNewer('v0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('0.1.0', '0.1.0')).toBe(false);
    expect(isNewer('0.0.9', '0.1.0')).toBe(false);
    expect(isNewer('nonsense', '0.1.0')).toBe(false);
    expect(appVersion({ ATLAS_APP_VERSION: 'v1.2.3' })).toBe('1.2.3');
    expect(appVersion({})).toBeNull();
  });

  it('says so once when a newer release is out, and links only to the project’s releases', async () => {
    const app = open();
    const { asked, fetcher } = reply({ tag_name: 'v0.2.0', html_url: `${PAGE}v0.2.0`, draft: false, prerelease: false, published_at: '2027-01-10T10:00:00Z' });
    expect(await checkForUpdate(app, { env, fetcher })).toMatch(/0\.2\.0 is out/);
    // The project's own releases, asked through GitHub's API.
    expect(asked).toEqual([PAGE.replace('https://github.com/', 'https://api.github.com/repos/').replace('releases/tag/', 'releases/latest')]);
    const status = updateStatus(app, env);
    expect(status.available).toBe(true);
    expect(status.latest?.url).toBe(`${PAGE}v0.2.0`);
    // Once a week: the second call in the same week does not ask again.
    expect(await checkForUpdate(app, { env, fetcher })).toBe('checked this week');
    await checkForUpdate(app, { env, fetcher, force: true });
    expect(app.store.db.all("SELECT id FROM notification WHERE kind = 'app.update'")).toHaveLength(1);
  });

  it('ignores a release that is not this project’s, a draft or a pre-release', async () => {
    for (const body of [
      { tag_name: 'v9.0.0', html_url: 'https://example.com/evil', draft: false, prerelease: false },
      { tag_name: 'v9.0.0', html_url: `${PAGE}v9.0.0`, draft: true },
      { tag_name: 'v9.0.0', html_url: `${PAGE}v9.0.0`, prerelease: true },
      { tag_name: 'latest', html_url: `${PAGE}latest` },
    ]) {
      const app = open();
      expect(await checkForUpdate(app, { env, fetcher: reply(body).fetcher })).toBe('up to date (0.1.0)');
      expect(updateStatus(app, env).available).toBe(false);
    }
  });

  it('does not ask when turned off, from source, or offline', async () => {
    const app = open();
    const { asked, fetcher } = reply({});
    expect(await checkForUpdate(app, { env: {}, fetcher })).toMatch(/from source/);
    if (isErr(setUpdateCheck(app, { enabled: false }))) throw new Error('set failed');
    expect(await checkForUpdate(app, { env, fetcher })).toBe('update check is off');
    expect(asked).toHaveLength(0);
    setUpdateCheck(app, { enabled: true });
    const offline = async () => {
      throw new Error('offline');
    };
    expect(await checkForUpdate(app, { env, fetcher: offline })).toMatch(/could not ask/);
  });
});

describe('the language the student reads', () => {
  it('is kept by the core and ends the prompts the student reads the answers of', async () => {
    const { studentLang, setStudentLang, replyIn } = await import('./student-language.ts');
    const app = open();
    expect(studentLang(app)).toBe('en');
    expect(replyIn(app)).toBe('Write in English.');
    expect(isErr(setStudentLang(app, { lang: 'de' }))).toBe(true);
    if (isErr(setStudentLang(app, { lang: 'tr' }))) throw new Error('set failed');
    expect(studentLang(app)).toBe('tr');
    expect(replyIn(app)).toMatch(/Turkish/);
  });
});

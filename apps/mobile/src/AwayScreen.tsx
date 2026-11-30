import { useEffect, useState } from 'react';
import { deskGet, deskPost } from './link.ts';
import { connect } from './connection.ts';
import { syncBites } from './bites.ts';
import { cardStore } from './cards.ts';
import { PdfReader, keepFile, shelfKeys, unpinAll, type ReadingPart } from './PdfReader.tsx';
import { t, dateLocale } from '../../desktop/src/i18n.ts';

/**
 * Going away — a trip, a weekend at the family's — with everything needed to keep studying and no
 * desk at all.
 *
 * At home, one tap tells the desk how many days the phone will be away (so every card pack until
 * then covers them all, the background job's too), takes the fresh cards, practice, bites and the
 * day's bundle, and keeps every PDF of the current courses on the phone, pinned so nothing pushes
 * them out. Away, this screen is the shelf: course by course, any file opens at any page. What is
 * done away (answers, reviews, marks) waits on the phone as always and goes to the desk at home.
 */

interface TripFile {
  id: string;
  filename: string;
  pages: number | null;
  bytes: number;
  role: string | null;
}

interface TripCourse {
  courseId: string;
  label: string;
  files: TripFile[];
}

interface Kept {
  until: string | null;
  preparedAt: string | null;
  courses: TripCourse[];
}

const KEY = 'atlas.phone.away.v1';

function loadKept(): Kept {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Kept>;
      if (Array.isArray(parsed.courses)) {
        return { until: parsed.until ?? null, preparedAt: parsed.preparedAt ?? null, courses: parsed.courses };
      }
    }
  } catch {
    /* nothing kept yet */
  }
  return { until: null, preparedAt: null, courses: [] };
}

function saveKept(kept: Kept): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    /* the list is fetched again next time */
  }
}

const mb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

const ROLE = {
  lecturer_notes: 'm_away.role.notes',
  slides: 'm_away.role.slides',
  book: 'm_away.role.book',
  past_paper: 'm_away.role.paper',
} as const;
const roleOf = (role: string | null): string =>
  role !== null && Object.hasOwn(ROLE, role) ? t(ROLE[role as keyof typeof ROLE]) : t('m_away.role.file');

export function AwayScreen() {
  const [kept, setKept] = useState<Kept>(loadKept);
  const [onPhone, setOnPhone] = useState<Set<string>>(new Set());
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [reading, setReading] = useState<{ part: ReadingPart; start: number } | null>(null);
  const [pageFor, setPageFor] = useState<Record<string, string>>({});

  useEffect(() => {
    void shelfKeys().then(setOnPhone);
  }, [busy]);

  const say = (line: string) => setLog((l) => [...l, line]);

  async function prepare() {
    setBusy(true);
    setLog([]);
    try {
      say(t('m_away.telling', { n: days }));
      const trip = await deskPost<{ until: string | null; days: number; courses: TripCourse[] }>('/api/mobile/trip', { days });
      if (!trip.ok || !trip.value) {
        say(t('m_away.unreachable', { reason: trip.message }));
        return;
      }
      const courses = trip.value.courses;
      const next: Kept = { until: trip.value.until, preparedAt: new Date().toISOString(), courses };
      saveKept(next);
      setKept(next);

      say(t('m_away.takingDay'));
      await connect(true);
      say(t('m_away.cardsHere', { n: cardStore.get().cards.length }));
      say(t('m_away.takingBites'));
      await syncBites().catch(() => undefined);

      const files = courses.flatMap((c) => c.files);
      const total = files.reduce((n, f) => n + f.bytes, 0);
      say(t('m_away.keeping', { n: files.length, size: mb(total) }));
      let keptCount = 0;
      let failed = 0;
      for (const [i, f] of files.entries()) {
        const r = await keepFile(f.id);
        if (r.ok) keptCount++;
        else {
          failed++;
          say(`  ${t('m_away.notKept', { file: f.filename, reason: r.message ?? t('m_away.noAnswer') })}`);
        }
        if ((i + 1) % 5 === 0 || i === files.length - 1) say(`  ${i + 1} / ${files.length}`);
      }
      setOnPhone(await shelfKeys());
      say(
        failed === 0
          ? t('m_away.ready', { n: keptCount, days: trip.value.days })
          : t('m_away.partly', { kept: keptCount, failed }),
      );
    } finally {
      setBusy(false);
    }
  }

  async function endTrip() {
    setBusy(true);
    try {
      await unpinAll();
      const r = await deskPost('/api/mobile/trip', { days: 0 });
      const next: Kept = { ...kept, until: null };
      saveKept(next);
      setKept(next);
      setLog([r.ok ? t('m_away.ended') : t('m_away.endedLocal')]);
    } finally {
      setBusy(false);
    }
  }

  if (reading) {
    return (
      <div>
        <div className="row">
          <button className="btn small ghost" onClick={() => setReading(null)}>{t('m_away.shelf')}</button>
          <span className="small muted">{reading.part.filename}</span>
        </div>
        <PdfReader sessionId="" parts={[reading.part]} startPage={reading.start} />
      </div>
    );
  }

  const away = kept.until !== null && Date.parse(kept.until) > Date.now();
  const allFiles = kept.courses.flatMap((c) => c.files);
  const held = allFiles.filter((f) => onPhone.has(f.id)).length;

  return (
    <div>
      <h2 className="sheet-title">{t('m_away.title')}</h2>
      <p className="small muted">{t('m_away.intro')}</p>

      <div className="card">
        {away ? (
          <p className="small">
            {t('m_away.until', {
              date: new Date(kept.until!).toLocaleDateString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short' }),
              held,
              total: allFiles.length,
            })}
          </p>
        ) : (
          <p className="small">{allFiles.length > 0 ? t('m_away.held', { held, total: allFiles.length }) : t('m_away.nothing')}</p>
        )}
        <div className="row wrap">
          {[3, 7, 10, 14].map((d) => (
            <button key={d} className={d === days ? 'btn small primary' : 'btn small'} disabled={busy} onClick={() => setDays(d)}>
              {t('m_away.days', { n: d })}
            </button>
          ))}
        </div>
        <div className="row">
          <button className="btn primary wide" disabled={busy} onClick={() => void prepare()}>
            {busy ? t('m_away.preparing') : away ? t('m_away.prepareAgain') : t('m_away.prepare')}
          </button>
        </div>
        {away && (
          <div className="row">
            <button className="btn small ghost" disabled={busy} onClick={() => void endTrip()}>
              {t('m_away.end')}
            </button>
          </div>
        )}
        {log.length > 0 && (
          <div className="small" style={{ marginTop: 8 }}>
            {log.map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </div>
        )}
      </div>

      {kept.courses.map((c) => (
        <div className="card" key={c.courseId}>
          <h3>{c.label}</h3>
          {c.files.map((f) => {
            const here = onPhone.has(f.id);
            const start = Math.max(1, Math.min(Number(pageFor[f.id]) || 1, f.pages ?? 100_000));
            return (
              <div className="row wrap" key={f.id} style={{ alignItems: 'center' }}>
                <button
                  className="btn small"
                  disabled={!here}
                  onClick={() => setReading({ part: { documentId: f.id, filename: f.filename, firstPage: 1, lastPage: f.pages ?? 100_000 }, start })}
                >
                  {here ? t('m_away.open') : t('m_away.notHere')}
                </button>
                <span className="small" style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  {f.filename}
                  <span className="muted">
                    {' · '}
                    {roleOf(f.role)}
                    {f.pages ? ` · ${t('m_away.pages', { n: f.pages })}` : ''}
                    {` · ${mb(f.bytes)}`}
                  </span>
                </span>
                {here && (f.pages ?? 0) > 20 && (
                  <input
                    className="input"
                    style={{ width: 70 }}
                    inputMode="numeric"
                    placeholder={t('m_away.page')}
                    value={pageFor[f.id] ?? ''}
                    onChange={(e) => setPageFor({ ...pageFor, [f.id]: e.target.value.replace(/\D/g, '').slice(0, 5) })}
                  />
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The trip list as the desk last gave it, for the menu's badge. */
export function awayUntil(): string | null {
  return loadKept().until;
}

/** Fetch the shelf list again (at home) without preparing anything. */
export async function refreshAwayList(): Promise<void> {
  const r = await deskGet<{ until: string | null; courses: TripCourse[] }>('/api/mobile/trip');
  if (!r.ok || !r.value) return;
  const before = loadKept();
  saveKept({ ...before, until: r.value.until, courses: r.value.courses });
}

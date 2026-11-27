/**
 * Discover: where your term comes from, and what else is out there about it.
 *
 * Two different motions behind one switcher, and the split is worth naming because the screen
 * hides it well. **Courses** is a thing you do once a term: you press a button, ATLAS reads your
 * university's catalogue, and you tick what is yours. The other four tabs are a feed — a job runs
 * every hour against a fixed set of publishers and leaves what it found here, whether or not
 * anybody was looking.
 *
 * What they have in common is the rule that matters (§16): nothing on this screen is a fact about
 * your degree until you say so. Ticking a course creates it; keeping a find attaches it. Until
 * then every card is a proposal carrying the reason it was made — for a find, the actual phrases
 * from your own syllabus that matched — so "why am I being shown this?" always has an answer
 * better than a number (§63).
 *
 * Links open in the system browser, never in this window. The shell enforces that; the feed also
 * refuses to store anything that is not `https:` in the first place.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  type DiscoveredCourseRow,
  type DiscoveryResult,
  type FeedView,
  type FindView,
} from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { Lessons } from './Lessons.tsx';
import { Puzzles } from './Puzzles.tsx';

/** A programme row, with the faculty path that tells three identical names apart. */
interface Programme {
  id: string;
  name: string;
  path: string | null;
}

type Tab = 'courses' | 'reading' | 'lessons' | 'video' | 'course' | 'event' | 'puzzles';

const TABS: readonly { id: Tab; label: string; hint: string }[] = [
  { id: 'courses', label: 'My courses', hint: 'read your university’s catalogue and pick your term' },
  { id: 'reading', label: 'Readings', hint: 'lecture notes, free textbooks, and short articles on your subjects' },
  { id: 'lessons', label: 'Lessons', hint: 'the lesson for what your class is on — your favourite teacher’s first — and how much of each course every teacher covers' },
  { id: 'video', label: 'Edutainment', hint: 'what is new from channels that make your subjects interesting' },
  { id: 'course', label: 'Free courses', hint: 'whole courses, free, for restarting a subject' },
  { id: 'event', label: 'Campus', hint: 'what your university is announcing' },
  { id: 'puzzles', label: 'Puzzles', hint: 'new problems in the style of Codeforces 800–1400, mathematics only — and the classics' },
];

/** Where a find came from, said the way a person would say it. */
const PROVIDER: Record<string, string> = {
  mit_notes: 'MIT OpenCourseWare',
  mit_video: 'MIT OpenCourseWare',
  mit_course: 'MIT',
  open_textbooks: 'Open Textbook Library',
  youtube: 'YouTube',
  deu_news: 'DEÜ',
  quanta: 'Quanta Magazine',
  plus_maths: 'Plus Magazine',
};

export function Discover({
  notify,
  refresh,
}: {
  notify: (text: string, danger?: boolean) => void;
  refresh: () => void;
}) {
  const [tab, setTab] = useState<Tab>('courses');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Discover</h1>
          <div className="page-sub">{TABS.find((t) => t.id === tab)?.hint}</div>
        </div>
      </div>

      <div className="row wrap" style={{ marginBottom: 16 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`btn sm${tab === t.id ? ' primary' : ' ghost'}`}
            aria-current={tab === t.id}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'courses' ? (
        <Catalogue notify={notify} refresh={refresh} />
      ) : tab === 'lessons' ? (
        <Lessons notify={notify} />
      ) : tab === 'puzzles' ? (
        <Puzzles notify={notify} />
      ) : (
        <Feed kind={tab} notify={notify} refresh={refresh} />
      )}
    </>
  );
}

// --- the feed ---------------------------------------------------------------------------

function Feed({
  kind,
  notify,
  refresh,
}: {
  kind: 'reading' | 'video' | 'course' | 'event';
  notify: (text: string, danger?: boolean) => void;
  refresh: () => void;
}) {
  const [feed, setFeed] = useState<FeedView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setFeed(await api.finds(kind));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not read what has been found.', true);
    }
  }, [kind, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const sweep = async () => {
    setBusy('Looking…');
    try {
      const report = await api.refreshFinds();
      notify(report.line);
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not look right now.', true);
    } finally {
      setBusy(null);
    }
  };

  const keep = async (find: FindView) => {
    try {
      await api.saveFind(find.id);
      notify(
        find.courseTitle === null
          ? 'Kept.'
          : `Kept — it is on ${find.courseTitle} now, with where it came from recorded.`,
      );
      await load();
      refresh();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not keep that.', true);
    }
  };

  const drop = async (find: FindView) => {
    try {
      await api.hideFind(find.id);
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not hide that.', true);
    }
  };

  const swept = feed?.lastSweep;

  return (
    <Card
      title={TABS.find((t) => t.id === kind)?.label ?? 'Found'}
      action={
        <button className="btn sm" disabled={busy !== null} onClick={() => void sweep()}>
          {busy ?? 'Look now'}
        </button>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        {feed?.note}{' '}
        {swept
          ? `Last looked ${when(swept.at)} — ${swept.fetched} request${swept.fetched === 1 ? '' : 's'}.`
          : 'It has not run yet; it runs every hour, or press Look now.'}
      </p>

      {feed !== null && feed.coarse.length > 0 && kind !== 'event' && (
        <div className="banner warn">
          {feed.coarse.join(', ')} {feed.coarse.length === 1 ? 'has' : 'have'} no weekly topics, so
          ATLAS can only match on the course name — which is why some of these are only roughly
          right. Add the topics from <strong>My courses</strong> and this gets much sharper.
        </div>
      )}

      {feed === null ? (
        <Empty>Reading…</Empty>
      ) : feed.finds.length === 0 ? (
        <Empty>
          Nothing yet. ATLAS looks for material about the topics on your syllabus — if your courses
          have no weekly topics, add them from My courses first.
        </Empty>
      ) : (
        <div className="list">
          {feed.finds.map((find) => (
            <div key={find.id} className="list-row notice">
              <div className="row wrap" style={{ marginBottom: 4 }}>
                <a href={find.url} target="_blank" rel="noreferrer noopener">
                  {find.title}
                </a>
                <div className="spacer" />
                {find.state === 'saved' && <Pill tone="ok">kept</Pill>}
                <Pill>{PROVIDER[find.provider] ?? find.provider}</Pill>
              </div>

              {find.summary !== null && (
                <div className="small muted" style={{ marginBottom: 6 }}>
                  {find.summary.length > 240 ? `${find.summary.slice(0, 240)}…` : find.summary}
                </div>
              )}

              <div className="row wrap small muted">
                {find.matched.length > 0 ? (
                  <span>
                    Because your syllabus says{' '}
                    <strong>{find.matched.slice(0, 3).map((m) => `“${m}”`).join(', ')}</strong>
                    {find.courseTitle !== null && ` · ${find.courseTitle}`}
                  </span>
                ) : find.provider === 'deu_news' ? (
                  <span>From your university’s own news feed.</span>
                ) : (
                  <span>New from a source that covers your subjects.</span>
                )}
                {find.author !== null && <span>· {find.author}</span>}
                <div className="spacer" />
                {find.state !== 'saved' && (
                  <button className="btn sm" onClick={() => void keep(find)}>
                    {find.courseTitle === null ? 'Keep' : 'Add to my course'}
                  </button>
                )}
                <button className="btn sm ghost" onClick={() => void drop(find)}>
                  Not this
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="small muted">
        ATLAS asks six places and no others: MIT’s open course library, the Open Textbook Library,
        a fixed list of channels, two magazines, and your university’s news feed. It never follows a
        link out of what they return — those are only shown to you.
      </p>
    </Card>
  );
}

/** "3 hours ago", without pulling in a date library for one line. */
function when(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (!Number.isFinite(minutes)) return 'recently';
  if (minutes < 2) return 'just now';
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

// --- the catalogue ----------------------------------------------------------------------

/**
 * Three steps and they are deliberately separate: read the programme list, read one programme's
 * courses, then say which of them are yours. Nothing is created until the last step — the
 * catalogue lists what a programme *offers*, and a screen that adopted everything would hand a
 * first-year student the whole four-year degree as this term's plan.
 */
function Catalogue({
  notify,
  refresh,
}: {
  notify: (text: string, danger?: boolean) => void;
  refresh: () => void;
}) {
  const [programmes, setProgrammes] = useState<Programme[]>([]);
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Programme | null>(null);
  const [found, setFound] = useState<DiscoveryResult | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  const loadProgrammes = useCallback(async () => {
    setBusy('Asking the university what it teaches…');
    try {
      const result = await api.programmes();
      setProgrammes(result.programmes);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not reach the catalogue.', true);
    } finally {
      setBusy(null);
    }
  }, [notify]);

  useEffect(() => {
    void loadProgrammes();
  }, [loadProgrammes]);

  /*
   * Searched over the faculty path as well as the name, because the university runs several
   * programmes with the same name and the only thing that tells them apart is which faculty they sit
   * in. Nothing is listed until something is typed: seven hundred names in alphabetical order is
   * not a list anybody reads, it is a list people scroll past.
   */
  const matching = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase('tr');
    if (needle.length < 2) return [];
    return programmes
      .filter((p) => `${p.name} ${p.path ?? ''}`.toLocaleLowerCase('tr').includes(needle))
      .slice(0, 40);
  }, [programmes, search]);

  const openProgramme = async (programme: Programme) => {
    setBusy(`Reading ${programme.name}…`);
    try {
      const result = await api.discoverCourses({ programmeId: programme.id, programmeName: programme.name });
      setChosen(programme);
      setFound(result);
      setTicked(new Set());
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not read that programme.', true);
    } finally {
      setBusy(null);
    }
  };

  const toggle = (code: string) => {
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const adopt = async () => {
    if (found === null || ticked.size === 0) return;
    const wanted = found.courses.filter((c) => ticked.has(c.code));

    setBusy(`Reading ${wanted.length} course page${wanted.length === 1 ? '' : 's'}…`);
    try {
      const report = await api.adoptCourses({
        sourceId: found.sourceId,
        courses: wanted.map((c) => ({
          code: c.code,
          name: c.name,
          ects: c.ects,
          ogrBirimKod: c.ogrBirimKod,
          dersKod: c.dersKod,
        })),
      });
      notify(report.line);
      setTicked(new Set());
      await openProgramme(chosen ?? { id: found.programmeId, name: found.programmeName ?? '', path: null });
      refresh();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not add those courses.', true);
    } finally {
      setBusy(null);
    }
  };

  const bySemester = (semester: 'fall' | 'spring' | null): DiscoveredCourseRow[] =>
    (found?.courses ?? []).filter((c) => c.semester === semester);

  return (
    <>
      {busy && <div className="banner">{busy}</div>}

      <div className="grid cols-2">
        <Card title="Your programme">
          <label className="field small" style={{ marginBottom: 10 }}>
            <span className="muted">
              Search {programmes.length} programmes — every faculty and every level
            </span>
            <input
              className="input"
              value={search}
              placeholder="Matematik, Bilgisayar, İktisat…"
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>

          {search.trim().length < 2 ? (
            <Empty>Type a couple of letters of your programme's name.</Empty>
          ) : matching.length === 0 ? (
            <Empty>Nothing matches that.</Empty>
          ) : (
            <div className="list">
              {matching.map((programme) => (
                <button
                  key={programme.id}
                  className="list-row notice"
                  aria-current={chosen?.id === programme.id}
                  disabled={busy !== null}
                  onClick={() => void openProgramme(programme)}
                >
                  <div>{programme.name}</div>
                  {programme.path !== null && (
                    <div className="small muted">{programme.path}</div>
                  )}
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card
          title={chosen ? chosen.name : 'Courses'}
          action={
            found && (
              <button className="btn primary sm" disabled={busy !== null || ticked.size === 0} onClick={() => void adopt()}>
                Add {ticked.size > 0 ? ticked.size : ''} to my courses
              </button>
            )
          }
        >
          {found === null ? (
            <Empty>Pick a programme and its courses appear here.</Empty>
          ) : (
            <>
              <p className="small muted" style={{ marginTop: 0 }}>{found.note}</p>

              {(['fall', 'spring', null] as const).map((semester) => {
                const rows = bySemester(semester);
                if (rows.length === 0) return null;
                return (
                  <div key={semester ?? 'other'} style={{ marginBottom: 14 }}>
                    <h4 className="muted small" style={{ margin: '10px 0 6px' }}>
                      {semester === 'fall' ? 'Güz' : semester === 'spring' ? 'Bahar' : 'Unplaced'}
                      {' · '}{rows.length}
                    </h4>
                    <div className="list">
                      {rows.map((course) => (
                        <label key={`${course.code}-${course.semester}`} className="list-row">
                          <input
                            type="checkbox"
                            checked={ticked.has(course.code)}
                            disabled={busy !== null}
                            onChange={() => toggle(course.code)}
                          />
                          <span className="mono">{course.code}</span>
                          <span>{course.name}</span>
                          <div className="spacer" />
                          {course.ects !== null && <span className="small muted">{course.ects} AKTS</span>}
                          {!course.compulsory && <Pill>seçmeli</Pill>}
                          {course.alreadyAdded && <Pill tone="ok">added</Pill>}
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}

              <p className="small muted">
                Read from <span className="mono">{found.url}</span>. Adding a course also brings its
                weekly topics, learning outcomes, recommended reading and exam weights — but never an
                exam date, because the catalogue does not state one.
              </p>
            </>
          )}
        </Card>
      </div>
    </>
  );
}

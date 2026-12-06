import { useEffect, useMemo, useState } from 'react';
import { api, type Course, type CourseWeeks, type DocumentRow } from '../api.ts';
import { Card, Empty, Pill, titleCase } from '../ui.tsx';
import { t, tp, type Key } from '../i18n.ts';

/**
 * What has been put in, and what has not — every course at once, or one course alone, by what each
 * file is (the lecturer's notes, the book, past papers…) and by its file type (PDF, photo, Word,
 * slides).
 *
 * All courses: one row per course, a column per kind; an empty cell in a kind a course should have
 * (the lecturer's notes, the book, past papers) is marked as missing, and the weeks column says how
 * many of the weeks the class has reached have class photos or notes filed. One course: the same
 * counts, a strip of its weeks — filled, reached and empty, not reached yet — and its files.
 *
 * Everything here is read from the record; nothing is sent anywhere.
 */

type KindKey = 'lecturer_notes' | 'book' | 'past_paper' | 'student_notes' | 'photos' | 'other' | 'unsaid';
type Format = 'pdf' | 'image' | 'word' | 'slides' | 'text' | 'web' | 'notesApp' | 'other';

const KINDS: readonly { key: KindKey; label: Key }[] = [
  { key: 'lecturer_notes', label: 'library.role.lecturer_notes' },
  { key: 'book', label: 'library.role.book' },
  { key: 'past_paper', label: 'library.role.past_paper' },
  { key: 'student_notes', label: 'library.role.student_notes' },
  { key: 'photos', label: 'track.kind.photos' },
  { key: 'other', label: 'library.role.other' },
  { key: 'unsaid', label: 'library.notSaid' },
];
/** The kinds a course is expected to have; an empty one is flagged. */
const EXPECTED: ReadonlySet<KindKey> = new Set(['lecturer_notes', 'book', 'past_paper']);

const FORMATS: readonly { key: Format; label: Key }[] = [
  { key: 'pdf', label: 'track.format.pdf' },
  { key: 'image', label: 'track.format.image' },
  { key: 'word', label: 'track.format.word' },
  { key: 'slides', label: 'track.format.slides' },
  { key: 'text', label: 'track.format.text' },
  { key: 'web', label: 'track.format.web' },
  { key: 'notesApp', label: 'track.format.notesApp' },
  { key: 'other', label: 'track.format.other' },
];
/** Columns the all-courses table always shows; the other file types only once some file is one. */
const ALWAYS: ReadonlySet<Format> = new Set(['pdf', 'image']);

const kindOf = (d: DocumentRow): KindKey => d.role ?? (d.fromPhotos ? 'photos' : 'unsaid');

export function formatOf(d: Pick<DocumentRow, 'mime' | 'filename'>): Format {
  const mime = d.mime.toLowerCase();
  const ext = (/\.([a-z0-9]{1,8})$/i.exec(d.filename)?.[1] ?? '').toLowerCase();
  // A handwriting app's export keeps its own name even when the core stored it read as a PDF.
  if (['goodnotes', 'note', 'sdoc', 'sdocx', 'one'].includes(ext)) return 'notesApp';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif', 'gif', 'bmp', 'tif', 'tiff'].includes(ext)) return 'image';
  if (mime.includes('presentation') || mime.includes('powerpoint') || ['ppt', 'pptx', 'odp', 'key'].includes(ext)) return 'slides';
  if (mime.includes('word') || mime.includes('opendocument.text') || ['doc', 'docx', 'odt', 'rtf'].includes(ext)) return 'word';
  if (mime === 'text/html' || ['html', 'htm'].includes(ext)) return 'web';
  if (mime.startsWith('text/') || ['txt', 'md', 'tex'].includes(ext)) return 'text';
  return 'other';
}

const courseLabel = (c: Course | undefined): string => (c ? (c.code ? `${c.code} · ${titleCase(c.title)}` : titleCase(c.title)) : t('library.noCourse'));
const kb = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export function FileCoverage({ documents, courses }: { documents: DocumentRow[]; courses: Course[] }) {
  const [weeks, setWeeks] = useState<CourseWeeks[]>([]);
  const [scope, setScope] = useState<string>('all');
  const [kind, setKind] = useState<KindKey | 'all'>('all');
  const [format, setFormat] = useState<Format | 'all'>('all');

  useEffect(() => {
    let live = true;
    void api.courseWeeks().then((w) => live && setWeeks(w)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [documents.length]);

  const weeksOf = useMemo(() => new Map(weeks.map((w) => [w.courseId, w])), [weeks]);
  const inScope = useMemo(
    () => documents.filter((d) => (scope === 'all' ? true : scope === 'none' ? d.courseId === null : d.courseId === scope)),
    [documents, scope],
  );
  const shown = useMemo(
    () => inScope.filter((d) => (kind === 'all' || kindOf(d) === kind) && (format === 'all' || formatOf(d) === format)),
    [inScope, kind, format],
  );
  const count = (docs: readonly DocumentRow[], k: KindKey) => docs.filter((d) => kindOf(d) === k).length;
  const countFormat = (docs: readonly DocumentRow[], f: Format) => docs.filter((d) => formatOf(d) === f).length;
  const formatCols = FORMATS.filter((f) => ALWAYS.has(f.key) || documents.some((d) => formatOf(d) === f.key));
  // The kinds a course should have always get a column; the others only once some course has one.
  const filed = documents.filter((d) => d.courseId !== null);
  const kindCols = KINDS.filter((k) => EXPECTED.has(k.key) || filed.some((d) => kindOf(d) === k.key));
  const course = courses.find((c) => c.id === scope);
  const unfiled = documents.filter((d) => d.courseId === null).length;

  return (
    <>
      <Card title={t('track.title')}>
        <p className="small muted" style={{ marginTop: 0 }}>{t('track.sub')}</p>
        <div className="track-chips" role="group" aria-label={t('track.scope')}>
          <button className={`library-chip${scope === 'all' ? ' on' : ''}`} onClick={() => setScope('all')}>
            <strong>{t('track.allCourses')}</strong>
            <span>{tp('library.count', documents.length)}</span>
          </button>
          {courses.map((c) => (
            <button key={c.id} className={`library-chip${scope === c.id ? ' on' : ''}`} onClick={() => setScope(c.id)}>
              <strong>{c.code ?? titleCase(c.title)}</strong>
              <span>{tp('library.count', documents.filter((d) => d.courseId === c.id).length)}</span>
            </button>
          ))}
          {unfiled > 0 && (
            <button className={`library-chip${scope === 'none' ? ' on' : ''}`} onClick={() => setScope('none')}>
              <strong>{t('library.no_course_2')}</strong>
              <span>{tp('library.count', unfiled)}</span>
            </button>
          )}
        </div>

        {scope === 'all' ? (
          <div className="track-table-wrap">
            <table className="track-table">
              <thead>
                <tr className="track-groups">
                  <th />
                  <th colSpan={kindCols.length}>{t('track.what')}</th>
                  <th colSpan={formatCols.length} className="track-split">{t('track.fileType')}</th>
                  <th className="track-split" />
                </tr>
                <tr>
                  <th>{t('track.course')}</th>
                  {kindCols.map((k) => <th key={k.key}>{t(k.label)}</th>)}
                  {formatCols.map((f, i) => <th key={f.key} className={i === 0 ? 'track-split' : ''}>{t(f.label)}</th>)}
                  <th className="track-split" title={t('track.weeksWhy')}>{t('track.weeks')}</th>
                </tr>
              </thead>
              <tbody>
                {courses.map((c) => {
                  const docs = documents.filter((d) => d.courseId === c.id);
                  const w = weeksOf.get(c.id);
                  const reached = w ? w.weeks.filter((x) => x.reached) : [];
                  const filled = reached.filter((x) => x.photos > 0 || x.notes > 0).length;
                  return (
                    <tr key={c.id} onClick={() => setScope(c.id)} className="track-row">
                      <th scope="row">{courseLabel(c)}</th>
                      {kindCols.map((k) => {
                        const n = count(docs, k.key);
                        const missing = n === 0 && EXPECTED.has(k.key);
                        return (
                          <td key={k.key} className={missing ? 'missing' : n === 0 ? 'zero' : ''}>
                            {missing ? t('track.none') : n === 0 ? '·' : n}
                          </td>
                        );
                      })}
                      {formatCols.map((f, i) => {
                        const n = countFormat(docs, f.key);
                        return (
                          <td key={f.key} className={[i === 0 ? 'track-split' : '', n === 0 ? 'zero' : ''].join(' ').trim()}>
                            {n === 0 ? '·' : n}
                          </td>
                        );
                      })}
                      <td className={`track-split${reached.length > 0 && filled < reached.length ? ' gap' : ''}`}>
                        {reached.length === 0 ? '·' : `${filled}/${reached.length}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {courses.length === 0 && <Empty>{t('track.noCourses')}</Empty>}
          </div>
        ) : (
          <>
            <div className="track-kinds">
              {KINDS.map((k) => {
                const n = count(inScope, k.key);
                if (n === 0 && !EXPECTED.has(k.key)) return null;
                return (
                  <span key={k.key} className={`track-kind${n === 0 ? ' missing' : ''}`}>
                    <strong>{n === 0 ? t('track.none') : n}</strong> {t(k.label)}
                  </span>
                );
              })}
            </div>
            {inScope.length > 0 && (
              <div className="track-kinds track-formats" aria-label={t('track.fileType')}>
                {FORMATS.map((f) => {
                  const n = countFormat(inScope, f.key);
                  return n === 0 ? null : (
                    <span key={f.key} className="track-kind">
                      <strong>{n}</strong> {t(f.label)}
                    </span>
                  );
                })}
              </div>
            )}
            {course && (() => {
              const w = weeksOf.get(course.id);
              if (!w || w.weeks.length === 0) return <p className="small muted">{t('track.noWeeks')}</p>;
              const empty = w.weeks.filter((x) => x.reached && x.photos === 0 && x.notes === 0).map((x) => x.weekNo);
              return (
                <>
                  <div className="track-weeks" aria-label={t('track.weeks')}>
                    {w.weeks.map((x) => {
                      const state = !x.reached ? 'ahead' : x.photos > 0 || x.notes > 0 ? 'filled' : 'empty';
                      return (
                        <span key={x.weekNo} className={`track-week ${state}`}
                              title={t('track.weekTip', { week: x.weekNo, photos: x.photos, notes: x.notes, topics: x.topics })}>
                          {x.weekNo}
                        </span>
                      );
                    })}
                  </div>
                  <p className="small muted" style={{ marginBottom: 0 }}>
                    {empty.length > 0 ? t('track.emptyWeeks', { weeks: empty.join(', ') }) : t('track.allWeeks')}
                  </p>
                </>
              );
            })()}
          </>
        )}
      </Card>

      <Card title={t('track.files', { n: shown.length })}>
        <div className="track-filters">
          <span className="small muted">{t('track.byKind')}</span>
          <button className={`btn sm${kind === 'all' ? ' primary' : ' ghost'}`} onClick={() => setKind('all')}>{t('track.all')}</button>
          {KINDS.map((k) => {
            const n = count(inScope, k.key);
            return n === 0 ? null : (
              <button key={k.key} className={`btn sm${kind === k.key ? ' primary' : ' ghost'}`} onClick={() => setKind(k.key)}>
                {t(k.label)} <span className="muted">{n}</span>
              </button>
            );
          })}
        </div>
        <div className="track-filters">
          <span className="small muted">{t('track.byFormat')}</span>
          <button className={`btn sm${format === 'all' ? ' primary' : ' ghost'}`} onClick={() => setFormat('all')}>{t('track.all')}</button>
          {FORMATS.map((f) => {
            const n = inScope.filter((d) => formatOf(d) === f.key).length;
            return n === 0 ? null : (
              <button key={f.key} className={`btn sm${format === f.key ? ' primary' : ' ghost'}`} onClick={() => setFormat(f.key)}>
                {t(f.label)} <span className="muted">{n}</span>
              </button>
            );
          })}
        </div>
        {shown.length === 0 ? (
          <Empty>{inScope.length === 0 ? t('library.nothing_yet') : t('library.nothing_matches')}</Empty>
        ) : (
          <div className="list">
            {[...shown].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((d) => (
              <div key={d.id} className="list-row">
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{d.filename}</span>
                {scope === 'all' && <span className="small muted">{courseLabel(courses.find((c) => c.id === d.courseId))}</span>}
                <div className="spacer" />
                <Pill>{t(KINDS.find((k) => k.key === kindOf(d))!.label)}</Pill>
                <Pill>{t(FORMATS.find((f) => f.key === formatOf(d))!.label)}</Pill>
                <span className="small muted mono">
                  {d.pageCount !== null ? `${tp('track.pages', d.pageCount)} · ` : ''}{kb(d.byteSize)} · {d.createdAt.slice(0, 10)}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}

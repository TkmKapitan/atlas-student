import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card } from './DeskScreens.tsx';
import { deskGet, unreachable } from './link.ts';
import {
  PHONE_SHARE_BYTES,
  acceptShare,
  closeShare,
  dropWaiting,
  keepForHome,
  makeShare,
  openShare,
  sendFile,
  shareCatalog,
  shareSheetAvailable,
  waitingFile,
  type WaitingFile,
} from './share.ts';
import { t, tp, dateLocale, serverText, useLang, type Key } from '../../desktop/src/i18n.ts';
import type { ShareCatalogView, ShareCourseChoice, ShareItemType, SharePreviewView, ShareReceiptView } from '../../desktop/src/api.ts';

/**
 * Share with a friend, on the phone: the same two halves as the desk's Share screen. Send — pick
 * from a course, the desk makes one `.atlas` file, and Android's share sheet sends it (WhatsApp,
 * mail, Drive…). Open — a friend's file, chosen here or opened from WhatsApp with "Open with ATLAS",
 * shown first, each course put where the student says, then taken in. Both need the desk; a file
 * that comes while it is out of reach waits on the phone.
 */

/** A file handed over by Android ("Open with ATLAS"), counted so the same one is not opened twice. */
export type ShareIn = ({ file: File } | { tooBig: string }) & { n: number };

const TYPES: readonly ShareItemType[] = ['document', 'photo', 'note', 'card', 'lesson', 'meeting'];
const ICON: Record<ShareItemType, string> = { document: '📄', photo: '📷', note: '📝', card: '🃏', lesson: '🧭', meeting: '🗓️' };
const TYPE_KEY: Record<ShareItemType, Key> = {
  document: 'share.type.document',
  photo: 'share.type.photo',
  note: 'share.type.note',
  card: 'share.type.card',
  lesson: 'share.type.lesson',
  meeting: 'share.type.meeting',
};
const KIND_KEY: Record<ShareItemType, Key> = {
  document: 'share.kind.document',
  photo: 'share.kind.photo',
  note: 'share.kind.note',
  card: 'share.kind.card',
  lesson: 'share.kind.lesson',
  meeting: 'share.kind.meeting',
};
const PROBLEM_KEY: Record<string, Key> = {
  missing: 'share.problem.missing',
  damaged: 'share.problem.damaged',
  kind: 'share.problem.kind',
  no_course: 'share.problem.no_course',
};
const FROM_KEY = 'atlas.share.from';

const mb = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const clock = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dayName = (weekday: number): string => new Date(Date.UTC(2023, 0, 1 + weekday)).toLocaleDateString(dateLocale(), { weekday: 'short', timeZone: 'UTC' });
const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
};
const countLine = (counts: Partial<Record<ShareItemType, number>>): string =>
  TYPES.filter((k) => (counts[k] ?? 0) > 0)
    .map((k) => tp(`share.n.${k}`, counts[k] ?? 0))
    .join(' · ');
/** What the desk said, or — when it could not be reached — what to do about it. */
const said = (message: string): string => (unreachable(message) ? t('share.m.home') : serverText(message));

export function ShareScreen({ paired, handed }: { paired: boolean; handed: ShareIn | null }) {
  useLang();
  const [tab, setTab] = useState<'send' | 'open'>(handed ? 'open' : 'send');
  useEffect(() => {
    if (handed) setTab('open');
  }, [handed]);

  if (!paired) {
    return (
      <Card title={t('share.title')}>
        <p className="muted">{t('m_app.pair_with_the_desk_first')}</p>
      </Card>
    );
  }

  return (
    <>
      <Card title={t('share.title')}>
        <div className="segmented share-m-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'send'} className={`seg${tab === 'send' ? ' active' : ''}`} onClick={() => setTab('send')}>
            {t('share.tab.send')}
          </button>
          <button role="tab" aria-selected={tab === 'open'} className={`seg${tab === 'open' ? ' active' : ''}`} onClick={() => setTab('open')}>
            {t('share.tab.open')}
          </button>
        </div>
        <p className="small muted">{t('share.m.intro')}</p>
      </Card>
      {/* Both stay mounted, so switching tabs keeps what was picked or opened. */}
      <div hidden={tab !== 'send'}>
        <SendTab />
      </div>
      <div hidden={tab !== 'open'}>
        <OpenTab handed={handed} />
      </div>
    </>
  );
}

// --- sending -------------------------------------------------------------------------------------

type Picked = Record<ShareItemType, Set<string>>;
const emptyPick = (): Picked => ({ document: new Set(), photo: new Set(), note: new Set(), card: new Set(), lesson: new Set(), meeting: new Set() });

interface Row {
  readonly id: string;
  readonly title: string;
  readonly sub: string;
  readonly bytes: number;
  readonly pdfPages: number | null | false;
}

function rowsOf(catalog: ShareCatalogView, type: ShareItemType, courseId: string): Row[] {
  const labels = new Map(catalog.courses.map((c) => [c.id, c.label]));
  const course = (id: string | null) => (courseId ? '' : id ? (labels.get(id) ?? '') : t('share.noCourse'));
  const join = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(' · ');
  switch (type) {
    case 'document':
      return catalog.documents.map((d) => ({
        id: d.id,
        title: d.filename,
        sub: join([course(d.courseId), d.pages ? t('share.pagesOf', { n: d.pages }) : '', mb(d.bytes)]),
        bytes: d.bytes,
        pdfPages: /\.pdf$/i.test(d.filename) ? d.pages : false,
      }));
    case 'photo':
      return catalog.photos.map((p) => ({ id: p.id, title: p.filename, sub: join([course(p.courseId), p.weekNo ? t('share.week', { n: p.weekNo }) : '', mb(p.bytes)]), bytes: p.bytes, pdfPages: false }));
    case 'note':
      return catalog.notes.map((n) => ({ id: n.id, title: n.title, sub: join([course(n.courseId), n.topic]), bytes: 0, pdfPages: false }));
    case 'card':
      return catalog.cards.map((c) => ({ id: c.id, title: c.front.replace(/!\[[^\]\n]*\]\([^)]*\)/g, '🖼'), sub: join([course(c.courseId), c.topic]), bytes: 0, pdfPages: false }));
    case 'lesson':
      return catalog.lessons.map((l) => ({ id: l.nodeId, title: l.title, sub: join([course(l.courseId), l.topic, t('share.steps', { n: l.steps })]), bytes: 0, pdfPages: false }));
    case 'meeting':
      return catalog.meetings.map((m) => ({
        id: m.id,
        title: `${labels.get(m.courseId) ?? ''} · ${dayName(m.weekday)} ${clock(m.start)}–${clock(m.end)}`,
        sub: m.online ? t('share.online') : (m.room ?? ''),
        bytes: 0,
        pdfPages: false,
      }));
  }
}

function SendTab() {
  const [courseId, setCourseId] = useState('');
  const [catalog, setCatalog] = useState<ShareCatalogView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<Picked>(emptyPick);
  const [pages, setPages] = useState<Record<string, { from: string; to: string }>>({});
  const [openType, setOpenType] = useState<ShareItemType | null>(null);
  const [from, setFrom] = useState(() => {
    try {
      return localStorage.getItem(FROM_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setProblem(null);
    const got = await shareCatalog(courseId);
    setLoading(false);
    if (got.ok && got.value) setCatalog(got.value);
    else setProblem(got.message);
  }, [courseId]);
  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => {
    const out = {} as Record<ShareItemType, Row[]>;
    for (const type of TYPES) out[type] = catalog ? rowsOf(catalog, type, courseId) : [];
    return out;
  }, [catalog, courseId]);

  // Only what is on screen goes: something picked under another course is not sent unseen.
  const chosen = (type: ShareItemType) => rows[type].filter((r) => picked[type].has(r.id));
  const total = TYPES.reduce((n, type) => n + chosen(type).length, 0);
  const bytes = chosen('document').reduce((n, r) => n + r.bytes, 0) + chosen('photo').reduce((n, r) => n + r.bytes, 0);

  const toggle = (type: ShareItemType, id: string) =>
    setPicked((p) => {
      const next = { ...p, [type]: new Set(p[type]) };
      if (next[type].has(id)) next[type].delete(id);
      else next[type].add(id);
      return next;
    });
  const setAll = (type: ShareItemType, on: boolean) =>
    setPicked((p) => {
      const next = { ...p, [type]: new Set(p[type]) };
      for (const r of rows[type]) (on ? next[type].add(r.id) : next[type].delete(r.id));
      return next;
    });

  const pageRange = (id: string, of: number | null): { from: number; to: number } | null | 'bad' => {
    const r = pages[id];
    if (!r || (r.from.trim() === '' && r.to.trim() === '')) return null;
    const a = Number(r.from || '1');
    const b = Number(r.to || String(of ?? a));
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || (of !== null && b > of)) return 'bad';
    return { from: a, to: b };
  };

  const make = async () => {
    const documents: { id: string; pages: { from: number; to: number } | null }[] = [];
    for (const r of chosen('document')) {
      const range = r.pdfPages === false ? null : pageRange(r.id, r.pdfPages);
      if (range === 'bad') {
        setResult({ text: t('share.pagesBad', { name: r.title }), ok: false });
        return;
      }
      documents.push({ id: r.id, pages: range });
    }
    setBusy(true);
    setResult(null);
    try {
      localStorage.setItem(FROM_KEY, from.trim());
    } catch {
      // Remembering the name is a convenience; without storage it is asked again.
    }
    const made = await makeShare({
      from: from.trim(),
      message: message.trim(),
      documents,
      photos: chosen('photo').map((r) => r.id),
      notes: chosen('note').map((r) => r.id),
      cards: chosen('card').map((r) => r.id),
      lessons: chosen('lesson').map((r) => r.id),
      meetings: chosen('meeting').map((r) => r.id),
    });
    if (!made.ok || !made.value) {
      setBusy(false);
      setResult({ text: said(made.message), ok: false });
      return;
    }
    try {
      const how = await sendFile(made.value.bytes, made.value.filename, t('share.title'));
      setResult({ text: t(how === 'sent' ? 'share.m.sent' : 'share.m.saved', { name: made.value.filename }), ok: true });
    } catch (e) {
      setResult({ text: serverText(e instanceof Error ? e.message : String(e)), ok: false });
    } finally {
      setBusy(false);
    }
  };

  if (!catalog) {
    return (
      <Card>
        {problem ? (
          <>
            <p className="warn-text small">{said(problem)}</p>
            <button className="btn wide" disabled={loading} onClick={() => void load()}>
              {loading ? '…' : t('m_desk.refresh')}
            </button>
          </>
        ) : (
          <p className="muted">{t('share.loading')}</p>
        )}
      </Card>
    );
  }

  const empty = TYPES.every((type) => rows[type].length === 0);

  return (
    <>
      <Card title={t('share.pick')}>
        <label className="field">
          <span>{t('share.course')}</span>
          <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">{t('share.allCourses')}</option>
            {catalog.courses.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </label>
        {problem && <p className="warn-text small">{said(problem)}</p>}
        {empty && <p className="muted small">{t('share.nothing')}</p>}
        {TYPES.filter((type) => rows[type].length > 0).map((type) => {
          const list = rows[type];
          const on = chosen(type).length;
          const isOpen = openType === type;
          return (
            <div key={type} className="share-m-sec">
              <div className="row">
                <button className="share-m-head" aria-expanded={isOpen} onClick={() => setOpenType(isOpen ? null : type)}>
                  {isOpen ? '▾' : '▸'} {ICON[type]} {t(TYPE_KEY[type])} <span className="muted">({on}/{list.length})</span>
                </button>
                <span className="spacer" />
                <button className="btn small" onClick={() => setAll(type, on !== list.length)}>
                  {on === list.length ? t('share.none') : t('share.all')}
                </button>
              </div>
              {isOpen &&
                list.map((r) => {
                  const isOn = picked[type].has(r.id);
                  return (
                    <div key={r.id} className={`share-m-row${isOn ? ' on' : ''}`}>
                      <label className="share-m-pick">
                        <input type="checkbox" checked={isOn} onChange={() => toggle(type, r.id)} />
                        <span className="share-m-body">
                          <span className="share-m-name">{r.title}</span>
                          {r.sub && <span className="small muted">{r.sub}</span>}
                        </span>
                      </label>
                      {isOn && r.pdfPages !== false && (
                        <div className="share-m-pages small">
                          <span className="muted">{t('share.pages')}</span>
                          <input
                            className="input"
                            inputMode="numeric"
                            placeholder="1"
                            value={pages[r.id]?.from ?? ''}
                            onChange={(e) => setPages((p) => ({ ...p, [r.id]: { from: e.target.value.replace(/\D/g, ''), to: p[r.id]?.to ?? '' } }))}
                          />
                          <span>–</span>
                          <input
                            className="input"
                            inputMode="numeric"
                            placeholder={String(r.pdfPages ?? '')}
                            value={pages[r.id]?.to ?? ''}
                            onChange={(e) => setPages((p) => ({ ...p, [r.id]: { from: p[r.id]?.from ?? '', to: e.target.value.replace(/\D/g, '') } }))}
                          />
                          <span className="muted">{t('share.pagesHint')}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          );
        })}
      </Card>

      <Card title={t('share.send')}>
        <label className="field">
          <span>{t('share.from')}</span>
          <input className="input" maxLength={60} placeholder={t('share.fromPlaceholder')} value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          <span>{t('share.message')}</span>
          <input className="input" maxLength={1000} placeholder={t('share.messagePlaceholder')} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        <p className="small muted">🔒 {t('share.privacy')}</p>
        {bytes > PHONE_SHARE_BYTES && <p className="small warn-text">{t('share.m.limit')}</p>}
        <p className="small muted">{total === 0 ? t('share.pickSomething') : t('share.picked', { n: total, size: bytes > 0 ? ` · ~${mb(bytes)}` : '' })}</p>
        <button className="btn primary wide" disabled={total === 0 || busy} onClick={() => void make()}>
          {busy ? t('share.making') : shareSheetAvailable() ? `📤 ${t('share.m.send')}` : t('share.make')}
        </button>
        {result && (
          <p className={result.ok ? 'ok' : 'warn'} style={{ marginTop: 10 }}>
            {result.text}
          </p>
        )}
      </Card>
    </>
  );
}

// --- opening a friend's file ---------------------------------------------------------------------

interface PhoneCourse {
  id: string;
  code: string | null;
  title: string;
}

function OpenTab({ handed }: { handed: ShareIn | null }) {
  const lang = useLang();
  const [preview, setPreview] = useState<SharePreviewView | null>(null);
  const [courses, setCourses] = useState<PhoneCourse[]>([]);
  const [choices, setChoices] = useState<Record<string, ShareCourseChoice>>({});
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<'opening' | 'adding' | null>(null);
  const [receipt, setReceipt] = useState<ShareReceiptView | null>(null);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [waiting, setWaiting] = useState<WaitingFile | null>(null);
  const took = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  const lookWaiting = useCallback(() => {
    void waitingFile().then(setWaiting);
  }, []);
  useEffect(lookWaiting, [lookWaiting]);

  const open = useCallback(
    async (file: File, kept = false) => {
      if (file.size > PHONE_SHARE_BYTES) {
        setNote({ text: t('share.m.tooBig', { name: file.name }), ok: false });
        return;
      }
      setBusy('opening');
      setNote(null);
      setReceipt(null);
      const got = await openShare(file);
      setBusy(null);
      if (input.current) input.current.value = '';
      if (got.ok && got.value) {
        const p = got.value;
        if (kept) {
          await dropWaiting();
          setWaiting(null);
        }
        setPreview(p);
        setChoices(Object.fromEntries(p.courses.map((c) => [c.key, c.suggestion])));
        // Whatever cannot come in, or is already here, starts unticked.
        setSkip(new Set(p.items.filter((i) => i.problem !== null || i.have).map((i) => i.index)));
        const list = await deskGet<PhoneCourse[]>('/api/mobile/courses', 'courses');
        setCourses(list.ok && list.value ? list.value : []);
        return;
      }
      if (unreachable(got.message)) {
        // Out of reach: kept on the phone, to open at home.
        if (!kept) {
          await keepForHome(file).catch(() => undefined);
          lookWaiting();
        }
        setNote({ text: t('share.m.kept'), ok: false });
        return;
      }
      setNote({ text: serverText(got.message), ok: false });
    },
    [lookWaiting],
  );

  useEffect(() => {
    if (!handed || took.current === handed.n) return;
    took.current = handed.n;
    if ('file' in handed) void open(handed.file);
    else setNote({ text: t('share.m.tooBig', { name: handed.tooBig }), ok: false });
  }, [handed, open]);

  const cancel = () => {
    if (preview) void closeShare(preview.pendingId);
    setPreview(null);
  };

  const accept = async () => {
    if (!preview) return;
    setBusy('adding');
    const got = await acceptShare({ pendingId: preview.pendingId, courses: choices, skip: [...skip], lang: lang === 'tr' ? 'tr' : 'en' });
    setBusy(null);
    if (got.ok && got.value) {
      setReceipt(got.value);
      setPreview(null);
    } else {
      setNote({ text: said(got.message), ok: false });
    }
  };

  if (receipt) {
    const addedTotal = TYPES.reduce((n, k) => n + (receipt.added[k] ?? 0), 0);
    return (
      <Card title={t('share.done')}>
        <p>{addedTotal > 0 ? t('share.added', { list: countLine(receipt.added) }) : t('share.addedNothing')}</p>
        {receipt.already > 0 && <p className="small muted">{t('share.already', { n: receipt.already })}</p>}
        {receipt.coursesMade + receipt.topicsMade > 0 && <p className="small muted">{t('share.madeCourses', { courses: receipt.coursesMade, topics: receipt.topicsMade })}</p>}
        {receipt.skipped.length > 0 && (
          <div className="small warn-text">
            <strong>{t('share.skippedTitle')}</strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {receipt.skipped.slice(0, 20).map((s, i) => (
                <li key={i}>
                  {s.label} — {PROBLEM_KEY[s.why] ? t(PROBLEM_KEY[s.why]!) : serverText(s.why)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <button className="btn wide" style={{ marginTop: 10 }} onClick={() => setReceipt(null)}>
          {t('share.openAnother')}
        </button>
      </Card>
    );
  }

  if (!preview) {
    return (
      <Card title={t('share.openTitle')}>
        {waiting && (
          <div className="share-m-waiting">
            <p className="small" style={{ margin: 0 }}>
              📦 {t('share.m.waiting', { name: waiting.name })} <span className="muted">· {when(waiting.at)}</span>
            </p>
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button
                className="btn small primary"
                disabled={busy !== null}
                onClick={() => void open(new File([waiting.bytes], waiting.name, { type: 'application/octet-stream' }), true)}
              >
                {t('share.m.openNow')}
              </button>
              <button
                className="btn small"
                disabled={busy !== null}
                onClick={() => {
                  void dropWaiting().then(() => setWaiting(null));
                }}
              >
                {t('share.m.remove')}
              </button>
            </div>
          </div>
        )}
        <label className={`btn primary wide${busy ? ' disabled' : ''}`}>
          {busy === 'opening' ? t('share.opening') : `📦 ${t('share.m.choose')}`}
          {/* No accept filter: Android knows no type for .atlas and would grey every file out. */}
          <input ref={input} type="file" hidden disabled={busy !== null} onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void open(file);
          }} />
        </label>
        <p className="small muted">{t('share.dropSub')}</p>
        <p className="small muted">{t('share.openSafe')}</p>
        {note && <p className={note.ok ? 'ok' : 'warn'}>{note.text}</p>}
      </Card>
    );
  }

  const byCourse = (key: string | null) => preview.items.filter((i) => i.course === key);
  const groups: { key: string | null; title: string }[] = [
    ...preview.courses.map((c) => ({ key: c.key as string | null, title: c.code ? `${c.code} — ${c.title}` : c.title })),
    ...(byCourse(null).length > 0 ? [{ key: null, title: t('share.noCourse') }] : []),
  ];
  const chosenCount = preview.items.filter((i) => !skip.has(i.index)).length;

  return (
    <Card title={preview.from ? t('share.fromName', { name: preview.from }) : t('share.fromSomeone')}>
      <p className="small muted" style={{ marginTop: 0 }}>
        {[preview.createdAt ? when(preview.createdAt) : '', mb(preview.bytes)].filter(Boolean).join(' · ')}
      </p>
      {preview.message && <p className="share-m-message">“{preview.message}”</p>}
      {preview.openedBefore && <p className="small warn-text">{t('share.openedBefore', { date: when(preview.openedBefore) })}</p>}

      {groups.map((g) => {
        const course = g.key === null ? null : (preview.courses.find((c) => c.key === g.key) ?? null);
        const choice = g.key === null ? null : choices[g.key];
        const value = choice ? (choice.to === 'existing' ? choice.courseId : choice.to) : '';
        // A course the desk suggested that this list has not loaded yet still shows as chosen.
        const listed = choice?.to === 'existing' && !courses.some((c) => c.id === choice.courseId);
        const suggested = course?.suggestionLabel ?? '';
        return (
          <div key={g.key ?? 'none'} className="share-m-sec">
            <strong>{g.title}</strong>
            {course && <span className="small muted"> · {t('share.topics', { n: course.topics })}</span>}
            {course && (
              <label className="field">
                <span>{t('share.putIn')}</span>
                <select
                  className="input"
                  value={value}
                  onChange={(e) => {
                    const v = e.target.value;
                    const next: ShareCourseChoice = v === 'new' ? { to: 'new' } : v === 'none' ? { to: 'none' } : { to: 'existing', courseId: v };
                    setChoices((c) => ({ ...c, [course.key]: next }));
                  }}
                >
                  {listed && choice?.to === 'existing' && <option value={choice.courseId}>{suggested}</option>}
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>{c.code ? `${c.code} · ${c.title}` : c.title}</option>
                  ))}
                  <option value="new">{t('share.asNew', { name: course.code ?? course.title })}</option>
                  <option value="none">{t('share.noCourseChoice')}</option>
                </select>
              </label>
            )}
            {course && choice?.to === 'none' && <p className="small muted">{t('share.noneNote')}</p>}
            {course && choice?.to === 'new' && <p className="small muted">{t('share.newNote', { n: course.topics })}</p>}
            {byCourse(g.key).map((i) => (
              <label key={i.index} className={`share-m-row share-m-pick${skip.has(i.index) ? '' : ' on'}${i.problem ? ' off' : ''}`}>
                <input
                  type="checkbox"
                  disabled={i.problem !== null}
                  checked={!skip.has(i.index)}
                  onChange={() =>
                    setSkip((s) => {
                      const n = new Set(s);
                      if (n.has(i.index)) n.delete(i.index);
                      else n.add(i.index);
                      return n;
                    })
                  }
                />
                <span className="share-m-body">
                  <span className="share-m-name">
                    {ICON[i.type]}{' '}
                    {i.type === 'meeting' && i.weekday !== null && i.start !== null && i.end !== null
                      ? `${dayName(i.weekday)} ${clock(i.start)}–${clock(i.end)}${i.label ? ` · ${i.label}` : ''}`
                      : i.label}
                  </span>
                  <span className="small muted">
                    {[
                      t(KIND_KEY[i.type]),
                      i.pages ? t('share.pagesRange', { from: i.pages.from, to: i.pages.to, of: i.pages.of }) : '',
                      i.weekNo ? t('share.week', { n: i.weekNo }) : '',
                      i.bytes ? mb(i.bytes) : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {i.have && <span className="pill">{t('share.have')}</span>}
                  {i.problem && <span className="pill warn">{PROBLEM_KEY[i.problem] ? t(PROBLEM_KEY[i.problem]!) : i.problem}</span>}
                </span>
              </label>
            ))}
          </div>
        );
      })}

      {note && <p className={note.ok ? 'ok' : 'warn'}>{note.text}</p>}
      <p className="small muted">{t('share.willAdd', { n: chosenCount })}</p>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn" onClick={cancel} disabled={busy !== null}>
          {t('share.cancel')}
        </button>
        <span className="spacer" />
        <button className="btn primary" disabled={chosenCount === 0 || busy !== null} onClick={() => void accept()}>
          {busy === 'adding' ? t('share.adding') : t('share.add')}
        </button>
      </div>
    </Card>
  );
}

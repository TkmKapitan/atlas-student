import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  api,
  ApiError,
  type Course,
  type ShareCatalogView,
  type ShareCourseChoice,
  type ShareItemType,
  type ShareLogView,
  type SharePreviewView,
  type ShareReceiptView,
} from '../api.ts';
import { t, tp, dateLocale, useLang, serverText, type Key } from '../i18n.ts';
import { Card, Empty, Pill, goTo } from '../ui.tsx';
import { takeHanded, onHanded, takeSharePick, isShareFile, type ShareHanded } from '../share-handoff.ts';

/**
 * Sharing with a friend. Send: pick from a course — files (or some pages of a PDF), class photos,
 * notes, cards, lessons, the timetable — and get one `.atlas` file to send any way at all. Open: a
 * friend's file is shown first, each course put where the student says, then taken in.
 */

const TYPE_ORDER: readonly ShareItemType[] = ['document', 'photo', 'note', 'card', 'lesson', 'meeting'];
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
const ICON: Record<ShareItemType, string> = { document: '📄', photo: '📷', note: '📝', card: '🃏', lesson: '🧭', meeting: '🗓️' };
const PROBLEM_KEY: Record<string, Key> = {
  missing: 'share.problem.missing',
  damaged: 'share.problem.damaged',
  kind: 'share.problem.kind',
  no_course: 'share.problem.no_course',
};

const FROM_KEY = 'atlas.share.from';

const mb = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const clock = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dayName = (weekday: number): string =>
  new Date(Date.UTC(2023, 0, 1 + weekday)).toLocaleDateString(dateLocale(), { weekday: 'short', timeZone: 'UTC' });
const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
};

function countLine(counts: Partial<Record<ShareItemType, number>> | undefined): string {
  if (!counts) return '';
  return TYPE_ORDER.filter((k) => (counts[k] ?? 0) > 0)
    .map((k) => tp(`share.n.${k}`, counts[k] ?? 0))
    .join(' · ');
}

export function Share({ notify, refresh }: { notify: (text: string, danger?: boolean) => void; refresh: () => void }) {
  useLang();
  const [tab, setTab] = useState<'send' | 'open'>('send');
  const [history, setHistory] = useState<ShareLogView[]>([]);
  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? serverText(e.message) : String(e), true), [notify]);

  const loadHistory = useCallback(() => {
    void api.shareHistory().then(setHistory).catch(() => setHistory([]));
  }, []);
  useEffect(loadHistory, [loadHistory]);

  // A file dropped in the intake box or double-clicked in Windows, handed over: straight to
  // opening it — now, or when it comes while this screen is already open.
  const [handed, setHanded] = useState<{ h: ShareHanded; n: number } | null>(() => {
    const h = takeHanded();
    return h ? { h, n: 1 } : null;
  });
  useEffect(
    () =>
      onHanded(() => {
        const h = takeHanded();
        if (h) setHanded((prev) => ({ h, n: (prev?.n ?? 0) + 1 }));
      }),
    [],
  );
  useEffect(() => {
    if (handed) setTab('open');
  }, [handed]);

  return (
    <div className="page">
      <div className="row wrap" style={{ alignItems: 'center', gap: 12 }}>
        <h2 style={{ margin: 0 }}>{t('share.title')}</h2>
        <div className="spacer" />
        <div className="event-kinds" role="tablist">
          <button role="tab" aria-selected={tab === 'send'} className={`btn sm${tab === 'send' ? ' primary' : ' ghost'}`} onClick={() => setTab('send')}>
            {t('share.tab.send')}
          </button>
          <button role="tab" aria-selected={tab === 'open'} className={`btn sm${tab === 'open' ? ' primary' : ' ghost'}`} onClick={() => setTab('open')}>
            {t('share.tab.open')}
          </button>
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 6 }}>{t('share.intro')}</p>

      {tab === 'send' ? <SendPane fail={fail} notify={notify} onMade={loadHistory} /> : <OpenPane fail={fail} notify={notify} handed={handed} onTaken={() => { loadHistory(); refresh(); }} />}

      <Card title={t('share.history')}>
        {history.length === 0 ? (
          <Empty>{t('share.history.none')}</Empty>
        ) : (
          <div className="list">
            {history.map((h) => (
              <div key={h.id} className="row wrap" style={{ gap: 8, alignItems: 'baseline' }}>
                <Pill tone={h.direction === 'in' ? 'ok' : undefined}>{h.direction === 'in' ? t('share.history.in') : t('share.history.out')}</Pill>
                <span>
                  {h.direction === 'in'
                    ? h.sender
                      ? t('share.history.from', { name: h.sender })
                      : t('share.history.fromSomeone')
                    : (h.summary?.courses ?? []).join(', ') || t('share.history.package')}
                </span>
                <span className="small muted">{when(h.at)}</span>
                <span className="small muted">{countLine(h.direction === 'in' ? h.summary?.added : h.summary?.counts)}</span>
                {h.message && <span className="small dim" style={{ flexBasis: '100%' }}>“{h.message}”</span>}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// --- sending -----------------------------------------------------------------------------------

type Picked = Record<ShareItemType, Set<string>>;
const emptyPick = (): Picked => ({ document: new Set(), photo: new Set(), note: new Set(), card: new Set(), lesson: new Set(), meeting: new Set() });

function SendPane({ fail, notify, onMade }: { fail: (e: unknown) => void; notify: (text: string, danger?: boolean) => void; onMade: () => void }) {
  const [handedPick] = useState(() => takeSharePick());
  const [courseId, setCourseId] = useState<string>(handedPick?.courseId ?? '');
  const [catalog, setCatalog] = useState<ShareCatalogView | null>(null);
  const [picked, setPicked] = useState<Picked>(() => {
    const p = emptyPick();
    for (const id of handedPick?.documents ?? []) p.document.add(id);
    for (const id of handedPick?.notes ?? []) p.note.add(id);
    for (const id of handedPick?.cards ?? []) p.card.add(id);
    for (const id of handedPick?.photos ?? []) p.photo.add(id);
    return p;
  });
  const [pages, setPages] = useState<Record<string, { from: string; to: string }>>({});
  const [from, setFrom] = useState(() => {
    try {
      return localStorage.getItem(FROM_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [message, setMessage] = useState('');
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<string | null>(null);

  useEffect(() => {
    setCatalog(null);
    void api.shareCatalog(courseId || undefined).then(setCatalog).catch(fail);
  }, [courseId, fail]);

  const courseLabel = useMemo(() => new Map((catalog?.courses ?? []).map((c) => [c.id, c.label])), [catalog]);
  const label = (id: string | null) => (id ? (courseLabel.get(id) ?? '') : t('share.noCourse'));

  const toggle = (type: ShareItemType, id: string, on?: boolean) =>
    setPicked((p) => {
      const next = { ...p, [type]: new Set(p[type]) };
      if (on ?? !next[type].has(id)) next[type].add(id);
      else next[type].delete(id);
      return next;
    });
  const setAll = (type: ShareItemType, ids: string[], on: boolean) =>
    setPicked((p) => {
      const next = { ...p, [type]: new Set(p[type]) };
      for (const id of ids) (on ? next[type].add(id) : next[type].delete(id));
      return next;
    });

  const total = TYPE_ORDER.reduce((n, k) => n + picked[k].size, 0);
  const bytes =
    (catalog?.documents ?? []).filter((d) => picked.document.has(d.id)).reduce((n, d) => n + d.bytes, 0) +
    (catalog?.photos ?? []).filter((p) => picked.photo.has(p.id)).reduce((n, p) => n + p.bytes, 0);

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
    for (const d of catalog?.documents ?? []) {
      if (!picked.document.has(d.id)) continue;
      const range = /\.pdf$/i.test(d.filename) ? pageRange(d.id, d.pages) : null;
      if (range === 'bad') {
        notify(t('share.pagesBad', { name: d.filename }), true);
        return;
      }
      documents.push({ id: d.id, pages: range });
    }
    setMaking(true);
    setMade(null);
    try {
      try {
        localStorage.setItem(FROM_KEY, from.trim());
      } catch {
        // Remembering the name is a convenience; without storage it is simply asked again.
      }
      const file = await api.exportShare({
        from: from.trim(),
        message: message.trim(),
        documents,
        photos: [...picked.photo],
        notes: [...picked.note],
        cards: [...picked.card],
        lessons: [...picked.lesson],
        meetings: [...picked.meeting],
      });
      const url = URL.createObjectURL(file.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setMade(file.filename);
      onMade();
    } catch (e) {
      fail(e);
    } finally {
      setMaking(false);
    }
  };

  if (!catalog) return <Card><p className="muted">{t('share.loading')}</p></Card>;
  const empty =
    catalog.documents.length + catalog.photos.length + catalog.notes.length + catalog.cards.length + catalog.lessons.length + catalog.meetings.length === 0;

  return (
    <>
      <Card title={t('share.pick')}>
        <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
          <span className="small muted">{t('share.course')}</span>
          <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">{t('share.allCourses')}</option>
            {catalog.courses.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
        {empty && <Empty>{t('share.nothing')}</Empty>}

        <Section type="document" ids={catalog.documents.map((d) => d.id)} picked={picked} setAll={setAll}>
          {catalog.documents.map((d) => (
            <PickRow key={d.id} on={picked.document.has(d.id)} onToggle={() => toggle('document', d.id)}>
              <span className="share-name">{d.filename}</span>
              <span className="small muted">{[!courseId ? label(d.courseId) : '', d.pages ? t('share.pagesOf', { n: d.pages }) : '', mb(d.bytes)].filter(Boolean).join(' · ')}</span>
              {/\.pdf$/i.test(d.filename) && picked.document.has(d.id) && (
                <span className="row small" style={{ gap: 4, alignItems: 'center' }} onClick={(e) => e.stopPropagation()}>
                  {t('share.pages')}
                  <input className="input share-page" inputMode="numeric" placeholder="1" value={pages[d.id]?.from ?? ''} onChange={(e) => setPages((p) => ({ ...p, [d.id]: { from: e.target.value.replace(/\D/g, ''), to: p[d.id]?.to ?? '' } }))} />
                  –
                  <input className="input share-page" inputMode="numeric" placeholder={String(d.pages ?? '')} value={pages[d.id]?.to ?? ''} onChange={(e) => setPages((p) => ({ ...p, [d.id]: { from: p[d.id]?.from ?? '', to: e.target.value.replace(/\D/g, '') } }))} />
                  <span className="muted">{t('share.pagesHint')}</span>
                </span>
              )}
            </PickRow>
          ))}
        </Section>

        <Section type="photo" ids={catalog.photos.map((p) => p.id)} picked={picked} setAll={setAll}>
          {catalog.photos.map((p) => (
            <PickRow key={p.id} on={picked.photo.has(p.id)} onToggle={() => toggle('photo', p.id)}>
              <span className="share-name">{p.filename}</span>
              <span className="small muted">{[!courseId ? label(p.courseId) : '', p.weekNo ? t('share.week', { n: p.weekNo }) : '', mb(p.bytes)].filter(Boolean).join(' · ')}</span>
            </PickRow>
          ))}
        </Section>

        <Section type="note" ids={catalog.notes.map((n) => n.id)} picked={picked} setAll={setAll}>
          {catalog.notes.map((n) => (
            <PickRow key={n.id} on={picked.note.has(n.id)} onToggle={() => toggle('note', n.id)}>
              <span className="share-name">{n.title}</span>
              <span className="small muted">{[!courseId ? label(n.courseId) : '', n.topic ?? ''].filter(Boolean).join(' · ')}</span>
            </PickRow>
          ))}
        </Section>

        <Section type="card" ids={catalog.cards.map((c) => c.id)} picked={picked} setAll={setAll}>
          {catalog.cards.map((c) => (
            <PickRow key={c.id} on={picked.card.has(c.id)} onToggle={() => toggle('card', c.id)}>
              <span className="share-name">{c.front.replace(/!\[[^\]\n]*\]\([^)]*\)/g, '🖼')}</span>
              <span className="small muted">{[!courseId ? label(c.courseId) : '', c.topic ?? ''].filter(Boolean).join(' · ')}</span>
            </PickRow>
          ))}
        </Section>

        <Section type="lesson" ids={catalog.lessons.map((l) => l.nodeId)} picked={picked} setAll={setAll}>
          {catalog.lessons.map((l) => (
            <PickRow key={l.nodeId} on={picked.lesson.has(l.nodeId)} onToggle={() => toggle('lesson', l.nodeId)}>
              <span className="share-name">{l.title}</span>
              <span className="small muted">{[!courseId ? label(l.courseId) : '', l.topic ?? '', t('share.steps', { n: l.steps })].filter(Boolean).join(' · ')}</span>
            </PickRow>
          ))}
        </Section>

        <Section type="meeting" ids={catalog.meetings.map((m) => m.id)} picked={picked} setAll={setAll}>
          {catalog.meetings.map((m) => (
            <PickRow key={m.id} on={picked.meeting.has(m.id)} onToggle={() => toggle('meeting', m.id)}>
              <span className="share-name">
                {label(m.courseId)} · {dayName(m.weekday)} {clock(m.start)}–{clock(m.end)}
              </span>
              <span className="small muted">{m.online ? t('share.online') : (m.room ?? '')}</span>
            </PickRow>
          ))}
        </Section>
      </Card>

      <Card title={t('share.send')}>
        <div className="grid cols-2" style={{ gap: 10 }}>
          <label className="small">
            <span className="muted">{t('share.from')}</span>
            <input className="input" style={{ width: '100%' }} maxLength={60} placeholder={t('share.fromPlaceholder')} value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="small">
            <span className="muted">{t('share.message')}</span>
            <input className="input" style={{ width: '100%' }} maxLength={1000} placeholder={t('share.messagePlaceholder')} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
        </div>
        <div className="banner" style={{ marginTop: 10 }}>
          🔒 {t('share.privacy')}
        </div>
        <div className="row wrap" style={{ marginTop: 12, gap: 10, alignItems: 'center' }}>
          <span className="small muted">{total === 0 ? t('share.pickSomething') : t('share.picked', { n: total, size: bytes > 0 ? ` · ~${mb(bytes)}` : '' })}</span>
          <div className="spacer" />
          <button className="btn primary" disabled={total === 0 || making} onClick={() => void make()}>
            {making ? t('share.making') : t('share.make')}
          </button>
        </div>
        {made && (
          <div className="banner ok" style={{ marginTop: 10 }}>
            ✅ {t('share.made', { name: made })}
          </div>
        )}
      </Card>
    </>
  );
}

function Section({ type, ids, picked, setAll, children }: { type: ShareItemType; ids: string[]; picked: Picked; setAll: (type: ShareItemType, ids: string[], on: boolean) => void; children: ReactNode }) {
  // Opened already when something in it was picked on another screen ("share this note").
  const [open, setOpen] = useState(() => ids.some((id) => picked[type].has(id)));
  if (ids.length === 0) return null;
  const chosen = ids.filter((id) => picked[type].has(id)).length;
  const all = chosen === ids.length;
  return (
    <div className="share-section">
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <button className="btn sm ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? '▾' : '▸'} {ICON[type]} {t(TYPE_KEY[type])} <span className="muted">({chosen}/{ids.length})</span>
        </button>
        <div className="spacer" />
        <button className="btn sm ghost" onClick={() => setAll(type, ids, !all)}>
          {all ? t('share.none') : t('share.all')}
        </button>
      </div>
      {open && <div className="share-rows">{children}</div>}
    </div>
  );
}

function PickRow({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <label className={`share-row${on ? ' on' : ''}`}>
      <input type="checkbox" checked={on} onChange={onToggle} />
      <span className="share-row-body">{children}</span>
    </label>
  );
}

// --- opening a friend's file ---------------------------------------------------------------------

function OpenPane({
  fail,
  notify,
  handed,
  onTaken,
}: {
  fail: (e: unknown) => void;
  notify: (text: string, danger?: boolean) => void;
  handed: { h: ShareHanded; n: number } | null;
  onTaken: () => void;
}) {
  const lang = useLang();
  const [preview, setPreview] = useState<SharePreviewView | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [choices, setChoices] = useState<Record<string, ShareCourseChoice>>({});
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<'opening' | 'adding' | null>(null);
  const [receipt, setReceipt] = useState<ShareReceiptView | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const tookHanded = useRef(0);
  // The one on screen, so a second file arriving lets the first one go at the core.
  const shown = useRef<string | null>(null);

  const show = useCallback((p: SharePreviewView) => {
    if (shown.current && shown.current !== p.pendingId) void api.closeShare(shown.current).catch(() => undefined);
    shown.current = p.pendingId;
    setPreview(p);
    setChoices(Object.fromEntries(p.courses.map((c) => [c.key, c.suggestion])));
    // Whatever cannot come in, or is already here, starts unticked.
    setSkip(new Set(p.items.filter((i) => i.problem !== null || i.have).map((i) => i.index)));
  }, []);

  useEffect(() => {
    void api.courses().then(setCourses).catch(() => setCourses([]));
  }, []);

  const open = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      if (!isShareFile(file)) {
        notify(t('share.notAtlas'), true);
        return;
      }
      setBusy('opening');
      setReceipt(null);
      try {
        show(await api.openShare(file));
      } catch (e) {
        fail(e);
      } finally {
        setBusy(null);
        if (input.current) input.current.value = '';
      }
    },
    [fail, notify, show],
  );

  /** One the core opened already: the window was handed a double-clicked file. */
  const openPending = useCallback(
    async (pendingId: string) => {
      setBusy('opening');
      setReceipt(null);
      try {
        show(await api.sharePending(pendingId));
      } catch (e) {
        fail(e);
      } finally {
        setBusy(null);
      }
    },
    [fail, show],
  );

  useEffect(() => {
    if (!handed || tookHanded.current === handed.n) return;
    tookHanded.current = handed.n;
    if ('file' in handed.h) void open(handed.h.file);
    else void openPending(handed.h.pendingId);
  }, [handed, open, openPending]);

  const cancel = () => {
    if (preview) void api.closeShare(preview.pendingId).catch(() => undefined);
    shown.current = null;
    setPreview(null);
  };

  const accept = async () => {
    if (!preview) return;
    setBusy('adding');
    try {
      const r = await api.acceptShare({ pendingId: preview.pendingId, courses: choices, skip: [...skip], lang: lang === 'tr' ? 'tr' : 'en' });
      setReceipt(r);
      shown.current = null;
      setPreview(null);
      onTaken();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  if (receipt) {
    const addedTotal = TYPE_ORDER.reduce((n, k) => n + (receipt.added[k] ?? 0), 0);
    return (
      <Card title={t('share.done')}>
        <p style={{ marginTop: 0 }}>{addedTotal > 0 ? t('share.added', { list: countLine(receipt.added) }) : t('share.addedNothing')}</p>
        {receipt.already > 0 && <p className="small muted">{t('share.already', { n: receipt.already })}</p>}
        {receipt.coursesMade + receipt.topicsMade > 0 && <p className="small muted">{t('share.madeCourses', { courses: receipt.coursesMade, topics: receipt.topicsMade })}</p>}
        {receipt.skipped.length > 0 && (
          <div className="banner warn">
            <strong>{t('share.skippedTitle')}</strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {receipt.skipped.slice(0, 20).map((s, i) => (
                <li key={i} className="small">
                  {s.label} — {PROBLEM_KEY[s.why] ? t(PROBLEM_KEY[s.why]!) : serverText(s.why)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
          {receipt.added.document + receipt.added.photo > 0 && <button className="btn sm" onClick={() => goTo('library')}>{t('nav.library')}</button>}
          {receipt.added.note > 0 && <button className="btn sm" onClick={() => goTo('notes')}>{t('nav.notes')}</button>}
          {receipt.added.card > 0 && <button className="btn sm" onClick={() => goTo('cards')}>{t('nav.cards')}</button>}
          {receipt.added.lesson > 0 && <button className="btn sm" onClick={() => goTo('paths')}>{t('share.toPaths')}</button>}
          {receipt.added.meeting > 0 && <button className="btn sm" onClick={() => goTo('day')}>{t('nav.day')}</button>}
          <div className="spacer" />
          <button className="btn sm ghost" onClick={() => setReceipt(null)}>{t('share.openAnother')}</button>
        </div>
      </Card>
    );
  }

  if (!preview) {
    return (
      <Card title={t('share.openTitle')}>
        <div
          className={`dropzone${dragging ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void open(e.dataTransfer.files[0]);
          }}
          onClick={() => input.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') input.current?.click();
          }}
        >
          <input ref={input} type="file" hidden accept=".atlas" onChange={(e) => void open(e.target.files?.[0])} />
          <span style={{ fontSize: 26 }} aria-hidden>📦</span>
          <strong>{busy === 'opening' ? t('share.opening') : t('share.drop')}</strong>
          <span className="small muted">{t('share.dropSub')}</span>
        </div>
        <p className="small muted">{t('share.openSafe')}</p>
      </Card>
    );
  }

  const byCourse = (key: string | null) => preview.items.filter((i) => i.course === key);
  const groups: { key: string | null; title: string }[] = [
    ...preview.courses.map((c) => ({ key: c.key as string | null, title: c.code ? `${c.code} — ${c.title}` : c.title })),
    ...(byCourse(null).length > 0 ? [{ key: null, title: t('share.noCourse') }] : []),
  ];
  const chosen = preview.items.filter((i) => !skip.has(i.index)).length;

  return (
    <Card title={preview.from ? t('share.fromName', { name: preview.from }) : t('share.fromSomeone')}>
      <div className="row wrap small muted" style={{ gap: 8 }}>
        {preview.createdAt && <span>{when(preview.createdAt)}</span>}
        <span>{mb(preview.bytes)}</span>
      </div>
      {preview.message && <blockquote className="share-message">“{preview.message}”</blockquote>}
      {preview.openedBefore && <div className="banner warn" style={{ marginTop: 8 }}>{t('share.openedBefore', { date: when(preview.openedBefore) })}</div>}

      {groups.map((g) => {
        const course = g.key === null ? null : preview.courses.find((c) => c.key === g.key)!;
        const choice = g.key === null ? null : choices[g.key];
        const value = choice ? (choice.to === 'existing' ? choice.courseId : choice.to) : '';
        return (
          <div key={g.key ?? 'none'} className="share-section">
            <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
              <strong>{g.title}</strong>
              {course && <span className="small muted">{t('share.topics', { n: course.topics })}</span>}
              <div className="spacer" />
              {course && (
                <label className="row small" style={{ gap: 6, alignItems: 'center' }}>
                  <span className="muted">{t('share.putIn')}</span>
                  <select
                    className="input"
                    value={value}
                    onChange={(e) => {
                      const v = e.target.value;
                      const next: ShareCourseChoice = v === 'new' ? { to: 'new' } : v === 'none' ? { to: 'none' } : { to: 'existing', courseId: v };
                      setChoices((c) => ({ ...c, [course.key]: next }));
                    }}
                  >
                    {courses.filter((c) => !c.archived).map((c) => (
                      <option key={c.id} value={c.id}>{c.code ?? c.title}</option>
                    ))}
                    <option value="new">{t('share.asNew', { name: course.code ?? course.title })}</option>
                    <option value="none">{t('share.noCourseChoice')}</option>
                  </select>
                </label>
              )}
            </div>
            {course && choice?.to === 'none' && <p className="small muted" style={{ margin: '4px 0 0' }}>{t('share.noneNote')}</p>}
            {course && choice?.to === 'new' && <p className="small muted" style={{ margin: '4px 0 0' }}>{t('share.newNote', { n: course.topics })}</p>}
            <div className="share-rows">
              {byCourse(g.key).map((i) => (
                <label key={i.index} className={`share-row${skip.has(i.index) ? '' : ' on'}${i.problem ? ' off' : ''}`}>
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
                  <span className="share-row-body">
                    <span className="share-name">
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
                    {i.have && <Pill>{t('share.have')}</Pill>}
                    {i.problem && <Pill tone="danger">{PROBLEM_KEY[i.problem] ? t(PROBLEM_KEY[i.problem]!) : i.problem}</Pill>}
                  </span>
                </label>
              ))}
            </div>
          </div>
        );
      })}

      <div className="row wrap" style={{ marginTop: 12, gap: 8, alignItems: 'center' }}>
        <span className="small muted">{t('share.willAdd', { n: chosen })}</span>
        <div className="spacer" />
        <button className="btn sm ghost" onClick={cancel}>{t('share.cancel')}</button>
        <button className="btn primary" disabled={chosen === 0 || busy !== null} onClick={() => void accept()}>
          {busy === 'adding' ? t('share.adding') : t('share.add')}
        </button>
      </div>
    </Card>
  );
}

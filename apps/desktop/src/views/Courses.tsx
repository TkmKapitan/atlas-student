import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type CatalogueHitView, type Course, type IntakeResultView, type NotesModeView, type NotesTopicProposal, type Topic } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { Captures } from './Captures.tsx';
import { t as say, tp, serverText } from '../i18n.ts';

/**
 * Adding a course, the way the rest of ATLAS takes things in: say what it is and let it be read.
 *
 * Three ways in, in the order they are worth trying. **A code or a name** — `MATH 101`, `calculus` —
 * searched across every course the university publishes, and adopted with its weeks, outcomes,
 * reading and exam weights. **A link** — a programme or a single course in the catalogue. **A
 * document** — its syllabus as a PDF, a Word file or a photo: the course code on its first page
 * ties it to the catalogue without a model; failing that, the model reads the code and title off it.
 *
 * Typing a title and a code into two fields is still there, folded away, for the course no
 * catalogue knows. It brought a title and a code and left the fourteen weeks to be typed later,
 * which in practice meant never — that is why it is the last resort rather than the first box.
 */
function AddCourse({
  notify,
  onAdded,
  children,
}: {
  notify: (t: string, danger?: boolean) => void;
  onAdded: () => Promise<void>;
  children: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<CatalogueHitView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<IntakeResultView | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const fail = (e: unknown, fallback: string) => notify(e instanceof ApiError ? e.message : fallback, true);

  const find = async () => {
    const text = query.trim();
    if (text.length < 2) return;
    setOutcome(null);

    // A link is read as a link: a programme gives its courses, a course gives itself.
    if (/^https?:\/\//i.test(text)) {
      setBusy('Reading that link…');
      try {
        const result = await api.intakeUrl(text);
        if (result.state === 'catalogue' && result.programme !== null) {
          setHits(
            result.programme.courses.map((c) => ({
              ogrBirimKod: c.ogrBirimKod,
              dersKod: c.dersKod,
              code: c.code,
              name: c.name,
              nameEn: null,
              programme: result.programme?.programmeName ?? null,
              path: null,
              alreadyAdded: c.alreadyAdded,
            })),
          );
        } else {
          setHits(null);
          setOutcome(result);
        }
      } catch (e) {
        fail(e, say('courses.couldNotReadLink'));
      } finally {
        setBusy(null);
      }
      return;
    }

    setBusy(say('courses.searchingEveryCourse'));
    try {
      setHits(await api.searchCatalogue(text));
    } catch (e) {
      fail(e, say('courses.couldNotReachCatalogue'));
    } finally {
      setBusy(null);
    }
  };

  const add = async (hit: CatalogueHitView) => {
    setBusy(say('courses.addingFromCatalogue', { code: hit.code }));
    try {
      const report = await api.addFromCatalogue(hit.ogrBirimKod, hit.dersKod);
      const added = report.adopted[0];
      notify(
        added
          ? `${hit.code} added — ${added.topics} weekly topics, ${added.outcomes} outcomes, ${added.assessments} exam weights.`
          : serverText(report.line),
      );
      setHits((current) =>
        current === null ? null : current.map((h) => (h.code === hit.code ? { ...h, alreadyAdded: true } : h)),
      );
      await onAdded();
    } catch (e) {
      fail(e, say('courses.couldNotAddCourse'));
    } finally {
      setBusy(null);
    }
  };

  const sendFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (fileRef.current) fileRef.current.value = '';
    setHits(null);
    setBusy(`Reading ${file.name}…`);
    try {
      const result = await api.intakeFile(file);
      setOutcome(result);
      if (result.state === 'filed') {
        notify(say('courses.thatIsFiledThere', { course: result.courseTitle ?? say('courses.aCourseYouAlreadyHave') }));
        await onAdded();
      }
    } catch (e) {
      fail(e, say('courses.thatCouldNotBeRead'));
    } finally {
      setBusy(null);
    }
  };

  const followUp = async (label: string, work: () => Promise<IntakeResultView>) => {
    setBusy(label);
    try {
      const result = await work();
      setOutcome(result);
      notify(result.state === 'filed' ? `Added ${result.courseTitle ?? 'the course'} and filed the document under it.` : result.reason);
      await onAdded();
    } catch (e) {
      fail(e, say('courses.thatDidNotWork'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title={say('courses.add_a_course')}>
      <div className="row wrap">
        <input
          className="input"
          style={{ flex: 1, minWidth: 220 }}
          value={query}
          placeholder={say('courses.math_101_calculus_or_a')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void find();
          }}
        />
        <button className="btn primary" disabled={busy !== null || query.trim().length < 2} onClick={() => void find()}>
          {say('courses.find')}
        </button>
        <button
          className="btn"
          disabled={busy !== null}
          title={say('courses.read_the_university_s_catalogue')}
          onClick={() => {
            setBusy('refresh');
            void api
              .refreshCatalogue()
              .then((r) => notify(say('courses.catalogueReadAgain', { programmes: tp('courses.catalogueProgrammes', r.programmes), courses: tp('courses.catalogueCourses', r.courses) })))
              .catch((e: unknown) => fail(e, say('courses.catalogueCouldNotBeReached')))
              .finally(() => setBusy(null));
          }}
        >
          {busy === 'refresh' ? say('courses.refreshing') : say('courses.refresh_from_bologna')}
        </button>
      </div>

      <div
        className={`dropzone${dragging ? ' over' : ''}`}
        style={{ marginTop: 10, padding: '14px 12px' }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void sendFile(e.dataTransfer.files);
        }}
        onClick={() => fileRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click();
        }}
      >
        <input
          ref={fileRef}
          type="file"
          hidden
          accept=".pdf,.docx,.pptx,.html,.htm,.txt,.md,.png,.jpg,.jpeg"
          onChange={(e) => void sendFile(e.target.files)}
        />
        <strong>{say('courses.or_drop_its_syllabus')}</strong>
        <span className="small muted">{say('courses.pdf_word_photo_atlas_reads')}</span>
      </div>

      {busy && <div className="banner" style={{ marginTop: 10 }}>{busy}</div>}

      {hits !== null && (
        hits.length === 0 ? (
          <Empty>{say('courses.nothing_in_the_catalogue_matches')}</Empty>
        ) : (
          <div className="list" style={{ marginTop: 10 }}>
            {hits.map((hit) => (
              <div key={`${hit.ogrBirimKod}-${hit.dersKod}`} className="list-row notice">
                <div className="row wrap">
                  <span className="mono">{hit.code}</span>
                  <strong>{hit.name}</strong>
                  <div className="spacer" />
                  {hit.alreadyAdded ? (
                    <Pill tone="ok">{say('courses.added')}</Pill>
                  ) : (
                    <button className="btn sm primary" disabled={busy !== null} onClick={() => void add(hit)}>
                      {say('courses.add')}
                    </button>
                  )}
                </div>
                {(hit.path ?? hit.programme) && <div className="small muted">{hit.path ?? hit.programme}</div>}
              </div>
            ))}
          </div>
        )
      )}

      {outcome !== null && outcome.state !== 'filed' && (
        <div style={{ marginTop: 10 }}>
          <p className="small muted" style={{ marginTop: 0 }}>{outcome.reason}</p>

          {outcome.documentId !== null && outcome.catalogueMatches.map((match) => (
            <div key={`${match.ogrBirimKod}-${match.dersKod}`} className="list-row">
              <span className="mono">{match.code}</span>
              <span>{match.name}</span>
              <div className="spacer" />
              <button
                className="btn sm primary"
                disabled={busy !== null}
                onClick={() => {
                  const documentId = outcome.documentId;
                  if (documentId === null) return;
                  void followUp(`Adding ${match.code}…`, () =>
                    api.adoptAndFile(documentId, match.ogrBirimKod, match.dersKod),
                  );
                }}
              >
                {say('courses.add_it_and_file_this')}
              </button>
            </div>
          ))}

          {outcome.documentId !== null &&
            outcome.catalogueMatches.length === 0 &&
            (outcome.state === 'stored' || outcome.state === 'needs_course') && (
              <button
                className="btn sm"
                disabled={busy !== null}
                onClick={() => {
                  const documentId = outcome.documentId;
                  if (documentId === null) return;
                  void followUp(say('courses.readingCourseOutOfIt'), () => api.courseFromDocument(documentId));
                }}
              >
                {say('courses.make_a_course_out_of')}
              </button>
            )}

          {outcome.state === 'needs_ocr' && (
            <p className="small">
              It is a scan or a photo — open <strong>{say('courses.add_anything')}</strong> to read it first, and it
              will offer the course once there is text to go on.
            </p>
          )}
        </div>
      )}

      {children}
    </Card>
  );
}

export function Courses({
  notify, refresh, onStudy,
}: {
  notify: (t: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [busy, setBusy] = useState(false);

  const [title, setTitle] = useState('');
  const [code, setCode] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [newWeek, setNewWeek] = useState<number | ''>('');
  const [prereqOf, setPrereqOf] = useState('');
  const [prereqIs, setPrereqIs] = useState('');

  const fail = (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true);

  const [modes, setModes] = useState<Record<string, NotesModeView>>({});
  const loadCourses = useCallback(async () => {
    try {
      const [list, pace] = await Promise.all([api.courses(), api.pace()]);
      setCourses(list);
      setModes(Object.fromEntries(pace.map((p) => [p.courseId, p.notesMode])));
      setSelected((current) => current ?? list[0]?.id ?? null);
    } catch (e) { fail(e); }
  }, []);

  const loadTopics = useCallback(async (courseId: string) => {
    try {
      setTopics(await api.topics(courseId));
    } catch (e) { fail(e); }
  }, []);

  useEffect(() => { void loadCourses(); }, [loadCourses]);
  useEffect(() => { if (selected) void loadTopics(selected); }, [selected, loadTopics]);

  const addCourse = async () => {
    if (!title.trim()) return notify(say('courses.a_course_needs_a_title'), true);
    setBusy(true);
    try {
      await api.createCourse({
        title: title.trim(),
        priorityWeight: 1,
        ...(code.trim() ? { code: code.trim().toUpperCase() } : {}),
      });
      setTitle(''); setCode('');
      await loadCourses();
      await refresh();
      notify(say('courses.course_added'));
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const addTopic = async () => {
    if (!selected || !newTopic.trim()) return;
    setBusy(true);
    try {
      await api.addTopic(selected, {
        title: newTopic.trim(),
        weekNo: newWeek === '' ? null : Number(newWeek),
      });
      setNewTopic('');
      setNewWeek(newWeek === '' ? '' : Number(newWeek) + 1);
      await loadTopics(selected);
      await refresh();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const linkPrerequisite = async () => {
    if (!prereqOf || !prereqIs) return;
    setBusy(true);
    try {
      await api.addPrerequisite(prereqOf, prereqIs);
      setPrereqOf(''); setPrereqIs('');
      notify(say('courses.prerequisite_recorded_atlas_can_now'));
      await refresh();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const removeCourse = async (id: string, courseTitle: string) => {
    setBusy(true);
    try {
      await api.deleteCourse(id);
      setSelected(null);
      await loadCourses();
      await refresh();
      // Worth stating plainly: nothing about their history is actually destroyed.
      notify(`${courseTitle} removed. Your attempts and mastery history are kept.`);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const current = courses.find((c) => c.id === selected) ?? null;

  const setNotesMode = async (course: Course, mode: 'auto' | 'notes' | 'catalogue') => {
    try {
      const next = await api.setNotesMode(course.id, mode);
      setModes((m) => ({ ...m, [course.id]: next }));
      notify(next.why);
    } catch (e) { fail(e); }
  };

  const setAttendance = async (course: Course, required: boolean) => {
    try {
      await api.updateCourse(course.id, { attendanceRequired: required });
      await loadCourses();
      await refresh();
      notify(
        required
          ? `${course.title} takes attendance again.`
          : `${course.title}: still on your calendar, but a class that takes attendance gets the slot when they clash.`,
      );
    } catch (e) { fail(e); }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{say('courses.courses')}</h1>
          <div className="page-sub">{say('courses.topics_are_what_atlas_measures')}</div>
        </div>
      </div>

      <div className="grid cols-2">
        <div className="grid">
          <Card title={say('courses.your_courses')}>
            {courses.length === 0 ? <Empty>{say('courses.no_courses_yet')}</Empty> : (
              <div className="list">
                {courses.map((c) => (
                  <div key={c.id} className="list-row" style={{
                    borderColor: c.id === selected ? 'var(--accent-dim)' : undefined,
                  }}>
                    <button className="btn ghost sm" style={{ border: 0, padding: 0 }}
                            onClick={() => setSelected(c.id)}>
                      <strong>{c.code ? `${c.code} · ` : ''}{c.title}</strong>
                    </button>
                    <div className="spacer" />
                    <label className="small muted" title={say('courses.exempt_from_attendance_shown_on')}>
                      <input
                        type="checkbox"
                        checked={!c.attendanceRequired}
                        onChange={(e) => void setAttendance(c, !e.target.checked)}
                      />{' '}
                      {say('courses.exempt')}
                    </label>
                    <select
                      className="small"
                      value={modes[c.id]?.setting ?? 'auto'}
                      title={modes[c.id]?.why ?? say('courses.whether_your_notes_or_the')}
                      onChange={(e) => void setNotesMode(c, e.target.value as 'auto' | 'notes' | 'catalogue')}
                    >
                      <option value="auto">
                        {say('courses.notesAuto')}{modes[c.id] ? say('courses.notesAutoTail', { which: modes[c.id]!.mode === 'notes' ? say('courses.yours') : say('courses.catalogue') }) : ''}
                      </option>
                      <option value="notes">{say('courses.i_take_notes')}</option>
                      <option value="catalogue">{say('courses.no_notes_follow_the_catalogue')}</option>
                    </select>
                    <span className="small muted mono">{say('courses.ects', { ects: c.ects ?? '—' })}</span>
                    <button className="btn sm ghost" disabled={busy}
                            onClick={() => void removeCourse(c.id, c.title)}>{say('courses.remove')}</button>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <AddCourse
            notify={notify}
            onAdded={async () => {
              await loadCourses();
              await refresh();
            }}
          >
            <details style={{ marginTop: 14 }}>
              <summary className="small muted" style={{ cursor: 'pointer' }}>
                {say('courses.not_in_the_catalogue_add')}
              </summary>
              <div className="grid cols-2" style={{ marginTop: 10 }}>
                <label className="field">
                  {say('courses.title')}
                  <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={say('courses.physics_i')} />
                </label>
                <label className="field">
                  {say('courses.code')}
                  <input value={code} onChange={(e) => setCode(e.target.value)} maxLength={40} placeholder={say('courses.phys101')} />
                </label>
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <span className="small muted">{say('courses.a_title_and_a_code')}</span>
                <div className="spacer" />
                <button className="btn" onClick={() => void addCourse()} disabled={busy}>{say('courses.add_by_hand')}</button>
              </div>
            </details>
          </AddCourse>
        </div>

        <div className="grid">
          <Card title={current ? say('courses.topicsOf', { title: current.title }) : say('courses.topics')}>
            {!current ? <Empty>{say('courses.select_a_course')}</Empty> : (
              <>
                {topics.length === 0 ? <Empty>{say('courses.no_topics_yet_atlas_cannot')}</Empty> : (
                  <div className="list" style={{ marginBottom: 14 }}>
                    {topics.map((t) => (
                      <div key={t.id} className="list-row">
                        <span className="mono small muted" style={{ width: 34 }}>
                          {t.weekNo ? `w${t.weekNo}` : '—'}
                        </span>
                        <span>{t.title}</span>
                        <div className="spacer" />
                        {t.nodeId && (
                          <>
                            <button className="btn sm ghost" onClick={() => onStudy(t.nodeId!, null, t.title)}>
                              {say('courses.study')}
                            </button>
                            <button
                              className="btn sm ghost"
                              title={say('courses.i_studied_it_already_go')}
                              onClick={() => onStudy(t.nodeId!, null, t.title, 'test')}
                            >
                              {say('courses.test_me')}
                            </button>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <FromNotes courseId={current.id} empty={topics.length === 0} notify={notify} onAdded={async () => { await loadTopics(current.id); await refresh(); }} />

                <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <label className="field" style={{ width: 76 }}>
                    {say('courses.week')}
                    <input type="number" min={1} max={30} value={newWeek}
                           onChange={(e) => setNewWeek(e.target.value === '' ? '' : Number(e.target.value))} />
                  </label>
                  <label className="field" style={{ flex: 1 }}>
                    {say('courses.new_topic')}
                    <input value={newTopic} onChange={(e) => setNewTopic(e.target.value)}
                           maxLength={200}
                           onKeyDown={(e) => { if (e.key === 'Enter') void addTopic(); }} />
                  </label>
                  <button className="btn" onClick={() => void addTopic()} disabled={busy || !newTopic.trim()}>{say('courses.add')}</button>
                </div>
              </>
            )}
          </Card>

          {current && <Captures courses={courses} courseId={current.id} notify={notify} />}

          <Card title={say('courses.prerequisites')}>
            <p className="small muted" style={{ marginTop: 0 }}>
              {say('courses.when_a_topic_fails_because')}
            </p>
            <div className="grid cols-2">
              <label className="field">
                {say('courses.this_topic')}
                <select value={prereqOf} onChange={(e) => setPrereqOf(e.target.value)}>
                  <option value="">{say('courses.select')}</option>
                  {topics.filter((t) => t.nodeId).map((t) => (
                    <option key={t.id} value={t.nodeId!}>{t.title}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                {say('courses.requires')}
                <select value={prereqIs} onChange={(e) => setPrereqIs(e.target.value)}>
                  <option value="">{say('courses.select')}</option>
                  {topics.filter((t) => t.nodeId && t.nodeId !== prereqOf).map((t) => (
                    <option key={t.id} value={t.nodeId!}>{t.title}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div className="spacer" />
              <button className="btn" onClick={() => void linkPrerequisite()}
                      disabled={busy || !prereqOf || !prereqIs}>{say('courses.link')}</button>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

/**
 * Weekly topics named from the class notes — for a course whose catalogue gives none. Each
 * proposal can be renamed or left out; nothing is added until "Add these".
 */
function FromNotes({
  courseId,
  empty,
  notify,
  onAdded,
}: {
  courseId: string;
  empty: boolean;
  notify: (t: string, danger?: boolean) => void;
  onAdded: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<(NotesTopicProposal & { keep: boolean })[] | null>(null);

  useEffect(() => setRows(null), [courseId]);

  const propose = async () => {
    setBusy(true);
    try {
      const r = await api.topicsFromNotes(courseId);
      notify(r.line);
      setRows(r.proposals.map((p) => ({ ...p, keep: true })));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : say('courses.couldNotReadNotes'), true);
    } finally {
      setBusy(false);
    }
  };

  const adopt = async () => {
    if (!rows) return;
    setBusy(true);
    try {
      const r = await api.adoptNotesTopics(courseId, rows.filter((x) => x.keep).map((x) => ({ weekNo: x.weekNo, title: x.title.trim() })));
      notify(
        r.placed > 0
          ? say(r.added === 1 ? 'courses.addedWithNotesIt' : 'courses.addedWithNotesThem', { topics: tp('courses.topicsAdded', r.added), notes: tp('courses.notesPlaced', r.placed) })
          : `${tp('courses.topicsAdded', r.added)}.`,
      );
      setRows(null);
      await onAdded();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : say('courses.couldNotAddThem'), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginBottom: 14 }}>
      {rows === null ? (
        <button className={`btn sm${empty ? ' primary' : ' ghost'}`} disabled={busy} onClick={() => void propose()}>
          {busy ? say('courses.reading_your_notes') : say('courses.name_the_weeks_from_my')}
        </button>
      ) : rows.length === 0 ? (
        <p className="small muted">{say('courses.nothing_to_propose')}</p>
      ) : (
        <div className="list">
          {rows.map((row, i) => (
            <div key={`${row.date}`} className="list-row">
              <input type="checkbox" checked={row.keep} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)))} />
              <span className="mono small muted" style={{ width: 34 }}>{row.weekNo ? `w${row.weekNo}` : '—'}</span>
              <input
                className="input"
                style={{ flex: 1 }}
                value={row.title}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
              />
              <span className="small muted" title={row.from}>{row.date} · {tp('courses.photos', row.photos)}</span>
            </div>
          ))}
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <button className="btn sm primary" disabled={busy || !rows.some((x) => x.keep && x.title.trim().length >= 3)} onClick={() => void adopt()}>
              {say('courses.add_these')}
            </button>
            <button className="btn sm ghost" onClick={() => setRows(null)}>{say('courses.cancel')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

import { AiKeyGuide } from './AiKeys.tsx';
import { SyncCard } from './SyncCard.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  ApiError,
  type AiChoiceView,
  type AiStatusView,
  type CatalogueHitView,
  type DiscoveryResult,
  type EndpointInput,
  type TermProposalView,
} from '../api.ts';
import { Pill } from '../ui.tsx';
import { PasswordInput } from '../password-input.tsx';
import { dateLocale, setLang, t, useLang, serverText, type Lang } from '../i18n.ts';

/**
 * First-run wizard: four screens, and as little typing as the university allows.
 *
 *   1. Language (and, under Advanced, a name and the minutes of a day).
 *   2. Department: the university and programme, from the university's own catalogue; the term's
 *      dates proposed from its academic calendar, with the source shown and marked unchecked.
 *   3. Courses: this term's courses of that programme, ticked; any other course by code or name;
 *      a course by hand under Advanced. A button refreshes the catalogue for a new year.
 *   4. AI: Ollama found by itself, or a local server, OpenRouter, or any API with the student's
 *      key — or going on without, after a screen that says what that costs and a three-second hold.
 *
 * Opened at step 4 alone when the setup is done but no AI was chosen yet.
 */

type Step = 0 | 1 | 2 | 3;
const DEU = 'deu';

const fold = (s: string): string =>
  s
    .toLocaleLowerCase('tr')
    .replace(/[çğıöşü]/g, (c) => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' })[c] ?? c)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

/** "3. Yarıyıl" → 3; an elective pool → null. */
const semesterNo = (group: string | undefined): number | null => {
  const m = /^(\d{1,2})\./.exec(group ?? '');
  return m ? Number(m[1]) : null;
};

export function Setup({
  start = 'lang',
  embedded = false,
  onDone,
  notify,
}: {
  start?: 'lang' | 'ai';
  /** Shown inside the app (the AI screen) rather than as the whole window. */
  embedded?: boolean;
  onDone: () => void;
  notify: (t: string, danger?: boolean) => void;
}) {
  const lang = useLang();
  const [step, setStep] = useState<Step>(start === 'ai' ? 3 : 0);
  const [busy, setBusy] = useState(false);
  const fail = useCallback(
    (e: unknown) => {
      notify(e instanceof ApiError ? e.message : String(e), true);
      setBusy(false);
    },
    [notify],
  );

  // --- 1. language ----------------------------------------------------------------------------
  const [name, setName] = useState('');
  const [capacity, setCapacity] = useState(180);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  // --- 2. department ----------------------------------------------------------------------------
  const [university, setUniversity] = useState<string>(DEU);
  const [otherUniversity, setOtherUniversity] = useState('');
  const [programmes, setProgrammes] = useState<{ id: string; name: string; path: string | null }[] | null>(null);
  const [programmesFailed, setProgrammesFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [programme, setProgramme] = useState<{ id: string; name: string } | null>(null);
  const [proposal, setProposal] = useState<TermProposalView | null | undefined>(undefined);
  const [manualTerm, setManualTerm] = useState(false);
  const [termName, setTermName] = useState('');
  const [termKind, setTermKind] = useState<'fall' | 'spring'>('fall');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');

  useEffect(() => {
    if (step !== 1 || university !== DEU) return;
    let live = true;
    if (programmes === null) {
      api
        .programmes()
        .then((r) => live && setProgrammes(r.programmes.map((p) => ({ id: p.id, name: p.name, path: p.path }))))
        .catch(() => live && setProgrammesFailed(true));
    }
    if (proposal === undefined) {
      api
        .termProposal(DEU)
        .then((r) => live && setProposal(r.proposal))
        .catch(() => live && setProposal(null));
    }
    return () => {
      live = false;
    };
  }, [step, university, programmes, proposal]);

  const shownProgrammes = useMemo(() => {
    if (!programmes) return [];
    const words = fold(query).split(/\s+/).filter(Boolean);
    // Bachelor's programmes first, then vocational schools, then graduate ones; a name that starts
    // with what was typed before one that only contains it.
    const level = (p: { name: string; path: string | null }) =>
      /enstit|yuksek lisans|doktora/.test(fold(`${p.path ?? ''} ${p.name}`)) ? 2 : /meslek yuksekokulu/.test(fold(p.path ?? '')) ? 1 : 0;
    const starts = (p: { name: string }) => (words.length > 0 && fold(p.name).startsWith(words[0]!) ? 0 : 1);
    return programmes
      .filter((p) => words.every((w) => fold(`${p.name} ${p.path ?? ''}`).includes(w)))
      .sort((a, b) => level(a) - level(b) || starts(a) - starts(b) || a.name.localeCompare(b.name, 'tr'))
      .slice(0, 40);
  }, [programmes, query]);

  const termReady = university === DEU && proposal && !manualTerm ? true : Boolean(startsOn && endsOn && endsOn >= startsOn);
  const deptReady = (university === DEU ? programme !== null : otherUniversity.trim().length > 0) && termReady;

  // --- 3. courses -------------------------------------------------------------------------------
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<CatalogueHitView[]>([]);
  const [extra, setExtra] = useState<CatalogueHitView[]>([]);
  const [manualTitle, setManualTitle] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [manualTopics, setManualTopics] = useState('');

  const loadCourses = useCallback(async () => {
    if (!programme) return;
    setDiscovery(await api.discoverCourses({ programmeId: programme.id, programmeName: programme.name }));
  }, [programme]);

  useEffect(() => {
    if (step === 2 && programme && discovery === null) void loadCourses().catch(fail);
  }, [step, programme, discovery, loadCourses, fail]);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 3) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api
        .searchCatalogue(q)
        .then((r) => setHits(r.slice(0, 12)))
        .catch(() => setHits([]));
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const kindNow = university === DEU && proposal && !manualTerm ? proposal.kind : termKind;
  const groups = useMemo(() => {
    const by = new Map<string, NonNullable<DiscoveryResult>['courses'][number][]>();
    for (const c of discovery?.courses ?? []) {
      const key = c.group ?? '';
      by.set(key, [...(by.get(key) ?? []), c]);
    }
    const all = [...by.entries()].map(([group, courses]) => ({ group, n: semesterNo(group), courses }));
    all.sort((a, b) => (a.n ?? 99) - (b.n ?? 99));
    const thisTerm = all.filter((g) => g.n !== null && (g.n % 2 === 1) === (kindNow === 'fall'));
    const others = all.filter((g) => !thisTerm.includes(g));
    return { thisTerm, others };
  }, [discovery, kindNow]);

  const groupLabel = (g: { group: string; n: number | null }) =>
    g.n === null ? g.group : lang === 'tr' ? `${g.n}. yarıyıl` : `Semester ${g.n}`;
  const courseKey = (c: { ogrBirimKod: number; dersKod: number }) => `${c.ogrBirimKod}-${c.dersKod}`;
  const toggle = (key: string) =>
    setPicked((old) => {
      const next = new Set(old);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const coursesReady = picked.size > 0 || extra.length > 0 || manualTitle.trim().length > 0;

  const refreshCatalogue = async () => {
    setRefreshing(true);
    try {
      await api.refreshCatalogue();
      setProgrammes(null);
      await loadCourses();
    } catch (e) {
      fail(e);
    } finally {
      setRefreshing(false);
    }
  };

  /** Everything chosen so far, saved: the profile, the term, the courses. */
  const saveAll = async () => {
    if (!coursesReady) return notify(t('setup.courses.noneYet'), true);
    setBusy(true);
    try {
      await api.saveProfile({
        displayName: name.trim() || (lang === 'tr' ? 'Öğrenci' : 'Student'),
        timeZone,
        dailyCapacityMin: capacity,
        prepMinutes: 45,
        bufferMinutes: 10,
      });
      if (university === DEU && proposal && !manualTerm) {
        await api.adoptTerm(DEU);
      } else {
        await api.saveTerm({
          name: termName.trim() || (termKind === 'fall' ? `Fall ${startsOn.slice(0, 4)}` : `Spring ${startsOn.slice(0, 4)}`),
          kind: termKind,
          startsOn,
          endsOn,
          week1StartsOn: startsOn,
          ...(university === DEU ? { institutionName: 'Dokuz Eylül Üniversitesi' } : otherUniversity.trim() ? { institutionName: otherUniversity.trim() } : {}),
        });
      }
      const chosen = (discovery?.courses ?? []).filter((c) => picked.has(courseKey(c)));
      if (discovery && chosen.length > 0) {
        await api.adoptCourses({
          sourceId: discovery.sourceId,
          courses: chosen.map((c) => ({ code: c.code, name: c.name, ects: c.ects, ogrBirimKod: c.ogrBirimKod, dersKod: c.dersKod })),
        });
      }
      for (const hit of extra) await api.addFromCatalogue(hit.ogrBirimKod, hit.dersKod);
      if (manualTitle.trim()) {
        const { id: courseId } = await api.createCourse({
          title: manualTitle.trim(),
          priorityWeight: 1,
          ...(manualCode.trim() ? { code: manualCode.trim().toUpperCase() } : {}),
        });
        let week = 1;
        for (const line of manualTopics.split('\n').map((l) => l.trim()).filter(Boolean)) {
          const match = /^(?:week\s*|hafta\s*)?(\d{1,2})\s*[.):-]\s*(.+)$/i.exec(line);
          const title = match ? match[2]!.trim() : line;
          const weekNo = match ? Number(match[1]) : week;
          await api.addTopic(courseId, { title, weekNo });
          week = weekNo + 1;
        }
      }
      setBusy(false);
      setStep(3);
    } catch (e) {
      fail(e);
    }
  };

  // --- 4. AI ------------------------------------------------------------------------------------
  const [choice, setChoice] = useState<AiChoiceView | null>(null);
  const [status, setStatus] = useState<AiStatusView | null>(null);
  const [checking, setChecking] = useState(false);
  const [form, setForm] = useState<EndpointInput['kind'] | 'local' | null>(null);
  const [address, setAddress] = useState('http://127.0.0.1:1234/v1');
  const [key, setKey] = useState('');
  const [modelNames, setModelNames] = useState('');
  const [endpointName, setEndpointName] = useState('');
  const [tried, setTried] = useState<string | null>(null);
  const [noAi, setNoAi] = useState(false);
  /** What the last check found of Ollama, and when — so every press of "Check again" visibly answers. */
  const [checked, setChecked] = useState<{ at: string; ollama: string | null } | null>(null);

  const checkAi = useCallback(async () => {
    setChecking(true);
    try {
      const report = await api.refreshAi().catch(() => null);
      setChecked({
        at: new Date().toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        ollama: report?.providers.find((p) => p.id === 'ollama')?.status ?? null,
      });
      const [c, s] = await Promise.all([api.aiChoice(), api.ai()]);
      setChoice(c);
      setStatus(s);
    } catch (e) {
      fail(e);
    } finally {
      setChecking(false);
    }
  }, [fail]);

  useEffect(() => {
    if (step === 3 && choice === null) void checkAi();
  }, [step, choice, checkAi]);

  const endpointInput = (): EndpointInput => {
    const models = modelNames
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);
    if (form === 'openrouter') return { kind: 'openrouter', apiKey: key.trim() };
    return {
      kind: 'openai_compatible',
      ...(endpointName.trim() ? { label: endpointName.trim() } : {}),
      baseUrl: address.trim(),
      ...(key.trim() ? { apiKey: key.trim() } : {}),
      ...(models.length ? { models } : {}),
    };
  };

  const tryEndpoint = async () => {
    setBusy(true);
    setTried(null);
    try {
      const r = await api.testEndpoint(endpointInput());
      setTried(`${r.models.length} ${t('setup.ai.models.found')}: ${r.models.slice(0, 4).join(', ')}${r.models.length > 4 ? '…' : ''}`);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    setBusy(true);
    try {
      await api.addEndpoint(endpointInput());
      setKey('');
      setEndpointName('');
      setForm(null);
      setTried(null);
      await checkAi();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const ready = Boolean(choice?.ready);

  if (noAi) return <NoAi onBack={() => setNoAi(false)} onConfirmed={() => void api.declineAi(true).then(onDone).catch(fail)} />;

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await api.removeEndpoint(id);
      await checkAi();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={embedded ? 'setup-embedded' : 'center-screen'}>
      <div className="setup">
        {start !== 'ai' && (
          <div className="steps">
            {[0, 1, 2, 3].map((i) => (
              <i key={i} className={i <= step ? 'on' : ''} />
            ))}
          </div>
        )}

        <div className="card">
          {step === 0 && (
            <>
              <h1>{t('setup.lang.title')}</h1>
              <p className="muted small" style={{ marginTop: 6 }}>{t('setup.lang.lead')}</p>
              <div className="field" style={{ marginTop: 18 }}>
                {t('setup.lang.choose')}
                <div className="seg" style={{ alignSelf: 'flex-start' }}>
                  {(['tr', 'en'] as Lang[]).map((l) => (
                    <button key={l} aria-pressed={lang === l} className={`btn${lang === l ? ' on' : ''}`} onClick={() => setLang(l)}>
                      {l === 'tr' ? 'Türkçe' : 'English'}
                    </button>
                  ))}
                </div>
              </div>
              <details className="advanced" style={{ marginTop: 16 }}>
                <summary>{t('common.advanced')}</summary>
                <div className="grid" style={{ marginTop: 10 }}>
                  <label className="field">
                    {t('setup.lang.name')} <span className="dim">({t('common.optional')})</span>
                    <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
                  </label>
                  <label className="field">
                    {t('setup.lang.capacity')}
                    <input type="number" min={15} max={960} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} />
                    <span className="small dim">{t('setup.lang.capacityHint')}</span>
                  </label>
                </div>
              </details>
              <details className="advanced" style={{ marginTop: 10 }}>
                <summary>{t('sync.joinTitle')}</summary>
                <SyncCard join notify={notify} />
              </details>
              <MoveIn />
              <div className="row" style={{ marginTop: 20 }}>
                <div className="spacer" />
                <button className="btn primary" onClick={() => setStep(1)}>{t('common.continue')}</button>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <h1>{t('setup.dept.title')}</h1>
              <p className="muted small" style={{ marginTop: 6 }}>{t('setup.dept.lead')}</p>
              <label className="field" style={{ marginTop: 18 }}>
                {t('setup.dept.university')}
                <select value={university} onChange={(e) => setUniversity(e.target.value)}>
                  <option value={DEU}>Dokuz Eylül Üniversitesi</option>
                  <option value="other">{t('setup.dept.other')}</option>
                </select>
              </label>

              {university === DEU ? (
                <div className="field" style={{ marginTop: 12, display: 'grid', gap: 6 }}>
                  {t('setup.dept.programme')}
                  {programme ? (
                    <div className="row" style={{ gap: 8 }}>
                      <strong>{programme.name}</strong>
                      <div className="spacer" />
                      <button className="btn small ghost" onClick={() => setProgramme(null)}>✎</button>
                    </div>
                  ) : (
                    <>
                      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('setup.dept.search')} autoFocus />
                      {programmes === null && !programmesFailed && <span className="small dim">{t('setup.dept.loading')}</span>}
                      {programmesFailed && <span className="small" style={{ color: 'var(--danger)' }}>{t('setup.dept.none')}</span>}
                      {programmes && (
                        <div className="setup-list">
                          {shownProgrammes.map((p) => (
                            <button key={p.id} className="list-row setup-pick" onClick={() => setProgramme(p)}>
                              {p.name} <span className="small dim">{p.path?.split(' > ')[0] ?? ''}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <label className="field" style={{ marginTop: 12 }}>
                  {t('setup.dept.university')}
                  <input value={otherUniversity} onChange={(e) => setOtherUniversity(e.target.value)} maxLength={200} />
                </label>
              )}

              {university === DEU && proposal && !manualTerm && (
                <div className="setup-term">
                  <div className="row" style={{ gap: 8 }}>
                    <strong>{t('setup.dept.termFound')}</strong>
                    <Pill tone="warn">{t('common.unverified')}</Pill>
                  </div>
                  <div className="small" style={{ marginTop: 6 }}>
                    {serverText(proposal.name)} · {t('setup.dept.termClasses')}: {proposal.startsOn} → {proposal.classesEnd} · {t('setup.dept.termExams')}: {proposal.examsStart} →{' '}
                    {proposal.examsEnd}
                  </div>
                  <div className="small dim" style={{ marginTop: 4 }}>
                    {t('common.source')}:{' '}
                    <a href={proposal.source.url} target="_blank" rel="noopener noreferrer">
                      {proposal.source.title}
                    </a>
                  </div>
                </div>
              )}
              {university === DEU && proposal === null && <p className="small dim">{t('setup.dept.termUnknown')}</p>}

              <details className="advanced" style={{ marginTop: 14 }} open={university !== DEU || proposal === null}>
                <summary>{t('common.advanced')}</summary>
                <label className="row small" style={{ gap: 6, marginTop: 8 }}>
                  <input type="checkbox" checked={manualTerm || university !== DEU || proposal === null} disabled={university !== DEU || proposal === null} onChange={(e) => setManualTerm(e.target.checked)} />
                  {t('setup.dept.manualTerm')}
                </label>
                {(manualTerm || university !== DEU || proposal === null) && (
                  <div className="grid cols-2" style={{ marginTop: 10 }}>
                    <label className="field">
                      {t('setup.dept.termName')}
                      <input value={termName} onChange={(e) => setTermName(e.target.value)} maxLength={120} />
                    </label>
                    <label className="field">
                      &nbsp;
                      <select value={termKind} onChange={(e) => setTermKind(e.target.value as 'fall' | 'spring')}>
                        <option value="fall">{lang === 'tr' ? 'Güz' : 'Fall'}</option>
                        <option value="spring">{lang === 'tr' ? 'Bahar' : 'Spring'}</option>
                      </select>
                    </label>
                    <label className="field">
                      {t('setup.dept.startsOn')}
                      <input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
                    </label>
                    <label className="field">
                      {t('setup.dept.endsOn')}
                      <input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
                    </label>
                  </div>
                )}
              </details>

              <div className="row" style={{ marginTop: 20 }}>
                <button className="btn ghost" onClick={() => setStep(0)}>{t('common.back')}</button>
                <div className="spacer" />
                <button className="btn primary" disabled={!deptReady} onClick={() => setStep(2)}>{t('common.continue')}</button>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="row">
                <h1>{t('setup.courses.title')}</h1>
                <div className="spacer" />
                {programme && (
                  <button className="btn small" disabled={refreshing} onClick={() => void refreshCatalogue()}>
                    {refreshing ? t('setup.courses.refreshing') : t('setup.courses.refresh')}
                  </button>
                )}
              </div>
              <p className="muted small" style={{ marginTop: 6 }}>{t('setup.courses.lead')}</p>

              {programme && discovery === null && <p className="small dim">{t('setup.dept.loading')}</p>}
              {groups.thisTerm.map((g) => (
                <CourseGroup key={g.group} label={groupLabel(g)} courses={g.courses} picked={picked} toggle={toggle} courseKey={courseKey} />
              ))}
              {groups.others.length > 0 && (
                <details className="advanced" style={{ marginTop: 10 }} open={groups.others.some((g) => g.courses.some((c) => picked.has(courseKey(c))))}>
                  <summary>{t('setup.courses.otherTerm')}</summary>
                  <p className="small dim" style={{ margin: '6px 0 0' }}>{t('setup.courses.otherTermHint')}</p>
                  {groups.others.map((g) => (
                    <CourseGroup key={g.group} label={groupLabel(g)} courses={g.courses} picked={picked} toggle={toggle} courseKey={courseKey} />
                  ))}
                </details>
              )}

              <label className="field" style={{ marginTop: 14 }}>
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('setup.courses.search')} maxLength={80} />
              </label>
              {hits.length > 0 && (
                <div className="setup-list">
                  {hits.map((h) => (
                    <button
                      key={courseKey(h)}
                      className="list-row setup-pick"
                      disabled={extra.some((x) => courseKey(x) === courseKey(h))}
                      onClick={() => setExtra((old) => [...old, h])}
                    >
                      <span className="mono">{h.code}</span> {h.name} <span className="small dim">{h.programme ?? ''}</span>
                    </button>
                  ))}
                </div>
              )}
              {extra.length > 0 && (
                <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                  {extra.map((h) => (
                    <Pill key={courseKey(h)} tone="ok">
                      {h.code}{' '}
                      <button className="link-btn" onClick={() => setExtra((old) => old.filter((x) => courseKey(x) !== courseKey(h)))}>×</button>
                    </Pill>
                  ))}
                </div>
              )}

              <details className="advanced" style={{ marginTop: 14 }} open={!programme}>
                <summary>{t('setup.courses.manual')}</summary>
                <div className="grid cols-2" style={{ marginTop: 10 }}>
                  <label className="field">
                    {t('setup.courses.manualTitle')}
                    <input value={manualTitle} onChange={(e) => setManualTitle(e.target.value)} maxLength={200} />
                  </label>
                  <label className="field">
                    {t('setup.courses.manualCode')} <span className="dim">({t('common.optional')})</span>
                    <input value={manualCode} onChange={(e) => setManualCode(e.target.value)} maxLength={40} />
                  </label>
                </div>
                <label className="field" style={{ marginTop: 10 }}>
                  {t('setup.courses.manualTopics')}
                  <textarea rows={5} value={manualTopics} onChange={(e) => setManualTopics(e.target.value)} />
                  <span className="small dim">{t('setup.courses.manualTopicsHint')}</span>
                </label>
              </details>

              <div className="row" style={{ marginTop: 20 }}>
                <button className="btn ghost" onClick={() => setStep(1)}>{t('common.back')}</button>
                <div className="spacer" />
                <button className="btn primary" disabled={busy || !coursesReady} onClick={() => void saveAll()}>
                  {busy ? '…' : t('common.continue')}
                </button>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <h1>{t('setup.ai.title')}</h1>
              <p className="muted small" style={{ marginTop: 6 }}>{t('setup.ai.lead')}</p>

              <div className="setup-term">
                {(status?.models.some((m) => m.provider === 'ollama') ?? false) ? (
                  <div className="row" style={{ gap: 8 }}>
                    <Pill tone="ok">✓</Pill>
                    <span>{t('setup.ai.ollamaFound')}</span>
                    <span className="small dim">{status?.models.filter((m) => m.provider === 'ollama').length ?? 0} {t('setup.ai.models.found')}</span>
                  </div>
                ) : checked?.ollama === 'degraded' ? (
                  // Running, but nothing installed: installing Ollama again would not help.
                  <>
                    <div>{t('setup.ai.ollamaNoModels')}</div>
                    <div className="small dim" style={{ marginTop: 4 }}>
                      {t('setup.ai.ollamaPull')} <code className="mono">ollama pull qwen3:8b</code>
                    </div>
                  </>
                ) : (
                  <>
                    <div>{t('setup.ai.ollamaMissing')}</div>
                    <div className="small dim" style={{ marginTop: 4 }}>
                      {t('setup.ai.ollamaHow')}{' '}
                      <a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">ollama.com/download</a>
                    </div>
                  </>
                )}
                <div className="row" style={{ marginTop: 8, gap: 10 }}>
                  <button className="btn small" disabled={checking} onClick={() => void checkAi()}>{checking ? t('setup.ai.checking') : t('setup.ai.check')}</button>
                  {checked && !checking && (
                    <span className="small dim" role="status">
                      {t('setup.ai.checkedAt', { time: checked.at })}
                    </span>
                  )}
                </div>
              </div>

              {choice && choice.endpoints.length > 0 && (
                <div className="list" style={{ marginTop: 10 }}>
                  {choice.endpoints.map((e) => (
                    <div key={e.id} className="list-row">
                      <Pill tone="ok">{t('setup.ai.connected')}</Pill>
                      <span>{e.label}</span>
                      <div className="spacer" />
                      <span className="small dim mono">{e.local ? 'local' : 'cloud'}</span>
                      <button className="btn small ghost" disabled={busy} onClick={() => void remove(e.id)}>{t('setup.ai.remove')}</button>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid" style={{ marginTop: 12, gap: 8 }}>
                {(['local', 'openrouter', 'openai_compatible'] as const).map((kind) => (
                  <div key={kind} className="setup-option">
                    <button
                      className={`btn small${form === kind ? ' primary' : ''}`}
                      onClick={() => {
                        setForm(form === kind ? null : kind);
                        setTried(null);
                        setAddress(kind === 'local' ? 'http://127.0.0.1:1234/v1' : kind === 'openai_compatible' ? 'https://' : address);
                      }}
                    >
                      {kind === 'local' ? t('setup.ai.local') : kind === 'openrouter' ? t('setup.ai.openrouter') : t('setup.ai.api')}
                    </button>
                    {form === kind && (
                      <div className="grid" style={{ marginTop: 8, gap: 8 }}>
                        {kind !== 'openrouter' && (
                          <label className="field">
                            {t('setup.ai.name')}
                            <input value={endpointName} onChange={(e) => setEndpointName(e.target.value)} maxLength={80} placeholder={kind === 'local' ? 'LM Studio' : 'Groq'} />
                          </label>
                        )}
                        {kind !== 'openrouter' && (
                          <label className="field">
                            {t('setup.ai.address')}
                            <input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} />
                          </label>
                        )}
                        {kind !== 'local' && (
                          <label className="field">
                            {t('setup.ai.key')}
                            <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} maxLength={4096} />
                          </label>
                        )}
                        {kind !== 'openrouter' && (
                          <label className="field">
                            {t('setup.ai.models')}
                            <input value={modelNames} onChange={(e) => setModelNames(e.target.value)} maxLength={400} />
                          </label>
                        )}
                        {kind !== 'local' && <p className="small dim" style={{ margin: 0 }}>{t('setup.ai.cloudNote')}</p>}
                        <div className="row" style={{ gap: 8 }}>
                          <button className="btn small" disabled={busy} onClick={() => void tryEndpoint()}>{t('setup.ai.try')}</button>
                          <button className="btn small primary" disabled={busy} onClick={() => void connect()}>{t('setup.ai.add')}</button>
                          {tried && <span className="small">{tried}</span>}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {/* NVIDIA's hosted models speak the OpenAI shape: the same form, filled in. */}
                <div className="setup-option">
                  <button
                    className="btn small"
                    onClick={() => {
                      setForm('openai_compatible');
                      setTried(null);
                      setEndpointName('NVIDIA');
                      setAddress('https://integrate.api.nvidia.com/v1');
                      setModelNames('');
                    }}
                  >
                    {t('setup.ai.nvidia')}
                  </button>
                </div>
              </div>

              <AiKeyGuide />

              {embedded && choice?.declined && (
                <div className="banner" style={{ marginTop: 12 }}>
                  {t('setup.ai.declined')}{' '}
                  <button className="btn small" onClick={() => void api.declineAi(false).then(checkAi).catch(fail)}>{t('setup.ai.undoDecline')}</button>
                </div>
              )}

              <div className="row" style={{ marginTop: 20 }}>
                {start !== 'ai' && <button className="btn ghost" onClick={() => setStep(2)}>{t('common.back')}</button>}
                {!(embedded && choice?.declined) && <button className="btn ghost" onClick={() => setNoAi(true)}>{t('setup.ai.without')}</button>}
                <div className="spacer" />
                {!embedded && <button className="btn primary" disabled={!ready} onClick={onDone}>{t('common.finish')}</button>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function CourseGroup({
  label,
  courses,
  picked,
  toggle,
  courseKey,
}: {
  label: string;
  courses: NonNullable<DiscoveryResult>['courses'];
  picked: Set<string>;
  toggle: (key: string) => void;
  courseKey: (c: { ogrBirimKod: number; dersKod: number }) => string;
}) {
  return (
    <div style={{ marginTop: 12 }}>
      <div className="small dim" style={{ marginBottom: 4 }}>{label}</div>
      <div className="list">
        {courses.map((c) => (
          <label key={courseKey(c)} className="list-row setup-course">
            <input type="checkbox" checked={picked.has(courseKey(c)) || c.alreadyAdded} disabled={c.alreadyAdded} onChange={() => toggle(courseKey(c))} />
            <span className="mono small">{c.code}</span>
            <span>{c.name}</span>
            <div className="spacer" />
            <span className="small dim">
              {c.compulsory ? t('setup.courses.compulsory') : t('setup.courses.elective')}
              {c.ects ? ` · ${c.ects} ECTS` : ''}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * What going on without AI costs, and a deliberate three-second hold to say so: a click is too
 * easy to make by accident on a screen about losing half the application.
 */
function NoAi({ onBack, onConfirmed }: { onBack: () => void; onConfirmed: () => void }) {
  useLang();
  const HOLD_MS = 3000;
  const [progress, setProgress] = useState(0);
  const started = useRef<number | null>(null);
  const frame = useRef(0);
  const done = useRef(false);

  const stop = () => {
    started.current = null;
    cancelAnimationFrame(frame.current);
    if (!done.current) setProgress(0);
  };
  const tick = () => {
    if (started.current === null) return;
    const p = Math.min(1, (performance.now() - started.current) / HOLD_MS);
    setProgress(p);
    if (p >= 1) {
      done.current = true;
      started.current = null;
      onConfirmed();
      return;
    }
    frame.current = requestAnimationFrame(tick);
  };
  const begin = () => {
    if (started.current !== null || done.current) return;
    started.current = performance.now();
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const holding = progress > 0 && progress < 1;

  return (
    <div className="center-screen">
      <div className="setup">
        <div className="card">
          <h1>{t('noai.title')}</h1>
          <p className="muted small" style={{ marginTop: 6 }}>{t('noai.lead')}</p>
          <ul className="noai-list">
            <li>{t('noai.loss.photos')}</li>
            <li>{t('noai.loss.questions')}</li>
            <li>{t('noai.loss.explain')}</li>
            <li>{t('noai.loss.import')}</li>
            <li>{t('noai.loss.paths')}</li>
          </ul>
          <p className="small">{t('noai.keeps')}</p>
          <div className="row" style={{ marginTop: 20, gap: 8 }}>
            <button className="btn ghost" onClick={onBack}>{t('noai.back')}</button>
            <div className="spacer" />
            {/* The pointer is held by the button until it is let go: the label changes as the hold
                starts, and a button that changed width under the pointer used to count as left. Both
                labels share one cell, so the width does not change either. */}
            <button
              className="btn hold-btn"
              style={{ ['--hold' as string]: `${Math.round(progress * 100)}%` }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                begin();
              }}
              onPointerUp={stop}
              onPointerCancel={stop}
              onLostPointerCapture={stop}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  begin();
                }
              }}
              onKeyUp={stop}
              onBlur={stop}
            >
              <span className="hold-label">
                <span aria-hidden={holding}>{t('noai.hold')}</span>
                <span aria-hidden={!holding}>{t('noai.holding')}</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Moving from another computer: the bundle exported there (Data → Export), with its passphrase.
 * Offered only here, on a fresh start — the core refuses it once anything has been recorded.
 */
function MoveIn() {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bring = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await api.importBundle(file, passphrase);
      // Everything the wizard would ask is in the bundle now: start again from it.
      window.location.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <details className="advanced" style={{ marginTop: 10 }} open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{t('setup.move.title')}</summary>
      <p className="small dim" style={{ margin: '6px 0' }}>{t('setup.move.note')}</p>
      <div className="grid" style={{ gap: 8 }}>
        <input type="file" accept=".atlasbundle" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <PasswordInput autoComplete="off" value={passphrase} maxLength={512} placeholder={t('setup.move.passphrase')} onChange={(e) => setPassphrase(e.target.value)} />
        <button className="btn" disabled={!file || passphrase.length < 10 || busy} onClick={() => void bring()}>
          {busy ? t('setup.move.busy') : t('setup.move.go')}
        </button>
        {error && <p className="small" style={{ color: 'var(--danger)', margin: 0 }}>{error}</p>}
      </div>
    </details>
  );
}

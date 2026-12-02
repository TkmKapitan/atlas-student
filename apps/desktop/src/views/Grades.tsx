import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type CourseStanding, type GradeLine } from '../api.ts';
import { Card, Empty, titleCase } from '../ui.tsx';
import { t, serverText } from '../i18n.ts';

/**
 * Real marks, and what they leave to be earned.
 *
 * The one place that holds what a lecturer actually wrote on a paper. From the marks and the
 * weights the course announced, the rest is arithmetic: the share of the term's hundred points
 * already earned, and what the unmarked papers must average for the course to finish on 50, 60,
 * 70, 80 or 90. No pass mark is assumed — the student knows their faculty's rule.
 */
export function GradesCard({ notify, stamp }: { notify: (text: string, danger?: boolean) => void; stamp: string }) {
  const [courses, setCourses] = useState<CourseStanding[] | null>(null);

  const load = useCallback(async () => {
    try {
      setCourses((await api.grades()).courses);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  }, [notify]);
  useEffect(() => void load(), [load, stamp]);

  const save = async (line: GradeLine, body: { points: number; maxPoints: number } | { clear: true }) => {
    try {
      const standing = await api.recordGrade(line.assessmentId, body);
      setCourses((list) => (list ?? []).map((c) => (c.courseId === standing.courseId ? standing : c)));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  const setWeight = async (line: GradeLine, weightPct: number | null) => {
    try {
      await api.updateAssessment(line.assessmentId, { weightPct });
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  return (
    <Card title={t('grades.results_and_what_the_rest')}>
      {!courses ? (
        <Empty>{t('grades.loading')}</Empty>
      ) : courses.length === 0 ? (
        <Empty>{t('grades.no_papers_recorded_yet_add')}</Empty>
      ) : (
        <div className="standing">
          {courses.map((c) => (
            <div key={c.courseId} className="standing-course">
              <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                <span className="mono small muted">{c.code ?? ''}</span>
                <strong>{titleCase(c.title)}</strong>
                <div className="spacer" />
                <span className="small muted">
                  {c.averagePct === null
                    ? t('grades.no_marks_yet')
                    : t('grades.earned', { earned: c.earned, weight: c.weightGraded, avg: c.averagePct })}
                </span>
              </div>
              {c.lines.map((line) => (
                <ResultLine key={line.assessmentId} line={line} onSave={(body) => void save(line, body)} onWeight={(w) => void setWeight(line, w)} />
              ))}
              {c.note ? (
                <div className="small warn-text" style={{ marginTop: 6 }}>{serverText(c.note)}</div>
              ) : c.weightLeft > 0 && c.weightGraded > 0 ? (
                <div className="needs">
                  <span className="small muted">{t('grades.the_remaining_must_average', { weightLeft: c.weightLeft })}</span>
                  {c.needs.map((n) => (
                    <span key={n.target} className={`need ${n.state}`} title={t('grades.toFinishOn', { target: n.target })}>
                      <b>{n.state === 'secured' ? '✓' : n.state === 'out_of_reach' ? '—' : `${Math.ceil(n.needPct ?? 0)}%`}</b>
                      <i>{t('grades.for', { target: n.target })}</i>
                    </span>
                  ))}
                </div>
              ) : c.weightLeft <= 0 && c.weightGraded > 0 ? (
                <div className="small muted" style={{ marginTop: 6 }}>{t('grades.every_paper_is_marked_the', { earned: c.earned })}</div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function ResultLine({
  line, onSave, onWeight,
}: {
  line: GradeLine;
  onSave: (body: { points: number; maxPoints: number } | { clear: true }) => void;
  onWeight: (weightPct: number | null) => void;
}) {
  const [weight, setWeight] = useState(line.weightPct === null ? '' : String(line.weightPct));
  useEffect(() => setWeight(line.weightPct === null ? '' : String(line.weightPct)), [line.weightPct]);
  const commitWeight = () => {
    const text = weight.trim().replace(',', '.');
    const value = text === '' ? null : Number(text);
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 100)) {
      setWeight(line.weightPct === null ? '' : String(line.weightPct));
      return;
    }
    if (value !== line.weightPct) onWeight(value);
  };
  const [points, setPoints] = useState(line.points === null ? '' : String(line.points));
  const [max, setMax] = useState(String(line.maxPoints ?? 100));
  useEffect(() => {
    setPoints(line.points === null ? '' : String(line.points));
    setMax(String(line.maxPoints ?? 100));
  }, [line.points, line.maxPoints]);

  const p = Number(points.replace(',', '.'));
  const m = Number(max.replace(',', '.'));
  const valid = points.trim() !== '' && Number.isFinite(p) && Number.isFinite(m) && m > 0 && p >= 0 && p <= m;
  const dirty = valid && (p !== line.points || m !== (line.maxPoints ?? 100));

  return (
    <div className="result-line">
      <span className="result-title">
        {line.title}
      </span>
      <input
        className="input sm result-weight"
        inputMode="decimal"
        placeholder={t('grades.weight')}
        title={t('grades.what_this_paper_counts_for')}
        aria-label={t('grades.weightOf', { title: line.title })}
        value={weight}
        onChange={(e) => setWeight(e.target.value)}
        onBlur={commitWeight}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <span className="muted small result-sep">%</span>
      <input
        className="input sm result-num"
        inputMode="decimal"
        placeholder={t('grades.mark')}
        aria-label={t('grades.markFor', { title: line.title })}
        value={points}
        onChange={(e) => setPoints(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && dirty && onSave({ points: p, maxPoints: m })}
      />
      <span className="muted">/</span>
      <input className="input sm result-num" inputMode="decimal" aria-label={t('grades.out_of')} value={max} onChange={(e) => setMax(e.target.value)} />
      {dirty ? (
        <button className="btn sm primary" onClick={() => onSave({ points: p, maxPoints: m })}>{t('grades.save')}</button>
      ) : line.pct !== null ? (
        <>
          <span className="result-pct">{line.pct}%</span>
          <button className="btn sm ghost" title={t('grades.take_this_mark_away')} onClick={() => onSave({ clear: true })}>×</button>
        </>
      ) : (
        <span className="result-pct muted"> </span>
      )}
    </div>
  );
}

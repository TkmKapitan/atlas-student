import { useEffect, useState } from 'react';
import { api, type Courage } from '../api.ts';
import { Card } from '../ui.tsx';
import { t } from '../i18n.ts';

/**
 * Against the fear of failing (services/courage.ts says why each piece is here).
 *
 * After a failed check: the check is shown as a map of what to read, not a mark; the student's own
 * comebacks — topics failed first and learned later — are listed; and the line to say to oneself
 * is the one you would say to a friend. Speaking kindly to oneself after a failure made people more
 * willing to work on it, not less (Breines & Chen 2012).
 *
 * Before an exam: read the racing heart as the body getting ready (reappraising arousal raised
 * maths scores, Jamieson et al. 2010); ten minutes of writing the worries down, kept nowhere
 * (it helped anxious school students before a final, Ramirez & Beilock 2011; a university
 * replication found no effect, which the card says — use it if it helps); and the record of what
 * has been done, because regular testing itself lowers nerves (Agarwal et al. 2014).
 */

function useCourage(): Courage | null {
  const [c, setC] = useState<Courage | null>(null);
  useEffect(() => {
    let live = true;
    void api.courage().then((v) => live && setC(v)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return c;
}

/** Under a check that was not passed. */
export function FailedCheckCard() {
  const c = useCourage();
  return (
    <Card title={t('courage.failed.title')}>
      <p style={{ marginTop: 0 }}>{t('courage.failed.map')}</p>
      <p className="small muted">{t('courage.failed.confident')}</p>
      {c && c.comebacks > 0 ? (
        <>
          <p className="small" style={{ marginBottom: 6 }}><strong>{t('courage.comebacks', { n: c.comebacks })}</strong></p>
          <div className="list">
            {c.recent.map((r, i) => (
              <div key={`${r.learnedAt}-${i}`} className="list-row">
                <span>{r.topic}</span>
                {r.course && <span className="small muted">{r.course}</span>}
                <div className="spacer" />
                <span className="small muted">{t('courage.tries', { n: r.tries })}</span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="small"><strong>{t('courage.firstComeback')}</strong></p>
      )}
      <p className="small muted" style={{ marginBottom: 0 }}>{t('courage.kind')}</p>
    </Card>
  );
}

/** On the exams screen; open by itself in the week before a dated paper. */
export function ExamCalm({ soon }: { soon: boolean }) {
  const c = useCourage();
  const [worry, setWorry] = useState('');
  return (
    <details className="card exam-calm" open={soon}>
      <summary><strong>{t('calm.title')}</strong> <span className="small muted">{t('calm.sub')}</span></summary>
      <div className="exam-calm-body">
        <section>
          <h4>{t('calm.arousal.h')}</h4>
          <p className="small">{t('calm.arousal')}</p>
        </section>
        <section>
          <h4>{t('calm.write.h')}</h4>
          <p className="small muted">{t('calm.write')}</p>
          <textarea
            className="input"
            rows={5}
            maxLength={20_000}
            value={worry}
            autoComplete="off"
            placeholder={t('calm.write.placeholder')}
            onChange={(e) => setWorry(e.target.value)}
          />
          <div className="row wrap" style={{ marginTop: 8 }}>
            <button className="btn sm" disabled={worry.length === 0} onClick={() => setWorry('')}>{t('calm.write.done')}</button>
            <span className="small muted">{t('calm.write.kept')}</span>
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>{t('calm.write.evidence')}</p>
        </section>
        <section>
          <h4>{t('calm.record.h')}</h4>
          <p className="small">
            {c ? t('calm.record', { right: c.rightAnswers, passed: c.checksPassed }) : '…'}
            {c && c.comebacks > 0 ? ` ${t('calm.record.comebacks', { n: c.comebacks })}` : ''}
          </p>
          <p className="small muted">{t('calm.record.testing')}</p>
        </section>
        <section>
          <h4>{t('calm.worth.h')}</h4>
          <p className="small" style={{ marginBottom: 0 }}>{t('calm.worth')}</p>
        </section>
      </div>
    </details>
  );
}

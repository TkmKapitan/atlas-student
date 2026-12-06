import { useEffect, useState } from 'react';
import { api, ApiError, type SpendLimitView, type PhoneAiChoiceView } from '../api.ts';
import { t } from '../i18n.ts';

/**
 * Where a key comes from, and how much it may spend.
 *
 * The guide walks a student through getting a key from NVIDIA and from OpenRouter, step by step,
 * with the addresses written out. The limit is the month's ceiling for cloud models in lira: 0 by
 * default, which means free models only and nothing that can be charged; raised, it lets ATLAS use
 * OpenRouter's paid models and stops before a call would pass it.
 */

const NVIDIA_URL = 'https://build.nvidia.com';
const OPENROUTER_KEYS_URL = 'https://openrouter.ai/keys';

export function AiKeyGuide() {
  const [open, setOpen] = useState<'nvidia' | 'openrouter' | null>(null);
  const toggle = (which: 'nvidia' | 'openrouter') => setOpen(open === which ? null : which);
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h3 style={{ marginTop: 0 }}>{t('aikeys.title')}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t('aikeys.intro')}</p>
      <div className="seg">
        <button aria-pressed={open === 'nvidia'} className={`btn small${open === 'nvidia' ? ' on' : ''}`} onClick={() => toggle('nvidia')}>{t('aikeys.nvidia.title')}</button>
        <button aria-pressed={open === 'openrouter'} className={`btn small${open === 'openrouter' ? ' on' : ''}`} onClick={() => toggle('openrouter')}>{t('aikeys.openrouter.title')}</button>
      </div>
      {open === 'nvidia' && (
        <ol className="small" style={{ marginBottom: 0 }}>
          <li>
            {t('aikeys.nvidia.s1')}{' '}
            <a href={NVIDIA_URL} target="_blank" rel="noreferrer">{NVIDIA_URL.replace('https://', '')}</a>
          </li>
          <li>{t('aikeys.nvidia.s2')}</li>
          <li>{t('aikeys.nvidia.s3')}</li>
          <li>{t('aikeys.nvidia.s4')}</li>
          <li className="muted">{t('aikeys.nvidia.note')}</li>
        </ol>
      )}
      {open === 'openrouter' && (
        <ol className="small" style={{ marginBottom: 0 }}>
          <li>{t('aikeys.openrouter.s1')}</li>
          <li>
            {t('aikeys.openrouter.s2')}{' '}
            <a href={OPENROUTER_KEYS_URL} target="_blank" rel="noreferrer">{OPENROUTER_KEYS_URL.replace('https://', '')}</a>
          </li>
          <li>{t('aikeys.openrouter.s3')}</li>
          <li>{t('aikeys.openrouter.s4')}</li>
          <li className="muted">{t('aikeys.openrouter.note')}</li>
        </ol>
      )}
      <p className="small dim" style={{ marginBottom: 0 }}>{t('aikeys.safety')}</p>
    </div>
  );
}

const lira = (n: number): string => n.toLocaleString('tr-TR', { maximumFractionDigits: 2 });

/**
 * Which of the student's cloud keys the phone may carry. With one, the phone asks, checks and
 * listens to a topic taught back on its own, away from home; off takes the key back from the phone
 * the next time it is home.
 */
export function PhoneAiCard({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [view, setView] = useState<PhoneAiChoiceView | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.phoneAi().then(setView).catch(() => setView(null));
  }, []);

  if (view === null) return null;

  const toggle = async (id: string, on: boolean) => {
    setBusy(true);
    try {
      const ids = view.endpoints.filter((e) => (e.id === id ? on : e.onPhone)).map((e) => e.id);
      const next = await api.setPhoneAi(ids);
      setView(next);
      notify(on ? t('phoneAi.on') : t('phoneAi.off'));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>{t('phoneAi.title')}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t('phoneAi.note')}</p>
      {view.endpoints.length === 0 ? (
        <p className="small" style={{ marginBottom: 0 }}>{t('phoneAi.none')}</p>
      ) : (
        <div className="col" style={{ gap: 6 }}>
          {view.endpoints.map((e) => (
            <label key={e.id} className="row" style={{ gap: 8 }}>
              <input type="checkbox" disabled={busy} checked={e.onPhone} onChange={(ev) => void toggle(e.id, ev.target.checked)} />
              {e.label}
            </label>
          ))}
        </div>
      )}
      <p className="small dim" style={{ marginBottom: 0 }}>{t('phoneAi.safety')}</p>
    </div>
  );
}

export function SpendLimitCard({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [view, setView] = useState<SpendLimitView | null>(null);
  const [limit, setLimit] = useState('');
  const [rate, setRate] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api
      .spendLimit()
      .then((v) => {
        setView(v);
        setLimit(String(v.monthlyTry));
        setRate(String(v.usdTry));
      })
      .catch(() => setView(null));
  }, []);

  if (view === null) return null;

  const limitNo = Number(limit.replace(',', '.'));
  const rateNo = Number(rate.replace(',', '.'));
  const valid = limit.trim() !== '' && Number.isFinite(limitNo) && limitNo >= 0 && limitNo <= 100_000 && Number.isFinite(rateNo) && rateNo >= 1 && rateNo <= 10_000;
  const changed = valid && (limitNo !== view.monthlyTry || rateNo !== view.usdTry);

  const save = async () => {
    setBusy(true);
    try {
      const next = await api.setSpendLimit(limitNo, rateNo);
      setView(next);
      notify(next.monthlyTry > 0 ? t('spend.savedPaid', { limit: lira(next.monthlyTry) }) : t('spend.savedFree'));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>{t('spend.title')}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t('spend.note')}</p>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field">
          {t('spend.limit')}
          <input className="input" inputMode="decimal" value={limit} maxLength={9} onChange={(e) => setLimit(e.target.value.replace(/[^\d.,]/g, ''))} style={{ width: 120 }} />
        </label>
        <label className="field">
          {t('spend.rate')}
          <input className="input" inputMode="decimal" value={rate} maxLength={8} onChange={(e) => setRate(e.target.value.replace(/[^\d.,]/g, ''))} style={{ width: 100 }} />
        </label>
        <button className="btn small primary" disabled={busy || !changed} onClick={() => void save()}>{t('spend.save')}</button>
      </div>
      <p className="small" style={{ marginBottom: 0 }}>
        {view.monthlyTry > 0 ? t('spend.statusPaid', { limit: lira(view.monthlyTry) }) : t('spend.statusFree')}
        {' · '}
        {t('spend.spent', { tl: lira(view.spentTry), usd: view.spentUsd.toFixed(2) })}
      </p>
      <p className="small dim" style={{ marginBottom: 0 }}>{t('spend.rateNote')}</p>
    </div>
  );
}

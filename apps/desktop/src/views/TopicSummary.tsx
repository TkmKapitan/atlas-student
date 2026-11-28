import { useEffect, useState } from 'react';
import { parseMarkdown, plainText } from '@atlas/kernel/markdown';
import { mathInText } from '@atlas/kernel/puzzle-feed';
import { api, ApiError, type TopicSummaryView } from '../api.ts';
import { Markdown } from '../markdown.tsx';
import { Empty } from '../ui.tsx';
import { t, useLang } from '../i18n.ts';

/**
 * The topic's summary beside the book: written from what is filed under the topic, in the
 * language the interface is in, and read aloud on request by the voice Windows already has —
 * nothing is sent anywhere to be spoken.
 */
export function TopicSummaryPane({ nodeId, fail }: { nodeId: string; fail: (e: unknown) => void }) {
  const lang = useLang();
  const [view, setView] = useState<TopicSummaryView | null>(null);
  const [writing, setWriting] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

  useEffect(() => {
    let live = true;
    setView(null);
    void api
      .topicSummary(nodeId, lang)
      .then((v) => live && setView(v))
      .catch((e: unknown) => live && fail(e));
    return () => {
      live = false;
    };
  }, [nodeId, lang, fail]);

  // Stop talking when the pane goes away or the topic changes.
  useEffect(() => () => {
    if (canSpeak) window.speechSynthesis.cancel();
  }, [nodeId, canSpeak]);

  const write = async () => {
    setWriting(true);
    try {
      setView(await api.makeTopicSummary(nodeId, lang));
    } catch (e) {
      fail(e instanceof ApiError ? e : e);
    } finally {
      setWriting(false);
    }
  };

  const listen = () => {
    if (!canSpeak || !view?.text) return;
    const synth = window.speechSynthesis;
    if (speaking) {
      synth.cancel();
      setSpeaking(false);
      return;
    }
    // Words, not markup: the headings and bullets as sentences, the mathematics as it reads.
    const words = mathInText(plainText(parseMarkdown(view.text)));
    const utterance = new SpeechSynthesisUtterance(words);
    utterance.lang = lang === 'tr' ? 'tr-TR' : 'en-US';
    const voice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith(lang));
    if (voice) utterance.voice = voice;
    utterance.rate = 0.95;
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    synth.cancel();
    synth.speak(utterance);
    setSpeaking(true);
  };

  if (view === null) return <Empty>…</Empty>;
  if (!view.hasMaterial && !view.text) return <Empty>{t('summary.nothing')}</Empty>;

  return (
    <div className="grid" style={{ gap: 8 }}>
      <div className="row small" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button className={`btn small${view.text ? '' : ' primary'}`} disabled={writing || !view.hasMaterial} onClick={() => void write()}>
          {writing ? t('summary.writing') : view.text ? t('summary.again') : t('summary.write')}
        </button>
        {view.text && canSpeak && (
          <button className="btn small" onClick={listen}>
            {speaking ? t('summary.stop') : t('summary.listen')}
          </button>
        )}
        {view.stale && <span className="muted">{t('summary.stale')}</span>}
      </div>
      {view.text ? (
        <>
          <div className="summary-body">
            <Markdown source={view.text} math onOpenNote={() => undefined} onOpenTag={() => undefined} />
          </div>
          <p className="small muted" style={{ margin: 0 }}>{t('summary.warn')}</p>
        </>
      ) : (
        <p className="small muted">{t('summary.none')}</p>
      )}
    </div>
  );
}

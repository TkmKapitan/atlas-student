import { useEffect, useState } from 'react';
import { api, ApiError, type FocusMusicView } from '../api.ts';
import { music, useMusic, MusicControls } from '../music.tsx';
import { t } from '../i18n.ts';

/**
 * Something to keep a dull page company: the student's own YouTube playlist, played inside ATLAS,
 * or a long wordless stream that changes each week until they give one.
 *
 * Nothing loads from YouTube until Play is pressed — an embedded player that loaded itself on every
 * visit to Study would talk to YouTube before anyone asked for music. Once started, the player
 * belongs to the whole application (`music.tsx`): folding this card or leaving Study does not stop
 * it, and the bar in the corner plays, pauses and skips from any screen. YouTube's
 * privacy-enhanced domain is the only thing the page is allowed to frame.
 */
export function FocusMusicCard({ notify }: { notify: (t: string, danger?: boolean) => void }) {
  const [view, setView] = useState<FocusMusicView | null>(null);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const now = useMusic();

  useEffect(() => {
    void api.focusMusic().then(setView).catch(() => setView(null));
  }, []);

  if (!view) return null;

  const play = (embedUrl: string, title: string) => {
    if (!music.start(embedUrl, title)) notify(t('music.that_player_cannot_be_opened'), true);
  };

  const save = async (value: string | null) => {
    try {
      const next = await api.setFocusMusic(value);
      setView(next);
      setEditing(false);
      setUrl('');
      notify(value ? 'Your playlist is set.' : 'Back to the weekly suggestion.');
      // Already playing: switch to the new list straight away.
      if (now.started) play(next.embedUrl, next.title);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  const playingThis = now.started && now.title === view.title;

  return (
    <div className="focus-music">
      <div className="row wrap" style={{ gap: 8 }}>
        <span className="small">
          {t('music.focusMusic', { title: view.title })}
          {!view.mine && <span className="muted">{' '}{t('music.this_week_s_suggestion')}</span>}
        </span>
        <div className="spacer" />
        {playingThis ? (
          <>
            <MusicControls />
            <button className="btn sm ghost" onClick={() => music.show(!now.shown)}>{now.shown ? t('music.hide_video') : t('music.show_video')}</button>
          </>
        ) : (
          <button className="btn sm primary" onClick={() => play(view.embedUrl, view.title)}>{t('music.play')}</button>
        )}
        <button className="btn sm ghost" onClick={() => setEditing(!editing)}>{view.mine ? t('music.change_playlist') : t('music.use_my_own_playlist')}</button>
      </div>
      {editing && (
        <div className="row wrap small" style={{ gap: 8, marginTop: 8 }}>
          <input
            className="input"
            style={{ minWidth: 260, flex: 1 }}
            value={url}
            placeholder={t('music.https_www_youtube_com_playlist')}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="btn sm" onClick={() => void save(url)}>{t('music.use_it')}</button>
          {view.mine && <button className="btn sm ghost" onClick={() => void save(null)}>{t('music.use_the_weekly_one')}</button>}
          <a href={view.openUrl} target="_blank" rel="noreferrer noopener">{t('music.open_on_youtube')}</a>
          {view.mine && (
            <a href={view.weekly.openUrl} target="_blank" rel="noreferrer noopener">{t('music.this_week_s_suggestion_2', { title: view.weekly.title })}</a>
          )}
        </div>
      )}
    </div>
  );
}

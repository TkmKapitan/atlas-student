import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type OcrProgress, type OcrPageStatus } from '../api.ts';
import { Card, Pill, Empty } from '../ui.tsx';
import { t } from '../i18n.ts';

/**
 * Reading photographed pages, and checking what came back.
 *
 * The design rule here is that the student must always be able to see what the reader saw.
 * Every transcribed page is shown next to the exact image the model was given, and every line
 * the two readings disagreed on is shown with both versions side by side. A transcription with
 * no way to check it is a transcription that has to be taken on faith, and this system does not
 * ask for faith about the contents of someone's own notes.
 *
 * Pages are read one at a time on purpose. Progress stays visible, the work survives a closed
 * laptop, and a slow local model looks like a slow local model rather than a hung application.
 */
export function PageReview({
  documentId,
  onClose,
  notify,
  refresh,
}: {
  documentId: string;
  onClose: () => void;
  notify: (text: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const [progress, setProgress] = useState<OcrProgress | null>(null);
  const [busy, setBusy] = useState(false);
  // A ref, not state: the read loop below closes over its value, and a state variable would
  // be frozen at whatever it was when the loop started — the stop button would do nothing.
  const stopRequested = useRef(false);
  const [stopping, setStopping] = useState(false);
  const [zoomed, setZoomed] = useState<number | null>(null);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  useEffect(() => {
    void (async () => {
      try {
        setProgress(await api.ocrStatus(documentId));
      } catch (e) {
        fail(e);
      }
    })();
  }, [documentId, fail]);

  /**
   * Read pages until there are none left or the student stops.
   *
   * The loop lives in the client rather than the server so that each page is a committed,
   * separately-visible step. A single long server call would give one result at the end and
   * nothing at all if it were interrupted.
   */
  const readPages = async (all: boolean) => {
    setBusy(true);
    stopRequested.current = false;
    setStopping(false);
    try {
      let state = await api.readPages(documentId, 1);
      setProgress(state);
      while (all && state.more && !stopRequested.current) {
        state = await api.readPages(documentId, 1);
        setProgress(state);
      }
      if (!state.more) {
        notify(
          state.extraction?.extracted
            ? `Read ${state.totalPages} page(s). ${state.extraction.topicsCreated} topic(s) added from the text.`
            : `Read ${state.totalPages} page(s).`,
        );
        await refresh();
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      setProgress(await api.confirmDocument(documentId));
      await refresh();
      notify(t('pagereview.marked_as_checked_this_document'));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (!progress) {
    return (
      <Card title={t('pagereview.pages')}>
        <Empty>{t('pagereview.loading')}</Empty>
      </Card>
    );
  }

  const unreliable = progress.pages.filter((p) => p.state === 'transcribed' && !p.trusted).length;

  return (
    <>
      <Card title={t('pagereview.reading_pages')}>
        <div className="row" style={{ marginBottom: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{progress.filename}</div>
            <div className="small" style={{ color: 'var(--dim)' }}>
              {progress.pagesDone} of {progress.totalPages} page(s) done
              {progress.pagesPending > 0 ? ` · ${progress.pagesPending} to go` : ''}
            </div>
          </div>
          <div className="spacer" />
          <button className="btn sm ghost" onClick={onClose}>
            {t('pagereview.close')}
          </button>
        </div>

        <div className="bar" style={{ marginBottom: 12 }}>
          <i style={{ width: `${pct(progress.pagesDone, progress.totalPages)}%` }} />
        </div>

        <div className="row wrap">
          {progress.more ? (
            <>
              <button className="btn primary" disabled={busy} onClick={() => void readPages(true)}>
                {busy ? t('pagereview.reading') : `Read all ${progress.pagesPending} page(s)`}
              </button>
              <button className="btn" disabled={busy} onClick={() => void readPages(false)}>
                {t('pagereview.read_one_page')}
              </button>
              {busy && (
                <button
                  className="btn ghost sm"
                  disabled={stopping}
                  onClick={() => {
                    stopRequested.current = true;
                    setStopping(true);
                  }}
                >
                  {stopping ? t('pagereview.stopping') : t('pagereview.stop_after_this_page')}
                </button>
              )}
            </>
          ) : (
            <button className="btn primary" disabled={busy || progress.documentState === 'complete'} onClick={() => void confirm()}>
              {progress.documentState === 'complete' ? t('pagereview.checked') : t('pagereview.i_have_checked_these_pages')}
            </button>
          )}
        </div>

        {progress.more && (
          <p className="small muted" style={{ marginBottom: 0 }}>
            {t('pagereview.each_page_is_read_twice')}
          </p>
        )}

        {progress.note && (
          <div className="banner warn" style={{ marginTop: 12, marginBottom: 0 }}>
            {progress.note}
          </div>
        )}

        {unreliable > 0 && !progress.more && (
          <div className="banner warn" style={{ marginTop: 12, marginBottom: 0 }}>
            {unreliable} page(s) were not read reliably enough to take course facts from. The text
            is stored so you can read and correct it, but nothing was applied to the course from
            those pages.
          </div>
        )}

        {progress.extraction?.extracted && (
          <div className="banner" style={{ marginTop: 12, marginBottom: 0 }}>
            From the pages that were read reliably: {progress.extraction.topicsCreated} topic(s) and{' '}
            {progress.extraction.assessmentsCreated} assessment(s) added,{' '}
            {progress.extraction.appliedFacts} of {progress.extraction.proposedFacts} facts applied.
            {progress.extraction.extractionNote ? ` ${progress.extraction.extractionNote}` : ''}
          </div>
        )}
      </Card>

      {progress.pages.map((page) => (
        <PageCard
          key={page.pageNo}
          documentId={documentId}
          page={page}
          zoomed={zoomed === page.pageNo}
          onZoom={() => setZoomed(zoomed === page.pageNo ? null : page.pageNo)}
        />
      ))}
    </>
  );
}

function PageCard({
  documentId,
  page,
  zoomed,
  onZoom,
}: {
  documentId: string;
  page: OcrPageStatus;
  zoomed: boolean;
  onZoom: () => void;
}) {
  if (page.state === 'pending') {
    return (
      <Card title={`Page ${page.pageNo}`}>
        <Empty>{t('pagereview.not_read_yet')}</Empty>
      </Card>
    );
  }

  if (page.state === 'has_text') {
    return (
      <Card title={`Page ${page.pageNo}`}>
        <Pill tone="ok">{t('pagereview.read_from_the_file')}</Pill>
        <span className="small muted" style={{ marginLeft: 8 }}>
          {page.characters} characters — this page had real text, so nothing was transcribed.
        </span>
      </Card>
    );
  }

  return (
    <Card title={`Page ${page.pageNo}`}>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        {page.state === 'unreadable' ? (
          <Pill tone="danger">{t('pagereview.not_readable')}</Pill>
        ) : (
          <Pill tone={page.trusted ? 'ok' : 'warn'}>
            {page.trusted ? 'reliable' : t('pagereview.needs_your_eyes')}
          </Pill>
        )}
        {page.confidence !== null && page.state === 'transcribed' && (
          <span className="mono small muted">
            {Math.round(page.confidence * 100)}% agreement between the two readings
          </span>
        )}
        <div className="spacer" />
        {page.model && <span className="small" style={{ color: 'var(--dim)' }}>{page.model}</span>}
      </div>

      {page.notes.map((note) => (
        <div key={note} className="banner warn" style={{ marginBottom: 8 }}>
          {note}
        </div>
      ))}

      <div className="page-review">
        {page.hasImage && (
          <button
            className={`page-image${zoomed ? ' zoomed' : ''}`}
            onClick={onZoom}
            title={zoomed ? t('pagereview.click_to_shrink') : t('pagereview.click_to_enlarge')}
          >
            <img src={api.pageImageUrl(documentId, page.pageNo)} alt={`Page ${page.pageNo}`} />
          </button>
        )}

        <div style={{ minWidth: 0 }}>
          {page.uncertainLines.length > 0 && (
            <>
              <h3>{t('pagereview.where_the_two_readings_differ')}</h3>
              <p className="small muted" style={{ marginTop: 0 }}>
                {t('pagereview.the_first_reading_is_what')}
              </p>
              <div className="grid" style={{ gap: 8, marginBottom: 14 }}>
                {page.uncertainLines.slice(0, 25).map((line, i) => (
                  <div key={`${i}-${line.text}`} className="diff">
                    <div className="diff-a">{line.text || '(nothing)'}</div>
                    <div className="diff-b">{line.alternative ?? t('pagereview.the_second_reading_had_no')}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          {page.extraLines.length > 0 && (
            <>
              <h3>{t('pagereview.only_in_the_second_reading')}</h3>
              <p className="small muted" style={{ marginTop: 0 }}>
                {t('pagereview.not_added_to_the_text')}
              </p>
              <ul className="small muted" style={{ paddingLeft: 18 }}>
                {page.extraLines.slice(0, 10).map((line, i) => (
                  <li key={`${i}-${line}`}>{line}</li>
                ))}
              </ul>
            </>
          )}

          {page.state === 'transcribed' && (
            <div className="small muted">{page.characters} characters stored for this page.</div>
          )}
        </div>
      </div>
    </Card>
  );
}

const pct = (done: number, total: number): number =>
  total === 0 ? 0 : Math.round((done / total) * 100);

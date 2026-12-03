import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from './i18n.ts';

interface State {
  readonly failed: boolean;
  /** What broke, short — so a screenshot of this screen says enough to find it. */
  readonly detail: string | null;
}

/** The error's kind and message, and where in the bundle it was thrown (file:line:column only). */
function describe(error: unknown, info?: ErrorInfo): string {
  const head = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const frames = (error instanceof Error ? (error.stack ?? '') : '')
    .split('\n')
    .map((line) => /([\w.-]+\.(?:js|mjs|tsx?)):(\d+):(\d+)/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .slice(0, 3)
    .map((m) => `${m[1]}:${m[2]}:${m[3]}`);
  const component = /^\s*(?:at\s+)?([A-Za-z_$][\w$]*)/m.exec(info?.componentStack ?? '')?.[1];
  return [head.slice(0, 300), component ? `in ${component}` : null, ...frames].filter(Boolean).join('\n');
}

/**
 * What the window shows when something on it fails to draw — a note, a summary or a card that
 * trips the renderer — instead of a blank window. Shared by the desk and the phone. It says what
 * broke, briefly, so a tester's screenshot is enough to find it.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { failed: false, detail: null };

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, detail: describe(error) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    this.setState({ detail: describe(error, info) });
    console.error('ATLAS: a screen failed to draw', error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ padding: 24, maxWidth: 560, margin: '10vh auto', fontFamily: 'system-ui, sans-serif' }}>
        <h2 style={{ marginTop: 0 }}>{t('boundary.title')}</h2>
        <p>{t('boundary.note')}</p>
        <button onClick={() => window.location.reload()}>{t('boundary.reload')}</button>
        {this.state.detail && (
          <>
            <p style={{ marginTop: 20, opacity: 0.7, fontSize: 13 }}>{t('boundary.detail')}</p>
            <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, opacity: 0.8, userSelect: 'text' }}>{this.state.detail}</pre>
          </>
        )}
      </div>
    );
  }
}

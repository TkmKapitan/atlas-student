import { Component, type ReactNode } from 'react';
import { t } from './i18n.ts';

/**
 * What the window shows when something on it fails to draw — a note, a summary or a card that
 * trips the renderer — instead of a blank window. Shared by the desk and the phone.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ padding: 24, maxWidth: 560, margin: '10vh auto', fontFamily: 'system-ui, sans-serif' }}>
        <h2 style={{ marginTop: 0 }}>{t('boundary.title')}</h2>
        <p>{t('boundary.note')}</p>
        <button onClick={() => window.location.reload()}>{t('boundary.reload')}</button>
      </div>
    );
  }
}

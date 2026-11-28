import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { ErrorBoundary } from '../../desktop/src/error-boundary.tsx';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

/*
 * Cache the shell so the application opens on the walk to the stop.
 *
 * Only in a secure context, which is what the browser requires: served over HTTPS, from
 * localhost, or from inside a packaged app. Over plain HTTP on a home network the registration is
 * simply skipped — the application still works while the desk is reachable, and the packaged
 * build is the answer for the rest.
 */
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/mobile/sw.js', { scope: '/mobile/' }).catch(() => {
      // Nothing to do and nothing worth saying: the application works, it just will not open
      // offline until it can register.
    });
  });
}

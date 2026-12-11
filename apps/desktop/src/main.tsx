import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { ErrorBoundary } from './error-boundary.tsx';
// Headings, the brand and the big numbers: Bricolage Grotesque (SIL OFL 1.1), bundled — no font is fetched from the web.
import '@fontsource-variable/bricolage-grotesque/opsz.css';
import './styles.css';
import './theme.css';
import './neon.css';
// Applied before the first paint.
import './theme.ts';

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

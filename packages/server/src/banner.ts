/**
 * What ATLAS says when it comes up.
 *
 * Kept in one place because there are two ways to start it — the bare server, and the launcher
 * that syncs around it — and a student who sees two different greetings has two applications as
 * far as they are concerned.
 *
 * The lines are the questions somebody actually has at that moment: where do I click, where does
 * my work live, what day does it think it is, which settings were picked up from `.env`, and did
 * anything go wrong. Settings are listed by name and never by value — this text gets screenshotted,
 * and one of those names is an API key.
 */

import type { AtlasApp, EnvLoad } from '@atlas/services';

export function bannerLines(running: {
  readonly url: string;
  readonly app: AtlasApp;
  readonly envFile?: EnvLoad;
}): string[] {
  const { url, app, envFile } = running;

  const lines = [
    '',
    '  ATLAS is running',
    '',
    `    Open        ${url}`,
    `    Data        ${app.store.dataDir}`,
    `    Today       ${app.today}  (${app.clock.timeZone()})`,
  ];

  if (app.startupBackup) lines.push(`    Backup      ${app.startupBackup.file}`);

  // Names only, never values: this line ends up in screenshots, and one of these is an API key.
  if (envFile?.path && envFile.applied.length > 0) {
    lines.push(`    Settings    ${envFile.applied.length} from .env (${envFile.applied.join(', ')})`);
  }
  for (const warning of app.warnings) lines.push(`    WARNING     ${warning}`);

  lines.push('', '    Ctrl+C to stop', '');
  return lines;
}

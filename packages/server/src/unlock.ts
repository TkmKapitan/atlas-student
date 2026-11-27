/**
 * Opening a data folder that is locked to another computer or Windows user, from a terminal.
 *
 * The data key is held for one Windows account (DPAPI). Copied to a new computer, or after
 * Windows is reinstalled, the folder's key cannot be released, and the only way in is the
 * recovery password the student set on the Data page. Asked for here, with nothing echoed; on
 * success the key is held again for this account and the next start needs nothing.
 */

import { stdin, stdout } from 'node:process';
import { isErr, type AtlasError } from '@atlas/contracts';
import { hasRecoveryPassword, unlockWithPassword, defaultDataDir } from '@atlas/store';

/** Read one line without showing it. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    stdout.write(question);
    let answer = '';
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          stdin.setRawMode?.(wasRaw);
          stdin.pause();
          stdin.off('data', onData);
          stdout.write('\n');
          resolve(answer);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode?.(wasRaw);
          stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') answer = answer.slice(0, -1);
        else answer += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/**
 * When `error` says the folder is locked and a person is at the terminal, ask for the recovery
 * password (three tries). True when the folder was unlocked and starting again will work.
 */
export async function unlockFromTerminal(error: AtlasError): Promise<boolean> {
  const reason = (error.details as { reason?: string } | undefined)?.reason;
  if (reason !== 'key_unavailable' || !stdin.isTTY) return false;
  const dir = defaultDataDir();
  console.error(`\n  ${error.message}\n`);
  if (!hasRecoveryPassword(dir)) {
    console.error('  This folder has no recovery password, so it cannot be opened on this computer.');
    console.error('  Open it on the computer it was made on, or restore from an exported copy.\n');
    return false;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const password = await askHidden('  Recovery password: ');
    const unlocked = unlockWithPassword(dir, password);
    if (!isErr(unlocked)) {
      console.error('  Unlocked. This computer will open the folder by itself from now on.\n');
      return true;
    }
    console.error(`  ${unlocked.error.message}`);
  }
  return false;
}

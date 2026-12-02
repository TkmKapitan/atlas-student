/**
 * The template mechanism for core sentences built around a value: the matcher reads values out
 * of a message by walking forward only, and the window fills the Turkish of the first template
 * that fits. The interesting cases are the ways a message can almost fit — a missing prefix or
 * suffix, an empty value, two slots with nothing between them — and the promise that a value is
 * inserted as plain text, never read again as a template.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { SERVER_TR_TEMPLATES, matchTemplate } from './i18n-server-templates.ts';
import { serverText, serverSentences, setLang } from './i18n.ts';

function slotNames(template: string): string[] {
  const names: string[] = [];
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open === -1) break;
    const close = template.indexOf('}', open + 1);
    if (close === -1) break;
    names.push(template.slice(open + 1, close));
    i = close + 1;
  }
  return names;
}

describe('matchTemplate', () => {
  it('reads one slot', () => {
    expect(matchTemplate('rate limited; retry in {sec}s', 'rate limited; retry in 30s')).toEqual({ sec: '30' });
    expect(matchTemplate('file is larger than the {mb} MB limit', 'file is larger than the 25 MB limit')).toEqual({ mb: '25' });
  });

  it('reads several slots', () => {
    expect(
      matchTemplate(
        'could not bind {host}:{port} — is ATLAS already running?',
        'could not bind 127.0.0.1:4317 — is ATLAS already running?',
      ),
    ).toEqual({ host: '127.0.0.1', port: '4317' });
    expect(
      matchTemplate("the feed's {name} could not be read: {reason}", "the feed's stops.txt could not be read: not a zip"),
    ).toEqual({ name: 'stops.txt', reason: 'not a zip' });
  });

  it('lets a value carry spaces and dots up to the next literal piece', () => {
    expect(matchTemplate('Nothing could be taken: {files}.', 'Nothing could be taken: notes.pdf, board.jpg.')).toEqual({
      files: 'notes.pdf, board.jpg',
    });
  });

  it('refuses a message with the wrong prefix or suffix', () => {
    expect(matchTemplate('rate limited; retry in {sec}s', 'too many attempts; retry in 30s')).toBeNull();
    expect(matchTemplate('rate limited; retry in {sec}s', 'rate limited; retry in 30')).toBeNull();
    expect(matchTemplate('file is larger than the {mb} MB limit', 'file is larger')).toBeNull();
  });

  it('refuses an empty slot value', () => {
    expect(matchTemplate('rate limited; retry in {sec}s', 'rate limited; retry ins')).toBeNull();
    expect(matchTemplate('could not bind {host}:{port} — is ATLAS already running?', 'could not bind :4317 — is ATLAS already running?')).toBeNull();
    expect(matchTemplate('file is larger than the {mb} MB limit', 'file is larger than the  MB limit')).toBeNull();
  });

  it('refuses two slots with no literal between them', () => {
    expect(matchTemplate('{a}{b}', 'xy')).toBeNull();
    expect(matchTemplate('x{a}{b}y', 'x12y')).toBeNull();
  });

  it('refuses a 5000-character message quickly', () => {
    const message = 'x'.repeat(5000);
    const started = performance.now();
    expect(matchTemplate('rate limited; retry in {sec}s', message)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('refuses a malformed template', () => {
    expect(matchTemplate('{sec', 'anything')).toBeNull();
    expect(matchTemplate('{a1}', 'anything')).toBeNull();
    expect(matchTemplate('{}', 'anything')).toBeNull();
  });

  it('treats a template with no slots as the whole sentence', () => {
    expect(matchTemplate('bad request', 'bad request')).toEqual({});
    expect(matchTemplate('bad request', 'bad requests')).toBeNull();
  });
});

describe('the template table', () => {
  it('has the same slot names in English and Turkish, letters only', () => {
    for (const [en, tr] of SERVER_TR_TEMPLATES) {
      const enNames = [...new Set(slotNames(en))].sort();
      const trNames = [...new Set(slotNames(tr))].sort();
      expect(enNames, en).toEqual(trNames);
      expect(enNames.length, en).toBeGreaterThan(0);
      for (const name of enNames) {
        expect(name, en).toMatch(/^[a-zA-Z]+$/);
      }
    }
  });

  it('matches a message built from each template and reads the values back', () => {
    for (const [en] of SERVER_TR_TEMPLATES) {
      const names = slotNames(en);
      const values: Record<string, string> = {};
      let message = en;
      names.forEach((name, i) => {
        const value = `VAL${i + 1}`;
        values[name] = value;
        message = message.split(`{${name}}`).join(value);
      });
      expect(matchTemplate(en, message), en).toEqual(values);
    }
  });
});

describe('serverText with templates', () => {
  afterEach(() => setLang('en'));

  it('leaves English mode exactly as it was', () => {
    setLang('en');
    expect(serverText('rate limited; retry in 30s')).toBe('rate limited; retry in 30s');
    expect(serverText('bad request')).toBe('bad request');
  });

  it('still translates a fixed sentence word for word', () => {
    setLang('tr');
    expect(serverText('bad request')).toBe('geçersiz istek');
  });

  it('translates a sentence built around a value', () => {
    setLang('tr');
    expect(serverText('rate limited; retry in 30s')).toBe('hız sınırına takıldın; 30 sn sonra tekrar dene');
    expect(serverText('could not bind 127.0.0.1:4317 — is ATLAS already running?')).toBe(
      '127.0.0.1:4317 adresine bağlanılamadı — ATLAS zaten çalışıyor mu?',
    );
    expect(serverText('file is larger than the 25 MB limit')).toBe('dosya 25 MB sınırından büyük');
  });

  it('leaves a message no template fits in English', () => {
    setLang('tr');
    expect(serverText('a sentence the core never wrote')).toBe('a sentence the core never wrote');
    expect(serverText('rate limited; retry in 30')).toBe('rate limited; retry in 30');
  });

  it('inserts a value containing {x} literally', () => {
    setLang('tr');
    expect(serverText('could not download the feed: {x}')).toBe('akış indirilemedi: {x}');
  });

  it('never re-reads an inserted value as another slot', () => {
    setLang('tr');
    expect(serverText('could not bind {port}:4317 — is ATLAS already running?')).toBe(
      '{port}:4317 adresine bağlanılamadı — ATLAS zaten çalışıyor mu?',
    );
  });

  // The sentences the core services build, constructed here the way each service constructs them.

  it('translates where the student stands on an idea (concepts.ts)', () => {
    setLang('tr');
    const code = 'MATH 101';
    expect(serverText(`Shown in ${code}.`)).toBe('MATH 101 dersinde daha önce gösterildi.');
    const topicTitle = 'Limits: continuity';
    expect(serverText(`You passed the check on “${topicTitle.split(/[:.]/)[0]}”.`)).toBe('“Limits” sınamasını geçtin.');
    const submittedAt = '2026-11-20T10:00:00Z';
    expect(serverText(`You answered a question that uses it well on ${submittedAt.slice(0, 10)}.`)).toBe(
      'Bunu kullanan bir soruyu 2026-11-20 tarihinde iyi yanıtladın.',
    );
  });

  it('translates the book definition label and the fallback check (concepts.ts)', () => {
    setLang('tr');
    const label = '2.4';
    expect(serverText(`Definition ${label}`)).toBe('Tanım 2.4');
    const name = 'derivative';
    expect(serverText(`Without looking, write the definition of ${name}. Then compare it with the one above.`)).toBe(
      'Bakmadan, derivative kavramının tanımını yaz. Sonra yukarıdakiyle karşılaştır.',
    );
  });

  it('translates a review task and its objective (mission.ts)', () => {
    setLang('tr');
    const label = 'Limits';
    expect(serverText(`Review: ${label}`)).toBe('Tekrar: Limits');
    expect(serverText(`Retrieve ${label} from memory without notes`)).toBe('Limits konusunu notlara bakmadan hafızandan getir');
  });

  it('translates the day summary and the planner why (planner.ts)', () => {
    setLang('tr');
    const tasks: number = 3;
    const total = 80;
    const capacity = 120;
    expect(serverText(`${tasks} outcome${tasks === 1 ? '' : 's'} for today (~${total} min of ${capacity}).`)).toBe(
      'Bugün için 3 hedef (~80 dk / 120 dk).',
    );
    const priority = 0.72;
    const top = ['an approaching exam', 'risk of forgetting'];
    expect(serverText(`Priority ${priority} — driven by ${top.join(' and ')}.`)).toBe(
      'Öncelik 0.72 — belirleyici etken: an approaching exam and risk of forgetting.',
    );
  });

  it('translates the stopped-task notice (scheduler.ts)', () => {
    setLang('tr');
    const label = 'Nightly sweep';
    expect(serverText(`${label} has stopped`)).toBe('Nightly sweep durdu');
    const failures = 3;
    const message = 'connection refused';
    const summary = `Failed ${failures} times in a row and has stopped. Last error: ${message}. It will not retry on its own.`;
    expect(serverText(`${summary} It will not run again until it is restarted.`)).toBe(
      'Failed 3 times in a row and has stopped. Last error: connection refused. It will not retry on its own. Yeniden başlatılana kadar bir daha çalışmayacak.',
    );
  });

  it('translates what the inbox says on its own initiative (notifications.ts)', () => {
    setLang('tr');
    const minutes = Math.max(1, Math.round(720_000 / 60_000));
    expect(serverText(`Starts in ${minutes} minutes.`)).toBe('12 dakika sonra başlıyor.');
    const due = 4;
    expect(serverText(`${due} reviews are due today`)).toBe('Bugün 4 tekrar bekliyor');
    const title = 'Calculus Midterm';
    const days = 3;
    expect(serverText(`${title} in ${days} days`)).toBe('Calculus Midterm için 3 gün kaldı');
  });

  it('translates what the catalogue read produced (discovery.ts)', () => {
    setLang('tr');
    const courses = 12;
    const note =
      `${courses} courses are listed for this programme. The catalogue says what the programme ` +
      'offers, not what you are taking — tick the ones that are yours.';
    expect(serverText(note)).toBe(
      'Bu program için 12 ders listeleniyor. Katalog, programın sunduğunu söyler; senin aldıklarını değil — sana ait olanları işaretle.',
    );
    const made: number = 2;
    const topics = 28;
    expect(serverText(`${made} course${made === 1 ? '' : 's'} added, ${topics} weekly topics between them.`)).toBe(
      '2 ders eklendi; toplam 28 haftalık konu.',
    );
  });

  it('translates what the progress screen says about what was earned (achievements.ts)', () => {
    setLang('tr');
    const earned = 5;
    expect(serverText(`${earned} earned. Every one marks something you can do rather than time you spent.`)).toBe(
      '5 tanesi kazanıldı. Her biri harcadığın zamanı değil, yapabildiğin bir şeyi işaret eder.',
    );
  });

  it('translates the joined verdict on a marked check (study.ts)', () => {
    setLang('tr');
    const full = 4;
    const outOf = 5;
    const pct = 80;
    const parts = [`${full} of ${outOf} fully right, ${pct}% overall.`, 'The next check will be a rung harder.'];
    expect(serverText(parts.join(' '))).toBe(
      '5 sorudan 4 tanesi tamamen doğru, genel %80. Bir sonraki sınama bir basamak daha zor olacak.',
    );
  });
});

describe('the day plan in Turkish', () => {
  afterEach(() => setLang('en'));

  it('translates the next-step cards (runway.ts)', () => {
    setLang('tr');
    expect(serverText('Start week 3 — Limits — one-sided')).toBe('3. haftaya başla — Limits — one-sided');
    expect(serverText('Finish the check — Limits')).toBe('Kontrolü bitir — Limits');
    expect(serverText('MATH 1071 · week 3')).toBe('MATH 1071 · 3. hafta');
    expect(serverText('Review 12 cards')).toBe('12 kartı tekrar et');
    expect(serverText('Review 1 card')).toBe('1 kartı tekrar et');
  });

  it('translates new learning and the repair steps (mission.ts, repair.ts)', () => {
    setLang('tr');
    expect(serverText('Learn: Limits')).toBe('Öğren: Limits');
    expect(serverText('Explain it back in your own words, then solve one problem unaided')).toBe('Kendi sözlerinle anlat, sonra bir problemi yardımsız çöz');
    expect(serverText('Diagnose: Limits')).toBe('Teşhis: Limits');
    expect(serverText('Mastery ≥ 0.7 with at least 4 pieces of evidence')).toBe('En az 4 kanıtla ustalık ≥ 0.7');
  });

  it('translates a summary of several sentences one by one', () => {
    setLang('tr');
    expect(serverSentences('3 outcomes for today (~80 min of 120). 1 carried over from earlier days.')).toBe(
      'Bugün için 3 hedef (~80 dk / 120 dk). 1 tanesi önceki günlerden devredildi.',
    );
    setLang('en');
    expect(serverSentences('3 outcomes for today (~80 min of 120).')).toBe('3 outcomes for today (~80 min of 120).');
  });
});

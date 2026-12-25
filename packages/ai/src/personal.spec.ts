/**
 * Personal details never reach a cloud model: taken out on this computer, by rules, before the
 * request is built; put back into the answer; and a model on this computer sees the text as it is.
 */

import { describe, it, expect } from 'vitest';
import { instant } from '@atlas/contracts';
import { scrubPersonal, restorePersonal, isTurkishId } from './personal.ts';
import { withoutKeys } from './providers/no-keys.ts';
import { Orchestrator } from './orchestrator.ts';
import { ProviderRegistry, type ModelEntry } from './registry.ts';
import { MockProvider } from './providers/mock.ts';
import { BudgetGovernor } from './budget.ts';

describe('taking personal details out', () => {
  it('replaces the name, e-mail, phone, ID number, IBAN and card, and leaves mathematics alone', () => {
    const text = [
      'Homework 3 — Ayşe Yılmaz Kara (ayse.kara@ogr.example.edu.tr), tel 0532 123 45 67, +44 20 7946 0958', // privacy-scan: allow (made-up test values)
      'TC 10000000146, IBAN TR33 0006 1005 1978 6457 8413 26, card 4111 1111 1111 1111', // privacy-scan: allow (made-up test values)
      'Ayse wrote: solve 12345678901 + 2 and x^2 - 5x + 6 = 0 for x in 3 4 5 6 7 8 9 10 11 12 13 14 15.', // privacy-scan: allow (made-up test values)
      'We can see demir oksit forms; Ayşe Kara is the student.',
    ].join('\n');
    const { text: out, back, replaced } = scrubPersonal(text, ['Ayşe Yılmaz Kara']);
    expect(out).not.toMatch(/Ayşe|Ayse|Kara|ayse\.kara|0532|7946|10000000146|TR33|4111/); // privacy-scan: allow (made-up test values)
    expect(out).toMatch(/\[PERSON_1\]/);
    expect(out).toMatch(/\[email\]/);
    expect(out.match(/\[phone\]/g)).toHaveLength(2);
    expect(out).toMatch(/\[id number\]/);
    expect(out).toMatch(/\[iban\]/);
    expect(out).toMatch(/\[card\]/);
    // Not an ID (fails the checksum), an equation, a list of numbers, everyday words: as written.
    expect(out).toMatch(/12345678901 \+ 2/);
    expect(out).toMatch(/x\^2 - 5x \+ 6 = 0/);
    expect(out).toMatch(/3 4 5 6 7 8 9 10 11 12 13 14 15/);
    expect(out).toMatch(/We can see demir oksit/);
    expect(replaced).toBeGreaterThan(6);
    // The answer gets the name back.
    expect(restorePersonal('Well done, [PERSON_1].', back)).toMatch(/Well done, Ay[sş]e/);
  });

  it('checks a Turkish ID number before taking it for one', () => {
    expect(isTurkishId('10000000146')).toBe(true); // privacy-scan: allow (made-up test values)
    expect(isTurkishId('10000000147')).toBe(false); // privacy-scan: allow (made-up test values)
    expect(isTurkishId('01234567890')).toBe(false);
  });

  it('a single name that is an everyday word is only taken out whole', () => {
    const { text } = scrubPersonal('Deniz: the sea is called deniz. Can we go?', ['Deniz']);
    expect(text).toBe('Deniz: the sea is called deniz. Can we go?');
    const { text: full } = scrubPersonal('Deniz Can wrote this. Can we go?', ['Deniz Can']);
    expect(full).toBe('[PERSON_1] wrote this. Can we go?');
  });
});

describe('names as Turkish papers write them', () => {
  it('finds the name in Turkish capitals, across a line break, with a case ending, and a surname first in capitals', () => {
    const text = [
      'ÖDEV 2 — ADI SOYADI: SELİN OKYANUSOĞLU', // privacy-scan: allow (made-up test name)
      'Hazırlayan: SELİN', // privacy-scan: allow (made-up test name)
      'OKYANUSOĞLU', // privacy-scan: allow (made-up test name)
      'OKYANUSOĞLU Selin, Selinin defteri, Selin’e not, Okyanusoglu’nun sorusu.', // privacy-scan: allow (made-up test name)
      'Bu zorlu bir soru: selinti hızı.',
    ].join('\n');
    const { text: out, back } = scrubPersonal(text, ['Selin Okyanusoğlu']); // privacy-scan: allow (made-up test name)
    expect(out.replace('selinti', '')).not.toMatch(/sel[iİı]n|okyanus/i);
    expect(out).toMatch(/Bu zorlu bir soru: selinti hızı\./);
    // One person, one stand-in, however it was written.
    expect([...back.keys()]).toEqual(['[PERSON_1]', '[PERSON_2]', '[PERSON_3]']);
    expect(out).toMatch(/\[PERSON_1\]\n/);
    expect(out).toMatch(/\[PERSON_2\]in defteri/);
  });

  it('takes a mobile number written in one run, and leaves an ordinary long number', () => {
    const { text: out } = scrubPersonal('GSM 05321234567, 905321234567; sonuç 15321234567 olur.'); // privacy-scan: allow (made-up test values)
    expect(out).toBe('GSM [phone], [phone]; sonuç 15321234567 olur.'); // privacy-scan: allow (made-up test values)
  });

  it('never takes Setup’s "Student" for a name', () => {
    const { text: out, replaced } = scrubPersonal('Every student and öğrenci keeps the Student’s notes.', ['Student', 'Öğrenci']);
    expect(out).toBe('Every student and öğrenci keeps the Student’s notes.');
    expect(replaced).toBe(0);
  });

  it('keeps one stand-in per name across the messages of a call', () => {
    const back = new Map<string, string>();
    const a = scrubPersonal('Surname: Okyanusoğlu', ['Selin Okyanusoğlu'], back); // privacy-scan: allow (made-up test name)
    const b = scrubPersonal('Hi Selin, and Okyanusoğlu again', ['Selin Okyanusoğlu'], back); // privacy-scan: allow (made-up test name)
    expect(a.text).toBe('Surname: [PERSON_1]');
    expect(b.text).toBe('Hi [PERSON_2], and [PERSON_1] again');
    expect(restorePersonal('Hi [PERSON_2] [PERSON_1]', back)).toBe('Hi Selin Okyanusoğlu'); // privacy-scan: allow (made-up test name)
  });
});

describe('names in any order, on a form, and terms that only look like names', () => {
  it('takes a name written surname first, with a comma, or over two lines of a form, everyday words or not', () => {
    for (const [text, name] of [
      ['Öğrenci: KAYA Ali', 'Ali Kaya'],
      ['Kaya, Ali', 'Ali Kaya'],
      ['Adı: Ali\nSoyadı: Kaya', 'Ali Kaya'],
      ['DEMİR Onur', 'Onur Demir'],
      ['ÖZTÜRK, Can', 'Can Öztürk'],
      ['YILMAZ Elif', 'Elif Yılmaz'],
      ['KAMİL ERTUĞRUL', 'Kâmil Ertuğrul'],
    ] as const) {
      const { text: out } = scrubPersonal(text, [name]);
      expect(out, text).not.toMatch(/kaya|ali\b|demir|onur|öztürk|can\b|yılmaz|elif|kamil|ertuğrul/i);
    }
    const back = new Map<string, string>();
    scrubPersonal('Ali Kaya', ['Ali Kaya'], back);
    expect(scrubPersonal('KAYA, Ali', ['Ali Kaya'], back).text).toBe('[PERSON_1]');
  });

  it('leaves terms, months and places that share a word with the name', () => {
    const cases = [
      ['Explain the Taylor series and the Taylor expansion of sin x.', 'Taylor Brooks'],
      ["Young's modulus and Henry's law", 'Henry Young'],
      ['Derin öğrenme nedir?', 'Derin Okyanusoğlu'], // privacy-scan: allow (made-up test name)
      ["Asya'nın en uzun nehri; Ege Bölgesi; Fırat ve Dicle.", 'Fırat Okyanusoğlu'], // privacy-scan: allow (made-up test name)
      ["Sınav 15 Eylül'de, ödev 12 Nisan'da.", 'Eylül Okyanusoğlu'], // privacy-scan: allow (made-up test name)
      ['Şemaya bakın.', 'Sema Okyanusoğlu'], // privacy-scan: allow (made-up test name)
    ] as const;
    for (const [text, name] of cases) expect(scrubPersonal(text, [name]).text, text).toBe(text);
    // Written more plainly than in the name, it is still the name.
    expect(scrubPersonal('Okyanusoglu wrote', ['Selin Okyanusoğlu']).text).toBe('[PERSON_1] wrote'); // privacy-scan: allow (made-up test name)
  });

  it('takes two of three names, as papers often write them', () => {
    for (const [text, name] of [
      ['Ödev 3 - Ali Kaya', 'Ali Rıza Kaya'],
      ['Adı: Ali\nSoyadı: Kaya', 'Ali Rıza Kaya'],
      ['M. Ali Yılmaz', 'Mehmet Ali Yılmaz'],
      ['Ayşe Demir', 'Ayşe Nur Demir'],
    ] as const) {
      expect(scrubPersonal(text, [name]).text, text).not.toMatch(/Ali|Kaya|Yılmaz|Ayşe|Demir/);
    }
  });

  it('leaves everyday words, eponyms and code that share a word with the name', () => {
    const cases = [
      ['Yıldırım nasıl oluşur? Kara cisim ışıması ve kara delik. Sen de dene. Sarı ışık.', 'Ayşe Yıldırım'],
      ["Stokes' theorem, Bayes' theorem, Newton's second law, the Newton–Raphson method.", 'Isaac Newton Stokes'],
      ['Taylor and Maclaurin Series; Lagrange multipliers; a Markov chain; a Turing machine.', 'Alan Turing Markov'],
      ['Cauchy sequence, Riemann sum, Lewis structure, Jordan form, Pearson correlation.', 'Pearson'],
      ["Fisher's exact test, the Golgi apparatus, Parkinson's disease, Arf değişmezi.", 'Arf Fisher'],
      ['if x:\n    pass\nelif x > 0:\n    pass', 'Elif'],
      ['Bu ilke önemli; ilkenin özü; gizemi çöz.', 'İlke Gizem'],
    ] as const;
    for (const [text, name] of cases) expect(scrubPersonal(text, [name]).text, text).toBe(text);
  });

  it('takes a card number only as cards print it, and leaves binaries and data lists', () => {
    expect(scrubPersonal('card 4111 1111 1111 1111 and 4111-1111-1111-1111 and 4111111111111111').text).toBe( // privacy-scan: allow (made-up test values)
      'card [card] and [card] and [card]',
    );
    for (const text of [
      'Convert 1001 1111 1111 1110 to hexadecimal',
      'Find the mean and median of: 9 1 6 4 9 6 2 7 2 5 3 6 7',
      'Data: 12 45 33 21 18 40 27 35',
      'Data: 245 312 18 27 33 41',
      'It costs +12 500 000 TL.',
      '2^46 = 70368744177664',
      'CE34 EXAM WILL COVER CHAPTERS 1 TO 4',
    ]) {
      expect(scrubPersonal(text).text, text).toBe(text);
    }
  });
});

describe('keys in what a host writes back', () => {
  it('are taken out, the provider’s own and anything key-shaped', () => {
    const said = withoutKeys('Incorrect API key provided: my-secret-key-123456. Also sk-or-v1-abcdef0123456789abcdef and Bearer xyz.abc', 'my-secret-key-123456'); // privacy-scan: allow (made-up test values)
    expect(said).not.toMatch(/my-secret|sk-or-v1-abc|xyz\.abc/);
    expect(said).toMatch(/\[key\]/);
  });
});

describe('at the call', () => {
  const NOW = instant('2026-09-03T09:00:00.000Z');
  const entry = (provider: string, local: boolean): ModelEntry => ({
    provider, model: 'm', roles: ['reasoning', 'light'], capabilities: ['text', 'structured'],
    contextTokens: 32_768, local, costInPerMTok: 0, costOutPerMTok: 0, enabled: true,
  });
  const ask = async (local: boolean) => {
    const registry = new ProviderRegistry(0);
    const model = new MockProvider({ id: local ? 'here' : 'cloud', local }).always({ kind: 'reply', text: 'Hello [PERSON_1].' });
    registry.register(model).addModels(entry(model.id, local));
    const ai = new Orchestrator({ registry, now: () => NOW, budget: new BudgetGovernor({ monthlyUsd: 10, dailyUsd: 1 }), personalNames: () => ['Selin Okyanusoğlu'] });
    const said = await ai.text('explain_concept', [{ role: 'user', content: 'I am Selin Okyanusoğlu, selin@example.com. Explain limits.' }], {
      requires: [], sensitivity: ['coursework', 'student_response'],
    });
    return { sent: model.calls[0]?.messages.map((m) => m.content).join('\n') ?? '', said: said.ok ? said.value.text : '' };
  };

  it('sends a cloud model nothing personal, and the answer gets the name back', async () => {
    const { sent, said } = await ask(false);
    expect(sent).not.toMatch(/Selin|Okyanuso|selin@/);
    expect(sent).toMatch(/Explain limits/);
    expect(said).toBe('Hello Selin Okyanusoğlu.');
  });

  it('gives a model on this computer the text as it is', async () => {
    const { sent } = await ask(true);
    expect(sent).toMatch(/Selin Okyanusoğlu, selin@example\.com/);
  });
});

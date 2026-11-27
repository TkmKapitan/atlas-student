/**
 * Tests for the decision that has to be willing to say "I don't know".
 *
 * A router that always answers is worse than one that asks, because a document filed against the
 * wrong course does not look like a mistake — it looks like a course that has quietly acquired
 * somebody else's exam weights. So most of these check that it *refuses* to decide.
 */

import { describe, it, expect } from 'vitest';
import { CONFIDENT_SCORE, fold, routeToCourse, type CourseCandidate } from './routing.ts';

const calculus: CourseCandidate = {
  id: 'c1',
  code: 'MAT 1001',
  title: 'Matematik I',
  topics: ['Limit ve Süreklilik', 'Türev', 'İntegral', 'Diziler ve Seriler'],
};

const physics: CourseCandidate = {
  id: 'c2',
  code: 'PHY 1101',
  title: 'Fizik I',
  topics: ['Vektörler', 'Newton Yasaları', 'İş ve Enerji'],
};

const algorithms: CourseCandidate = {
  id: 'c3',
  code: 'CME 1211',
  title: 'Algoritma ve Programlama I',
  topics: ['Döngüler', 'Diziler', 'Özyineleme'],
};

const all = [calculus, physics, algorithms];

describe('folding', () => {
  it('treats the Turkish dotted and dotless i as the same letter', () => {
    expect(fold('İNTEGRAL')).toBe('integral');
    expect(fold('İntegral')).toBe('integral');
    expect(fold('integral')).toBe('integral');
    expect(fold('IŞIK')).toBe('isik');
  });
});

describe('the course code', () => {
  it('is enough on its own', () => {
    const routing = routeToCourse(all, 'MAT 1001 Vize sınavı 15 Kasım Cuma saat 13:30');
    expect(routing.verdict).toBe('confident');
    expect(routing.best?.courseId).toBe('c1');
    expect(routing.best?.score).toBeGreaterThanOrEqual(CONFIDENT_SCORE);
  });

  it('matches the spellings a document actually uses', () => {
    for (const text of ['CME1211 ödev', 'ders: CME-1211', '(CME 1211)', 'kod CME_1211 için']) {
      expect(routeToCourse(all, text).best?.courseId, text).toBe('c3');
    }
  });

  it('does not match a longer number that merely starts the same', () => {
    // `MAT 10011` is not `MAT 1001`, and a room number is not a course code.
    expect(routeToCourse(all, 'MAT 10011 salonunda').best).toBeNull();
  });

  it('is not fooled by a code belonging to a course ATLAS does not have', () => {
    expect(routeToCourse(all, 'ELE 2020 dersi hakkında').best).toBeNull();
  });
});

describe('titles and topics', () => {
  it('files a handout that names topics but never the course', () => {
    const handout = 'Bu haftaki konular: Limit ve Süreklilik, ardından Türev ve İntegral işlenecek.';
    const routing = routeToCourse(all, handout);
    expect(routing.best?.courseId).toBe('c1');
    expect(routing.best?.why.join(' ')).toContain('weekly topics');
  });

  it('asks rather than deciding on topics alone', () => {
    // Three topics is real evidence and still not proof; a document can quote another course.
    const routing = routeToCourse(all, 'Limit ve Süreklilik, Türev, İntegral');
    expect(routing.verdict).toBe('ambiguous');
    expect(routing.best?.courseId).toBe('c1');
  });

  it('ignores title words that half the courses share', () => {
    const shared: CourseCandidate[] = [
      { id: 'a', code: null, title: 'Genel Kimya I', topics: [] },
      { id: 'b', code: null, title: 'Genel Kimya II', topics: [] },
    ];
    // "Genel" and "Kimya" are in both, so neither is evidence for either.
    expect(routeToCourse(shared, 'Genel Kimya dersi duyurusu').verdict).not.toBe('confident');
  });
});

describe('refusing to guess', () => {
  it('says unknown when nothing in the text names anything it knows', () => {
    const routing = routeToCourse(all, 'Yarın kütüphane 22:00 yerine 18:00 kapanacaktır.');
    expect(routing.verdict).toBe('unknown');
    expect(routing.best).toBeNull();
    expect(routing.ranked).toEqual([]);
  });

  it('says unknown when there are no courses at all', () => {
    expect(routeToCourse([], 'MAT 1001').verdict).toBe('unknown');
  });

  it('asks when two courses match about equally', () => {
    const twins: CourseCandidate[] = [
      { id: 'p1', code: 'PHY 1101', title: 'Fizik I', topics: ['Newton Yasaları'] },
      { id: 'p2', code: 'PHY 1102', title: 'Fizik II', topics: ['Newton Yasaları'] },
    ];
    const routing = routeToCourse(twins, 'Newton Yasaları tekrar edilecektir.');
    expect(routing.verdict).toBe('ambiguous');
    expect(routing.ranked.length).toBe(2);
    expect(routing.reason).toContain('equally');
  });

  it('still decides when one of two similar courses is actually named', () => {
    const twins: CourseCandidate[] = [
      { id: 'p1', code: 'PHY 1101', title: 'Fizik I', topics: ['Newton Yasaları'] },
      { id: 'p2', code: 'PHY 1102', title: 'Fizik II', topics: ['Newton Yasaları'] },
    ];
    const routing = routeToCourse(twins, 'PHY 1102 final sınavı — Newton Yasaları dahil');
    expect(routing.verdict).toBe('confident');
    expect(routing.best?.courseId).toBe('p2');
  });
});

describe('determinism', () => {
  it('gives the same answer twice, and orders ties by id', () => {
    const text = 'MAT 1001 ve CME 1211 birlikte anılıyor';
    const first = routeToCourse(all, text);
    const second = routeToCourse(all, text);
    expect(first).toEqual(second);
    expect(first.ranked.map((r) => r.courseId)).toEqual(['c1', 'c3']);
  });

  it('explains itself in words a person can check', () => {
    const routing = routeToCourse(all, 'MAT 1001 — Türev konusu');
    expect(routing.best?.why[0]).toContain('MAT 1001');
  });
});

import { describe, it, expect } from 'vitest';
import { classifyCapture, findExamDates } from './capture-kind.ts';

const ANNOUNCEMENT = [
  'MAT2051 Analysis I — Quiz dates',
  '1st Quiz: 11.10.2030 11:15-11:55',
  '2nd Quiz: 08.11.2030 11:15-11:55',
  '3rd Quiz: 06.12.2030 11:15-11:55',
  '4th Quiz: 20.12.2030 11:15-11:55',
].join('\n');

describe('what a photographed page is', () => {
  it('knows an announcement by its exam words and dates', () => {
    expect(classifyCapture(ANNOUNCEMENT)).toBe('announcement');
  });

  it('knows a timetable by its days and clock times', () => {
    const text = 'Pazartesi Salı Çarşamba Perşembe Cuma\n08:30 10:10\n10:20 12:00\n13:00 14:40\n14:50 16:30\nMAT 2051';
    expect(classifyCapture(text)).toBe('timetable');
  });

  it('knows an exam paper by its numbered questions and marks', () => {
    expect(classifyCapture('Name Surname:\nQuestion 1 (20 points) Show that S has a supremum.')).toBe('exam_paper');
  });

  it('calls everything else notes, and an empty page other', () => {
    expect(classifyCapture('Def. A set S is bounded above if there is b with s ≤ b for all s in S.')).toBe('notes');
    expect(classifyCapture('  ')).toBe('other');
  });
});

describe('exam dates on a page', () => {
  it('reads every quiz off an announcement, with its time and its number', () => {
    const dates = findExamDates(ANNOUNCEMENT, 2030);
    expect(dates.map((d) => [d.date, d.minute, d.label])).toEqual([
      ['2030-10-11', 11 * 60 + 15, 'Quiz 1'],
      ['2030-11-08', 11 * 60 + 15, 'Quiz 2'],
      ['2030-12-06', 11 * 60 + 15, 'Quiz 3'],
      ['2030-12-20', 11 * 60 + 15, 'Quiz 4'],
    ]);
    expect(dates[0]!.kind).toBe('quiz');
  });

  it('reads a board that writes the month as a word, using the line above for the exam word', () => {
    const dates = findExamDates('Quiz: 12 Nov (week 9)\n20 Dec (week 14)', 2030);
    expect(dates.map((d) => d.date)).toEqual(['2030-11-12', '2030-12-20']);
  });

  it('reads Turkish', () => {
    const dates = findExamDates('Vize sınavı 22 Kasım 2030 saat 13.30', 2030);
    expect(dates).toHaveLength(1);
    expect(dates[0]).toMatchObject({ date: '2030-11-22', kind: 'midterm', minute: 13 * 60 + 30 });
  });

  it('does not call a date an exam date without an exam word', () => {
    expect(findExamDates('Cantor published this on 07.12.1874', 2030)).toEqual([]);
  });

  it('does not read a time or a time range as a date', () => {
    expect(findExamDates('Quiz at 09.40-10.20 in Z-12', 2030)).toEqual([]);
    expect(findExamDates('Quiz 09.10-10.00', 2030)).toEqual([]);
  });
});

describe('pass 8: a page built to make the date reader backtrack', () => {
  it('reads it at once, and still finds a real date', () => {
    const t = performance.now();
    findExamDates(`quiz ${'¨'.repeat(190_000)}`, 2030);
    findExamDates(`quiz ${'1.1 '.repeat(50_000)}`, 2030);
    findExamDates(`midterm ${'12 oct '.repeat(30_000)}`, 2030);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(findExamDates('Midterm 1: 03.11.2030 13:00', 2030).length).toBeGreaterThan(0);
  });
});

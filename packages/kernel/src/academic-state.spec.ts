import { describe, it, expect } from 'vitest';
import { calendarDate, type CalendarDate } from '@atlas/contracts';
import {
  computeAcademicState,
  weekRange,
  lostWeeks,
  type TermWindow,
  type TopicProgress,
} from './academic-state.ts';

const TERM: TermWindow = {
  startsOn: calendarDate('2026-09-21'),
  endsOn: calendarDate('2027-01-15'),
  week1StartsOn: calendarDate('2026-09-21'), // a Monday
};

const d = (s: string): CalendarDate => calendarDate(s);

/** Topics for weeks 1..n; `mastered` says how many leading weeks are at threshold. */
function topics(n: number, mastered: number): TopicProgress[] {
  return Array.from({ length: n }, (_, i) => ({
    topicId: `t${i + 1}`,
    weekNo: i + 1,
    composite: i + 1 <= mastered ? 0.8 : 0.1,
    hasEvidence: i + 1 <= mastered,
  }));
}

describe('week arithmetic', () => {
  it('anchors week 1 on the term start', () => {
    expect(weekRange(TERM, 1)).toEqual({ start: '2026-09-21', end: '2026-09-27' });
    expect(weekRange(TERM, 4)).toEqual({ start: '2026-10-12', end: '2026-10-18' });
  });

  it('counts the current week from the anchor', () => {
    const cases: [string, number][] = [
      ['2026-09-21', 1], // first day
      ['2026-09-27', 1], // last day of week 1
      ['2026-09-28', 2], // first day of week 2
      ['2026-10-19', 5],
    ];
    for (const [day, week] of cases) {
      const s = computeAcademicState(TERM, d(day), topics(14, 0));
      expect(s.currentWeek, `on ${day}`).toBe(week);
    }
  });

  it('reports week 0 and unknown status before the term starts', () => {
    const s = computeAcademicState(TERM, d('2026-09-01'), topics(14, 0));
    expect(s.currentWeek).toBe(0);
    expect(s.status).toBe('unknown');
    expect(s.rationale.summary).toMatch(/has not started/);
  });
});

describe('holiday handling', () => {
  const break2Weeks = [{ start: d('2026-10-19'), end: d('2026-11-01') }]; // weeks 5 and 6 entirely

  it('does not advance the expected week through a full break', () => {
    // Without this, a diligent student is reported "behind" on material nobody has taught.
    const withoutHoliday = computeAcademicState(TERM, d('2026-11-09'), topics(14, 0));
    const withHoliday = computeAcademicState(TERM, d('2026-11-09'), topics(14, 0), break2Weeks);
    expect(withoutHoliday.currentWeek).toBe(8);
    expect(withHoliday.currentWeek).toBe(6);
  });

  it('ignores a single public holiday — one day does not pause a syllabus', () => {
    const oneDay = [{ start: d('2026-10-29'), end: d('2026-10-29') }];
    const s = computeAcademicState(TERM, d('2026-11-09'), topics(14, 0), oneDay);
    expect(s.currentWeek).toBe(8);
  });

  it('counts only weeks a break covers completely', () => {
    expect(lostWeeks(TERM, 10, break2Weeks)).toBe(2);
    expect(lostWeeks(TERM, 4, break2Weeks)).toBe(0); // break has not happened yet
    expect(lostWeeks(TERM, 10, [{ start: d('2026-10-21'), end: d('2026-10-23') }])).toBe(0);
  });
});

describe('progress and status', () => {
  it('is on track when demonstrated progress matches the week', () => {
    const s = computeAcademicState(TERM, d('2026-10-19'), topics(14, 5));
    expect(s.currentWeek).toBe(5);
    expect(s.actualProgressWeek).toBe(5);
    expect(s.deltaWeeks).toBe(0);
    expect(s.status).toBe('on_track');
  });

  it('classifies the whole delta range', () => {
    const cases: [number, string][] = [
      [6, 'ahead'],
      [5, 'on_track'],
      [4, 'slightly_behind'],
      [3, 'behind'],
      [1, 'critical'],
    ];
    for (const [mastered, status] of cases) {
      const s = computeAcademicState(TERM, d('2026-10-19'), topics(14, mastered));
      expect(s.status, `mastered through week ${mastered}`).toBe(status);
    }
  });

  it('reproduces the worked example from the spec', () => {
    // ACADEMIC WEEK = 5, STUDENT KNOWLEDGE = week 3 equivalent, STATUS = BEHIND
    const s = computeAcademicState(TERM, d('2026-10-19'), topics(14, 3));
    expect(s.currentWeek).toBe(5);
    expect(s.actualProgressWeek).toBe(3);
    expect(s.deltaWeeks).toBe(-2);
    expect(s.status).toBe('behind');
  });

  it('will not credit a partially completed week', () => {
    // Overstating progress suppresses exactly the catch-up work that is needed.
    const partial: TopicProgress[] = [
      { topicId: 'a', weekNo: 1, composite: 0.9, hasEvidence: true },
      { topicId: 'b', weekNo: 2, composite: 0.9, hasEvidence: true },
      { topicId: 'c', weekNo: 2, composite: 0.2, hasEvidence: true }, // same week, not done
      { topicId: 'e', weekNo: 3, composite: 0.95, hasEvidence: true },
    ];
    const s = computeAcademicState(TERM, d('2026-10-05'), partial);
    expect(s.actualProgressWeek).toBe(1); // not 3 — week 2 is incomplete and blocks the run
  });

  it('lists past-week topics still below threshold as the catch-up set', () => {
    const s = computeAcademicState(TERM, d('2026-10-19'), topics(14, 2));
    expect(s.expectedTopicIds).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(s.unmetTopicIds).toEqual(['t3', 't4', 't5']);
  });

  it('reports coverage separately from mastery', () => {
    // A topic with no evidence at all is different from a topic measured at zero.
    const mixed: TopicProgress[] = [
      { topicId: 'a', weekNo: 1, composite: 0.9, hasEvidence: true },
      { topicId: 'b', weekNo: 2, composite: 0.0, hasEvidence: false },
      { topicId: 'c', weekNo: 3, composite: 0.0, hasEvidence: false },
      { topicId: 'd', weekNo: 4, composite: 0.0, hasEvidence: false },
    ];
    const s = computeAcademicState(TERM, d('2026-10-12'), mixed);
    expect(s.coverage).toBeCloseTo(0.25, 6);
    expect(s.rationale.summary).toMatch(/25% of expected topics have any evidence/);
  });
});

describe('term boundaries', () => {
  it('reports weeks remaining', () => {
    const s = computeAcademicState(TERM, d('2026-10-19'), topics(14, 5));
    expect(s.weeksRemaining).toBeGreaterThan(0);
    expect(s.inTerm).toBe(true);
  });

  it('handles a term with no syllabus topics at all', () => {
    // §59: "no syllabus" must not crash the engine that drives the whole planner.
    const s = computeAcademicState(TERM, d('2026-10-19'), []);
    expect(s.currentWeek).toBe(5);
    expect(s.actualProgressWeek).toBe(0);
    expect(s.expectedTopicIds).toEqual([]);
    expect(s.coverage).toBe(1);
    expect(s.status).toBe('critical');
  });

  it('handles topics with no assigned week', () => {
    const unscheduled: TopicProgress[] = [
      { topicId: 'x', weekNo: null, composite: 0.5, hasEvidence: true },
    ];
    const s = computeAcademicState(TERM, d('2026-10-19'), unscheduled);
    expect(s.expectedTopicIds).toEqual([]);
    expect(s.actualProgressWeek).toBe(0);
  });
});

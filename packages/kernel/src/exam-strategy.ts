/**
 * Exam strategy: where the minutes went on a timed paper, and what to do differently on the real
 * one.
 *
 * A score says what was known; the clock says how it was spent. Every question gets a budget —
 * its share of the time, by its points — and is judged against it: quick and right, on time,
 * slow, stuck (well over budget and still lost), or left blank. From that come the few rules that
 * win marks without knowing anything more: start with the kind of question that was quick and
 * right, give up on a question at one and a half times its budget and come back, keep time for the
 * end.
 */

export interface StrategyQuestion {
  readonly ord: number;
  readonly points: number;
  readonly minutes: number;
  /** The question's own estimate, used when the paper had no time limit. */
  readonly estMinutes: number;
  /** Share of the points earned, or null when not marked. */
  readonly pct: number | null;
  readonly answered: boolean;
}

export type QuestionPace = 'quick' | 'on_time' | 'slow' | 'stuck' | 'blank';

export interface ExamStrategy {
  readonly perQuestion: readonly (StrategyQuestion & { readonly budgetMin: number; readonly pace: QuestionPace })[];
  /** Minutes per point on this paper, when it had a time limit. */
  readonly minutesPerPoint: number | null;
  readonly advice: readonly string[];
  /** The order to take a paper like this in: quick and sure first. */
  readonly order: readonly number[];
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

export function examStrategy(questions: readonly StrategyQuestion[], allowedMin: number): ExamStrategy {
  const totalPoints = questions.reduce((s, q) => s + q.points, 0);
  const minutesPerPoint = allowedMin > 0 && totalPoints > 0 ? allowedMin / totalPoints : null;

  const perQuestion = questions.map((q) => {
    const budgetMin = round1(minutesPerPoint !== null ? q.points * minutesPerPoint : q.estMinutes);
    const pct = q.pct ?? 0;
    const pace: QuestionPace = !q.answered
      ? 'blank'
      : q.minutes > 1.5 * budgetMin && pct < 0.5
        ? 'stuck'
        : q.minutes > 1.25 * budgetMin
          ? 'slow'
          : q.minutes < 0.6 * budgetMin && pct >= 0.7
            ? 'quick'
            : 'on_time';
    return { ...q, minutes: round1(q.minutes), budgetMin, pace };
  });

  const advice: string[] = [];
  if (minutesPerPoint !== null) {
    advice.push(`This paper gives ${round1(minutesPerPoint)} minutes a point — a 10-point question gets ${round1(10 * minutesPerPoint)} minutes.`);
  }
  for (const q of perQuestion.filter((x) => x.pace === 'stuck')) {
    advice.push(`Question ${q.ord}: ${q.minutes} minutes on a ${q.points}-point question (budget ${q.budgetMin}) and still lost. In the exam, at ${round1(q.budgetMin * 1.5)} minutes mark it, move on, and come back at the end.`);
  }
  const used = perQuestion.reduce((s, q) => s + q.minutes, 0);
  if (allowedMin > 0 && used > allowedMin * 1.02) advice.push(`You used ${round1(used)} of ${allowedMin} minutes.`);
  let blanksAtEnd = 0;
  for (let i = perQuestion.length - 1; i >= 0 && perQuestion[i]!.pace === 'blank'; i--) blanksAtEnd++;
  if (blanksAtEnd > 0) {
    advice.push(`${blanksAtEnd} question${blanksAtEnd === 1 ? '' : 's'} at the end went blank — the clock, not the knowledge. Take the quick ones first and keep the last minutes for the rest.`);
  }
  const quick = perQuestion.filter((q) => q.pace === 'quick');
  if (quick.length > 0) advice.push(`Your quickest marks: question${quick.length === 1 ? '' : 's'} ${quick.map((q) => q.ord).join(', ')}. Start with questions like ${quick.length === 1 ? 'that' : 'those'}.`);
  if (advice.length <= (minutesPerPoint !== null ? 1 : 0)) advice.push('Your time was spread sensibly across the paper.');

  const rank: Record<QuestionPace, number> = { quick: 0, on_time: 1, slow: 2, stuck: 3, blank: 4 };
  const order = [...perQuestion]
    .sort((a, b) => rank[a.pace] - rank[b.pace] || b.points / Math.max(0.5, b.budgetMin) - a.points / Math.max(0.5, a.budgetMin) || a.ord - b.ord)
    .map((q) => q.ord);

  return { perQuestion, minutesPerPoint: minutesPerPoint === null ? null : round1(minutesPerPoint), advice, order };
}

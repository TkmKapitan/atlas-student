/**
 * The time guard: a Pomodoro turned the right way round.
 *
 * A Pomodoro counts down to a break whatever the work is doing, and so makes the clock the goal.
 * The design aims at the opposite: progress measured by what is learned, but no hour lost to a
 * page that is not moving, and no two hours straight with the head long gone.
 *
 * So nothing here counts down and nothing ends a session. It watches two things and says one
 * line when either goes wrong:
 * - **The block.** After `blockMinutes` of work without a break (25 or 50, the student's choice),
 *   a short break is suggested — taken or not, as they decide. A break is the one countdown, so
 *   that it ends.
 * - **The budget.** What the session's work was planned to take, scaled by how long things
 *   really take this student. Past a quarter over, it asks whether something is stuck: the tutor,
 *   another way in, or leave it for the plan to take back.
 *
 * Pure arithmetic; the screen hands in the minutes.
 *
 * **The visible timer** (`countdown`) is for those who ask for one, and it is a fence, not a
 * score. Parkinson's law — work expands to fill the time available for it — is why an open-ended
 * evening of study turns into three hours on one page. So the timer shows two things counting
 * down: the block (25 or 50 minutes, then a break) and the box, which is the plan for the session
 * at the student's own pace, so the work has an edge to finish against. Neither ends anything,
 * and neither is ever added up into a result: what a session achieved is the outcomes it finished.
 * In a classroom study, students given fixed breaks finished the same tasks as students who chose
 * their own breaks, in less time and with less fatigue (Biwer et al. 2023) — which is what a fence
 * is for.
 */

export interface TimeGuardInput {
  /** Minutes since the session began. */
  readonly elapsedMinutes: number;
  /** Minutes of work since the last break ended (or since the start). */
  readonly sinceBreakMinutes: number;
  /** 25, 50, or 0 for no block reminders. */
  readonly blockMinutes: number;
  /** Planned minutes for what the session is for, before pace. */
  readonly plannedMinutes: number;
  /** How long things take this student against plan (1 = as planned). */
  readonly pace: number;
  /** Minutes the student asked for when they last chose to keep going; the reminder waits that long. */
  readonly snoozedUntilMinutes?: number;
  /** How long the suggested break is; five unless said otherwise. */
  readonly breakMinutes?: number;
}

export type TimeGuardState =
  | { readonly kind: 'fine'; readonly budgetMinutes: number; readonly line: string }
  | { readonly kind: 'break'; readonly budgetMinutes: number; readonly line: string }
  | { readonly kind: 'over'; readonly budgetMinutes: number; readonly line: string };

/** A quarter over the budget is worth a question; less is ordinary variation. */
export const OVER_BUDGET = 1.25;

export function timeGuard(input: TimeGuardInput): TimeGuardState {
  const pace = Number.isFinite(input.pace) && input.pace > 0 ? Math.min(3, Math.max(0.5, input.pace)) : 1;
  const budget = Math.max(5, Math.round(Math.max(0, input.plannedMinutes) * pace));
  const elapsed = Math.max(0, input.elapsedMinutes);
  const since = Math.max(0, input.sinceBreakMinutes);
  const snoozed = input.snoozedUntilMinutes !== undefined && elapsed < input.snoozedUntilMinutes;

  if (!snoozed && input.blockMinutes > 0 && since >= input.blockMinutes) {
    return {
      kind: 'break',
      budgetMinutes: budget,
      line: `${Math.round(since)} minutes without a break. ${breakFor(input.blockMinutes, input.breakMinutes)} minutes away from the screen now keeps the next block sharp.`,
    };
  }
  if (!snoozed && elapsed >= budget * OVER_BUDGET) {
    return {
      kind: 'over',
      budgetMinutes: budget,
      line:
        `Planned for about ${budget} minutes at your pace, now at ${Math.round(elapsed)}. If something is stuck, ` +
        'ask the tutor or try another way in; or leave it, and the plan takes it back.',
    };
  }
  const left = budget - elapsed;
  return {
    kind: 'fine',
    budgetMinutes: budget,
    line: left > 0 ? `About ${Math.round(left)} of ${budget} planned minutes left at your pace.` : `Around the ${budget} planned minutes.`,
  };
}

/** The break that goes with a block: five after 25 minutes, ten after 50. */
export function breakFor(blockMinutes: number, asked?: number): number {
  if (asked !== undefined && Number.isFinite(asked) && asked >= 1) return Math.min(30, Math.round(asked));
  return blockMinutes >= 50 ? 10 : 5;
}

export interface CountdownInput {
  /** Seconds since the session began. */
  readonly elapsedSeconds: number;
  /** Seconds of work since the last break ended (or since the start). */
  readonly sinceBreakSeconds: number;
  /** 25, 50, or 0 for no blocks. */
  readonly blockMinutes: number;
  /** The box: the session's plan at the student's pace (`TimeGuardState.budgetMinutes`). */
  readonly budgetMinutes: number;
}

export interface Countdown {
  /** Seconds left in this block, never below zero (a block ends in a suggested break, not a debt); null with no blocks. */
  readonly blockLeft: number | null;
  /** Seconds left in the box; below zero once past it, so the screen can say by how much. */
  readonly boxLeft: number;
}

/** What the visible timer shows. Nothing here is a measure of the session; see the header. */
export function countdown(input: CountdownInput): Countdown {
  const whole = (n: number) => (Number.isFinite(n) ? Math.floor(n) : 0);
  const elapsed = Math.max(0, whole(input.elapsedSeconds));
  const since = Math.max(0, whole(input.sinceBreakSeconds));
  const box = Math.max(5, whole(input.budgetMinutes)) * 60;
  return {
    blockLeft: input.blockMinutes > 0 ? Math.max(0, whole(input.blockMinutes) * 60 - since) : null,
    boxLeft: box - elapsed,
  };
}

/** Seconds as a clock face: "18:42", "1:02:05"; past zero, "+3:10". */
export function clockFace(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.round(seconds) : 0;
  const a = Math.abs(s);
  const h = Math.floor(a / 3600);
  const m = Math.floor((a % 3600) / 60);
  const sec = a % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  const face = h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
  return s < 0 ? `+${face}` : face;
}

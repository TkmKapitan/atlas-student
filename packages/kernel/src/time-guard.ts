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
      line: `${Math.round(since)} minutes without a break. Five minutes away from the screen now keeps the next block sharp.`,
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

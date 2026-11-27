/**
 * Migration 004 — answers survive the exam.
 *
 * A paper is answered over ninety minutes and marked at the end. Until now there was nowhere to
 * put an answer in between: `exam_session_question` held the slot and `attempt` held the graded
 * result, so a closed laptop at question seven lost seven answers.
 *
 * The answer therefore lands on the session row as it is given, and only becomes an `attempt`
 * when the paper is submitted and marked. That separation matters beyond crash safety: an
 * `attempt` is evidence, and evidence must not reach the mastery model until somebody has
 * decided whether the answer was right.
 */

export const MIGRATION_004 = {
  version: 4,
  name: 'exam_answers',
  sql: /* sql */ `
ALTER TABLE exam_session_question ADD COLUMN response_text TEXT;
ALTER TABLE exam_session_question ADD COLUMN response_option_id TEXT;
ALTER TABLE exam_session_question ADD COLUMN answered_at TEXT;

-- What the marker decided, and who the marker was. Kept alongside the answer so an ungraded
-- question is distinguishable from one graded at zero -- the difference between "you got this
-- wrong" and "nobody has marked this yet", which a predicted grade must not blur.
ALTER TABLE exam_session_question ADD COLUMN score REAL;
ALTER TABLE exam_session_question ADD COLUMN graded_by TEXT;
ALTER TABLE exam_session_question ADD COLUMN grader_note TEXT;

CREATE INDEX ix_exam_question_session ON exam_session_question (exam_session_id, ord);
`,
} as const;

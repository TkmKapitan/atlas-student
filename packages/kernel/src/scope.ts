/**
 * What the course has not reached yet.
 *
 * A question written for week 1 of a calculus course (say "functions and their graphs") can still
 * ask for the derivative of eˣ from the definition when derivatives are week 4: the topic label
 * says "exponential", and a model goes where that word usually leads. Telling the model the week
 * plan is the first guard; this is the second, the one that does not depend on the model having
 * listened: the headline concepts of the weeks still to come, so a question that uses one is
 * turned away.
 *
 * A week's headline is its title up to the colon — "The derivative: slopes of curves, rules of
 * differentiation…" heads with "derivative", not with "slope" or "rule", which a week-1 question
 * may well say.
 * Only words the taught weeks never use count, and words too general to mean a later week are left out.
 */

import { lessonWords } from './lessons.ts';

export interface WeekTitle {
  readonly weekNo: number;
  readonly title: string;
}

/** Words any mathematics question may use, whatever week it is: they say nothing about the syllabus. */
const GENERAL = new Set([
  'value', 'change', 'rate', 'line', 'rule', 'mean', 'area', 'form', 'sum', 'curve', 'number', 'function',
  'order', 'ordinary', 'linear', 'set', 'real', 'variable', 'point', 'graph', 'equation', 'expression', 'term',
  'step', 'result', 'time', 'solving', 'solve', 'between', 'finding', 'find', 'show', 'prove', 'given', 'write',
  'system', 'space', 'element', 'matrix', 'vector', 'data', 'model', 'case', 'part', 'type', 'kind', 'rest',
  'test', 'algorithm', 'program', 'statement', 'structure', 'structures', 'operation', 'operations',
  'theorem', 'rational', 'irrational', 'integer', 'natural', 'prime', 'polynomial', 'root', 'domain', 'range',
  'interval', 'bound', 'bounded', 'positive', 'negative', 'factor', 'higher', 'lower', 'basic',
]);

/**
 * The headline of a week's title: before the colon when it has one ("Derivative of a function: tangent
 * line, …" is about derivatives), the whole title when it is a list ("Integrating factors…, Bernoulli
 * equations" names both).
 */
function headline(title: string): string {
  return title.split(':')[0] ?? title;
}

/**
 * The headline concepts of weeks after `current`, each with the first week it appears in — only
 * words no taught week uses anywhere in its title. `shared` are words every week of the course
 * carries ("differential", "equation" in a differential-equations course).
 */
export function notYetTaught(weeks: readonly WeekTitle[], current: number, shared: ReadonlySet<string> = new Set()): Map<string, number> {
  const taught = new Set(weeks.filter((w) => w.weekNo <= current).flatMap((w) => lessonWords(w.title)));
  const out = new Map<string, number>();
  for (const week of [...weeks].filter((w) => w.weekNo > current).sort((a, b) => a.weekNo - b.weekNo)) {
    for (const word of lessonWords(headline(week.title))) {
      if (word.length < 4 || taught.has(word) || shared.has(word) || GENERAL.has(word) || out.has(word)) continue;
      out.set(word, week.weekNo);
    }
  }
  return out;
}

/** The first not-yet-taught concept a text uses, or null. */
export function usesLaterWeek(text: string, notYet: ReadonlyMap<string, number>): { word: string; weekNo: number } | null {
  for (const word of lessonWords(text)) {
    const weekNo = notYet.get(word);
    if (weekNo !== undefined) return { word, weekNo };
  }
  return null;
}

/** The later weeks' headlines, for telling a model what not to use. */
export function laterHeadlines(weeks: readonly WeekTitle[], current: number, max = 8): string[] {
  return [...weeks]
    .filter((w) => w.weekNo > current)
    .sort((a, b) => a.weekNo - b.weekNo)
    .map((w) => `week ${w.weekNo}: ${headline(w.title).trim().slice(0, 90)}`)
    .slice(0, max);
}

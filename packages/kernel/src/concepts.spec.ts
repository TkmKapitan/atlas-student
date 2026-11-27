import { describe, it, expect } from 'vitest';
import { LEXICON, conceptsIn, taskForm, examLikeness, definedTerm, groupsOf, termPattern } from './concepts.ts';
import { parseBookExercises, parseBookDefinitions, notesDefinitions } from './book-text.ts';

describe('concepts', () => {
  it('finds the ideas a question rests on, most specific first', () => {
    const found = conceptsIn('Find a set whose supremum is not in the set but whose infimum is.', LEXICON);
    expect(found.map((c) => c.key).slice(0, 2)).toEqual(['supremum', 'infimum']);
  });

  it('reads what kind of task a question is', () => {
    expect(taskForm('Let T = {x in Q : 0 < x < 2}. Show that T has a supremum in R, and prove it.')).toBe('prove');
    expect(taskForm('Give an example of a convergent sequence of irrational numbers whose limit is rational.')).toBe('example');
    expect(taskForm('Find the integrating factor of the form x^m y^n.')).toBe('compute');
  });

  it('ranks a book problem by its likeness to what the lecturer asked', () => {
    const refs = [{ id: 'p1', label: 'Quiz 1', form: 'prove' as const, concepts: ['supremum', 'upper-bound'] }];
    const like = examLikeness({ form: 'prove', concepts: ['supremum'], length: 200 }, refs, new Map([['supremum', 'supremum']]));
    const unlike = examLikeness({ form: 'compute', concepts: ['countable'], length: 200 }, refs);
    expect(like.likeId).toBe('p1');
    expect(like.why).toContain('both ask for a proof');
    expect(like.score).toBeGreaterThan(unlike.score);
  });

  it('reads the term a definition defines', () => {
    expect(definedTerm('A set E ⊆ R is bounded above if some number M is at least every element of E')).toBe('bounded above');
    expect(definedTerm('A number u is the least upper bound of a set E ⊆ R if')).toBe('least upper bound');
    expect(definedTerm('A sequence is a function defined on N.')).toBe('sequence');
    expect(definedTerm('A set E is countable if E ∼ N.')).toBe('countable');
  });

  it('knows what a course teaches from its topics', () => {
    expect([...groupsOf('Vectors and Matrices; Systems of Linear Equations; Determinants')]).toEqual(['linear_algebra']);
    expect(termPattern('Nested Interval Property').test('the nested interval property says')).toBe(true);
  });
});

const PAGES = [
  {
    pageNo: 31,
    text: [
      '88 Chapter 5. Sequences',
      'so an increasing sequence that is bounded above converges; this is',
      'used again in Exercise 5.3.3.',
      'Exercises',
      'Exercise 5.3.1. (a) Write out what it means for a sequence to be',
      'decreasing.',
      'Exercise 5.3.2. For each description below, find a sequence that fits it',
      'or say why none can.',
    ].join('\n'),
  },
  {
    pageNo: 32,
    text: [
      '5.3. Monotone Sequences 89',
      '(a) An increasing sequence with no limit.',
      'Exercise 5.3.3. (a) Let (a_n) be increasing and bounded above. Prove that',
      '(−a_n) is decreasing and bounded below.',
      '5.4 Bounded Sequences',
      'Definition 5.4.1. A sequence (a_n) is bounded if some number M exceeds every |a_n|.',
      'Theorem 5.4.2. Every convergent sequence is bounded.',
    ].join('\n'),
  },
];

describe('book text', () => {
  it('takes the exercises of an Exercises block, running heads removed', () => {
    const found = parseBookExercises(PAGES);
    expect(found.map((x) => x.label)).toEqual(['5.3.1', '5.3.2', '5.3.3']);
    expect(found[1]!.text).toContain('(a) An increasing sequence with no limit.');
    expect(found[1]!.text).not.toContain('Monotone Sequences 89');
    expect(found[1]!.sectionTitle).toBe('Monotone Sequences');
  });

  it('takes definitions with the terms they define', () => {
    const defs = parseBookDefinitions(PAGES, definedTerm);
    expect(defs).toEqual([expect.objectContaining({ label: '5.4.1', term: 'bounded', pageNo: 32 })]);
  });

  it('reads a definition off the board', () => {
    const defs = notesDefinitions('Definition (Supremum): u is a least upper bound of E when\n(1) u bounds E above', definedTerm);
    expect(defs[0]?.term).toBe('Supremum');
    expect(defs[0]?.text).toContain('(1) u bounds E above');
  });
});

describe('linear algebra ideas a headline hides', () => {
  it('knows rank and homogeneous systems', async () => {
    const { LEXICON } = await import('./concepts.ts');
    const rank = LEXICON.find((l) => l.key === 'rank');
    const homogeneous = LEXICON.find((l) => l.key === 'homogeneous-system');
    expect(rank?.pattern.test('determine rank(a) and rank of the augmented matrix')).toBe(true);
    expect(homogeneous?.pattern.test('whether it is homogeneous or inhomogeneous')).toBe(true);
    expect(homogeneous?.pattern.test('gaussian elimination on a linear system')).toBe(false);
  });
});

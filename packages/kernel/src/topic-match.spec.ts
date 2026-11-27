import { describe, it, expect } from 'vitest';
import { matchTopic, conceptWords } from './topic-match.ts';

const analysis = [
  { id: 'w1', title: 'Sets, Functions and Proof', weekNo: 1 },
  { id: 'w2', title: 'Suprema and Completeness', weekNo: 2 },
  { id: 'w3', title: 'Finite, Countable and Uncountable Sets', weekNo: 3 },
  { id: 'w4', title: 'Limits of Sequences', weekNo: 4 },
  { id: 'w5', title: 'Cauchy Sequences; Series', weekNo: 5 },
  { id: 'w6', title: 'Subsequences and the Bolzano–Weierstrass Theorem', weekNo: 6 },
];

const linear = [
  { id: 'l1', title: 'Systems of Linear Equations', weekNo: 1 },
  { id: 'l2', title: 'Row Echelon Form and Gaussian Elimination', weekNo: 2 },
  { id: 'l3', title: 'Determinants', weekNo: 5 },
  { id: 'l4', title: 'Vector Spaces and Subspaces', weekNo: 7 },
];

describe('which week a piece of writing is about', () => {
  it('files a supremum question under completeness, though it never says the word', () => {
    const match = matchTopic('T={x ∈ Q: 0 < x < 2}. Show that T has a supremum in R, and find it.', analysis);
    expect(match?.topicId).toBe('w2');
    expect(match?.matched).toContain('complete');
  });

  it('files a convergence proof under sequences', () => {
    expect(matchTopic('Prove that the sequence (1/n) converges to 0.', analysis)?.topicId).toBe('w4');
  });

  it('reads a Turkish board too', () => {
    expect(matchTopic('Dizi yakınsak mı? Alt dizi ve Bolzano', analysis)?.topicId).toBe('w6');
  });

  it('knows row reduction from a board that only says RREF', () => {
    expect(matchTopic('Find the RREF of A and solve Ax = b', linear)?.topicId).toBe('l2');
  });

  it('says nothing rather than guessing', () => {
    expect(matchTopic('Bring a calculator on Wednesday.', analysis)).toBeNull();
    expect(matchTopic('', analysis)).toBeNull();
  });

  it('does not reach past the week the photo was taken in', () => {
    expect(matchTopic('Bolzano–Weierstrass subsequence', analysis, { maxWeek: 3 })).toBeNull();
  });

  it('treats plural and singular as the same word', () => {
    expect(conceptWords('matrices').has('matrix')).toBe(true);
    expect(conceptWords('sequences').has('sequence')).toBe(true);
  });
});

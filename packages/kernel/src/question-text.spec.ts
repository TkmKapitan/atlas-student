import { describe, expect, it } from 'vitest';
import { tidyQuestion } from './question-text.ts';

describe('tidyQuestion', () => {
  it('gives words glued to mathematics their spaces back', () => {
    expect(tidyQuestion('Find ${\\cos}$θ for$v= (2,1)$and$w= (-1,3)$and check all inequalities above.')).toBe(
      'Find ${\\cos}$ θ for $v= (2,1)$ and $w= (-1,3)$ and check all inequalities above.',
    );
  });

  it('splits words run into a one-letter name, as PDF text arrives', () => {
    expect(tidyQuestion('Find cos θ forv= (2,1)andw= (-1,3)and check')).toBe('Find cos θ for v = (2,1) and w = (-1,3) and check');
  });

  it('puts each part of a question on its own line', () => {
    expect(tidyQuestion('Let A be a matrix. (a) Find det A. (b) Is A invertible? Given that x = 2, (c) solve.')).toBe(
      'Let A be a matrix.\n(a) Find det A.\n(b) Is A invertible?\nGiven that x = 2,\n(c) solve.',
    );
    expect(tidyQuestion('Decide: (i) true (ii) false')).toBe('Decide:\n(i) true\n(ii) false');
    expect(tidyQuestion('Answer a) first b) second')).toBe('Answer\na) first\nb) second');
  });

  it('leaves function arguments, references and mathematics alone', () => {
    expect(tidyQuestion('Compute f(a) and f(b).')).toBe('Compute f(a) and f(b).');
    expect(tidyQuestion('As in (a), use part (b) to finish. (a) x (b) y')).toBe('As in (a), use part (b) to finish.\n(a) x\n(b) y');
    expect(tidyQuestion('Show $x(a) (b)$ holds')).toBe('Show $x(a) (b)$ holds');
    expect(tidyQuestion('the $n$th term costs $5 and $6')).toBe('the $n$th term costs $5 and $6');
    expect(tidyQuestion('if $x \\le y$ then $a<=b$')).toBe('if $x \\le y$ then $a<=b$');
  });

  it('is harmless on empty and plain text', () => {
    expect(tidyQuestion('')).toBe('');
    expect(tidyQuestion(null)).toBe('');
    expect(tidyQuestion('Prove that every bounded sequence has a convergent subsequence.')).toBe(
      'Prove that every bounded sequence has a convergent subsequence.',
    );
  });
});

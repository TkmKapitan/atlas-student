import { describe, expect, it } from 'vitest';
import { leaked, mendLatex } from './model-text.ts';

describe('leaked', () => {
  it('catches a model thinking aloud inside its answer', () => {
    expect(leaked("If $y = f(g(x))$, then $f'(x) g'(x)$? Actually we need to include dy/dx. Let's just write the JSON directly with proper strings.")).toBe(true);
    expect(leaked("So true_statement: If $y = f(g(x))$, then ... Let's produce final strings now.{")).toBe(true);
    expect(leaked("If $g(x)=f^{-1}(x)$, then $g'(x)=$ $ $ $ $ $ $ $ $")).toBe(true);
  });

  it('lets ordinary mathematics through', () => {
    expect(leaked("If $f$ and $g$ are differentiable, then $(f+g)' = f' + g'$.")).toBe(false);
    expect(leaked('A bounded monotone sequence converges.')).toBe(false);
    expect(leaked('It costs \\$5.')).toBe(false);
    expect(leaked('Wait times are not part of this.')).toBe(false);
  });
});

describe('mendLatex', () => {
  it('puts back the backslash of \\to in a limit', () => {
    expect(mendLatex('$\\lim_{xto c} f(x)$')).toBe('$\\lim_{x\\to c} f(x)$');
    expect(mendLatex('$\\lim_{x\\to c} f(x)$')).toBe('$\\lim_{x\\to c} f(x)$');
  });
});

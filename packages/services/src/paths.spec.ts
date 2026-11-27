import { describe, expect, it } from 'vitest';
import { tidySteps } from './paths.ts';

describe('tidySteps', () => {
  it('keeps sound steps and drops the ones a model left broken', () => {
    const steps = tidySteps([
      { type: 'choice', question: 'Which is $\\frac{d}{dx}x^2$?', options: [{ text: '$2x$', right: true, feedback: 'Yes.' }, { text: '$x$', right: false, feedback: 'The power comes down.' }], explain: 'Power rule.' },
      { type: 'explain', text: 'The power rule says $\\frac{d}{dx}x^n = n x^{n-1}$.' },
      { type: 'choice', question: 'Two right answers?', options: [{ text: 'a', right: true, feedback: '' }, { text: 'b', right: true, feedback: '' }] },
      { type: 'truefalse', statement: "Actually we need to write the JSON first.", truth: true, explain: '' },
      { type: 'number', question: 'What is $3^2$?', answer: '9', hint: 'Multiply.', explain: '$3 \\cdot 3$' },
      { type: 'order', question: 'Order these.', items: ['one', 'two', 'three'], explain: '' },
      { type: 'order', question: 'Too short.', items: ['one', 'two'] },
      { type: 'explain', text: 'A closing remark.' },
    ]);
    expect(steps.map((s) => s.type)).toEqual(['choice', 'explain', 'number', 'order']);
  });

  it('never runs three explanations in a row', () => {
    const steps = tidySteps([
      { type: 'explain', text: 'One.' },
      { type: 'explain', text: 'Two.' },
      { type: 'explain', text: 'Three.' },
      { type: 'truefalse', statement: 'A statement.', truth: false, explain: 'Why.' },
    ]);
    expect(steps.map((s) => s.type)).toEqual(['explain', 'explain', 'truefalse']);
  });
});

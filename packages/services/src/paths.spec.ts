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

  it('keeps an explore step only when its graph can be drawn', () => {
    const steps = tidySteps([
      { type: 'explore', text: 'Move $a$.', fn: 'a*x^2 - 4', params: [{ name: 'a', min: 0.5, max: 3, step: 0.5, start: 1 }], xmin: -4, xmax: 4, ymin: -5, ymax: 10, question: 'For $a=1$, where does the curve cross the positive x-axis?', answer: '2', hint: 'Set $a=1$.', explain: '$x^2-4=0$.' },
      { type: 'explore', text: 'Bad formula.', fn: 'alert(1)', params: [{ name: 'a', min: 0, max: 1 }], question: 'What?', answer: '1' },
      { type: 'explore', text: 'No parameter.', fn: 'x^2', params: [], question: 'What is it?', answer: '1' },
      { type: 'explore', text: 'Off the window.', fn: 'x + a', params: [{ name: 'a', min: 100, max: 200, start: 150 }], xmin: -1, xmax: 1, ymin: -1, ymax: 1, question: 'What is it?', answer: '1' },
      { type: 'explore', text: 'Word answer.', fn: 'a*x', params: [{ name: 'a', min: -2, max: 2 }], question: 'Which way?', answer: 'up' },
      { type: 'truefalse', statement: 'A statement.', truth: false, explain: 'Why.' },
    ]);
    expect(steps.map((s) => s.type)).toEqual(['explore', 'truefalse']);
    expect(steps[0]).toMatchObject({ fn: 'a*x^2 - 4', params: [{ name: 'a', min: 0.5, max: 3, step: 0.5, start: 1 }], x: [-4, 4], y: [-5, 10] });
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

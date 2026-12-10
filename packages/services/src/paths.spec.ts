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

  it('draws the curves of other subjects too: Greek names, percentages, answers with units', () => {
    const steps = tidySteps([
      { type: 'explore', text: 'Move sigma.', fn: 'exp(-(x - mu)^2/(2*sigma^2))/(sigma*sqrt(2*pi))', params: [{ name: 'mu', min: -3, max: 3, step: 0.5, start: 0 }, { name: 'sigma', min: 0.5, max: 3, step: 0.5, start: 1 }], xmin: -6, xmax: 6, ymin: 0, ymax: 0.9, question: 'Set mu to 2. Where is the peak?', answer: '2', hint: 'Over the mean.', explain: 'A normal curve peaks at its mean.' },
      { type: 'explore', text: 'A name that is not a parameter.', fn: 'k*x', params: [{ name: 'speed', min: 0, max: 2 }], question: 'What?', answer: '1' },
      { type: 'number', question: 'What share lies within two standard deviations?', answer: '95%', hint: '', explain: '' },
      { type: 'number', text: 'How long is the half-life?', answer: '6 saat' },
      { type: 'number', question: 'Which ages?', answer: '7-11' },
      { type: 'choice', text: 'Which phase comes first?', options: [{ text: 'Prophase', right: true, feedback: 'Yes.' }, { text: 'Anaphase', right: false, feedback: 'Later.' }] },
    ]);
    expect(steps.map((s) => s.type)).toEqual(['explore', 'number', 'number', 'choice']);
    expect(steps[0]).toMatchObject({ params: [{ name: 'mu' }, { name: 'sigma' }] });
    expect(steps[2]).toMatchObject({ question: 'How long is the half-life?', answer: '6 saat' });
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

  it('keeps a story, a picture and a memory hook as explanations with their look', () => {
    const steps = tidySteps([
      { type: 'story', text: 'In 1854 a doctor in London counted the dead street by street. Why that pump?' },
      { type: 'choice', question: 'Guess first: which?', options: [{ text: 'a', right: true, feedback: 'Yes.' }, { text: 'b', right: false, feedback: 'No.' }] },
      { type: 'picture', text: 'A derivative is a speedometer; it stops working where the road has a corner.', pairs: [{ familiar: 'the needle', idea: 'the derivative' }, { familiar: 'the road', idea: 'the function' }] },
      { type: 'truefalse', statement: 'A statement.', truth: true, explain: 'Why.' },
      { type: 'picture', text: 'One pair is not a mapping.', pairs: [{ familiar: 'only', idea: 'one' }] },
      { type: 'memory', cue: 'SOH-CAH-TOA', text: 'Sine is opposite over hypotenuse.' },
      { type: 'memory', text: '' },
      { type: 'number', question: 'What is 3 squared?', answer: '9' },
    ]);
    expect(steps.map((s) => (s.type === 'explain' ? s.look ?? 'explain' : s.type))).toEqual(['story', 'choice', 'picture', 'truefalse', 'picture', 'memory', 'number']);
    expect(steps[2]).toMatchObject({ look: 'picture', pairs: [{ familiar: 'the needle' }, { familiar: 'the road' }] });
    expect(steps[4]).not.toHaveProperty('pairs');
    expect(steps[5]).toMatchObject({ look: 'memory', cue: 'SOH-CAH-TOA' });
  });
});

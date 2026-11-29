import { describe, it, expect } from 'vitest';
import {
  answerInSamples,
  atcoderCandidates,
  atcoderEditorialId,
  atcoderToCodeforces,
  caseRight,
  htmlToText,
  mathInText,
  parseAtcoderEditorial,
  parseAtcoderTask,
  seQuestionFits,
  texToText,
  type SeQuestion,
} from './puzzle-feed.ts';

describe('LaTeX as text', () => {
  it('writes powers, indices, relations and fractions the way a card can show them', () => {
    expect(texToText('2^a \\times b^2')).toBe('2ᵃ × b²');
    expect(texToText('1 \\leq N \\leq 10^{18}')).toBe('1 ≤ N ≤ 10¹⁸');
    expect(texToText('a_1, a_2, \\ldots, a_n')).toBe('a₁, a₂, …, aₙ');
    expect(texToText('\\frac{n(n+1)}{2}')).toBe('(n(n+1))/2');
    expect(texToText('\\lfloor \\sqrt{N/2} \\rfloor')).toBe('⌊ √(N/2) ⌋');
    expect(texToText('x \\equiv 1 \\pmod{3}')).toBe('x ≡ 1 (mod 3)');
    expect(texToText('\\left( \\binom{n}{k} \\right)')).toBe('( C(n, k))');
  });

  it('falls back to a caret or an underscore when there is no small character for it', () => {
    expect(texToText('2^{yz}')).toBe('2^(yz)');
    expect(texToText('a_{q}')).toBe('a_q');
  });

  it('converts only the mathematics in running text', () => {
    expect(mathInText('If $x^2 = 4$ then \\(x = \\pm 2\\).')).toBe('If x² = 4 then x = ± 2.');
  });

  it('keeps a prototype name as itself, not as a function from Object.prototype', () => {
    expect(texToText('\\constructor')).toBe('constructor');
    expect(texToText('\\toString')).toBe('toString');
    expect(texToText('\\mathbb{constructor}')).toBe('constructor');
    expect(htmlToText('<p>&constructor; &amp;</p>')).toBe('&constructor; &');
  });
});

describe('a hostile page costs bounded work', () => {
  it('does not recurse without limit through nested fractions', () => {
    // 20 000 levels of \frac{…}{1}: once a stack overflow or minutes of quadratic rescanning.
    const deep = '\\frac{'.repeat(20_000) + '1' + '}{1}'.repeat(20_000);
    let text = '';
    expect(() => (text = mathInText(`$$${deep}$$`))).not.toThrow();
    expect(text.length).toBeLessThanOrEqual(deep.length);
  });

  it('caps how much mathematics one region can hold', () => {
    expect(texToText('x'.repeat(30_000))).toHaveLength(20_000);
  });

  it('does not copy the rest of the page at every backslash', () => {
    // Past the input cap only the first 20 000 characters are read: 10 000 '\a' pairs.
    expect(texToText('\\a'.repeat(200_000))).toBe('a'.repeat(10_000));
  });
});

describe('a page as text', () => {
  it('keeps paragraphs and list items, drops code and markup, decodes entities', () => {
    const html =
      '<p>Let <var>S</var> be a set &amp; <var>T \\subseteq S</var>.</p><ul><li>first</li><li>second</li></ul>' +
      '<pre><code>int main() { return 0; }</code></pre><script>alert(1)</script><p>Done &lt;3</p>';
    const text = htmlToText(html);
    expect(text).toContain('Let S be a set & T ⊆ S.');
    expect(text).toContain('• first');
    expect(text).toContain('Done <3');
    expect(text).not.toContain('main');
    expect(text).not.toContain('alert');
  });
});

/** Shaped like an AtCoder task page; the words are this test's own. */
const TASK = `<html><head><title>C - Squares and Twos</title></head><body>
<span class="lang-ja"><h3>問題文</h3></span>
<span class="lang-en">
<div class="part"><section><h3>Problem Statement</h3><p>Count the integers <var>X \\leq N</var> of the form <var>2^a \\times b^2</var>.</p></section></div>
<div class="part"><section><h3>Constraints</h3><ul><li><var>1 \\leq N \\leq 10^{18}</var></li></ul></section></div>
<div class="part"><section><h3>Input</h3><pre><var>N</var>\n</pre></section></div>
<div class="part"><section><h3>Output</h3><p>Print the count.</p></section></div>
<div class="part"><section><h3>Sample Input 1</h3><pre>20\n</pre></section></div>
<div class="part"><section><h3>Sample Output 1</h3><pre>5\n</pre></section></div>
<div class="part"><section><h3>Sample Input 2</h3><pre>400\n</pre></section></div>
<div class="part"><section><h3>Sample Output 2</h3><pre>24\n</pre></section></div>
</span></body></html>`;

const LIST = `<h3>B - Something <a href="/contests/abc999/tasks/abc999_b">x</a></h3>
<div class="editorial-section"><ul><li><span class="label">Official</span>
<a href="/contests/abc999/editorial/111" target="_blank">Editorial</a></li></ul></div>
<h3>C - Squares and Twos <a class="small" href="/contests/abc999/tasks/abc999_c" target="_blank"></a></h3>
<div class="editorial-section"><ul>
<li class="hidden lang-other"><span class="label">Official</span><a href="/contests/abc999/editorial/220">解説</a></li>
<li><a href="/contests/abc999/editorial/230" target="_blank">Solution for Problem C</a></li>
<li><span class="label label-default">Official</span>
<a href="/contests/abc999/editorial/240" target="_blank" rel="noopener">Editorial</a> by en_translator</li>
</ul></div>`;

const EDITORIAL = `<h2><a href="/contests/abc999/tasks/abc999_c">C</a> Editorial</h2><hr class="mt-1">
<div><p>Write <span>\\(a = 2a' + 1\\)</span> or <span>\\(a = 2a' + 2\\)</span>; the two families never meet,
so the answer is <span>\\(\\lfloor \\sqrt{N/2} \\rfloor + \\lfloor \\sqrt{N/4} \\rfloor\\)</span>.</p>
<p>Sample code in C++:</p><pre class="prettyprint"><code>cout &lt;&lt; ans;</code></pre></div>
<div class="clearfix"><p>posted</p></div>`;

describe('AtCoder', () => {
  it('reads the English statement, its constraints, its input format and its examples', () => {
    const task = parseAtcoderTask(TASK)!;
    expect(task.title).toBe('C - Squares and Twos');
    expect(task.statement).toBe('Count the integers X ≤ N of the form 2ᵃ × b².');
    expect(task.constraints).toContain('1 ≤ N ≤ 10¹⁸');
    expect(task.input).toContain('N');
    expect(task.samples).toEqual([{ input: '20', output: '5' }, { input: '400', output: '24' }]);
  });

  it('finds the official English editorial of the task, not a Japanese one or a user’s', () => {
    expect(atcoderEditorialId(LIST, 'abc999', 'abc999_c')).toBe('240');
    expect(atcoderEditorialId(LIST, 'abc999', 'abc999_b')).toBe('111');
    expect(atcoderEditorialId(LIST, 'abc999', 'abc999_d')).toBeNull();
  });

  it('keeps the editorial’s reasoning and leaves its code behind', () => {
    const text = parseAtcoderEditorial(EDITORIAL)!;
    expect(text).toContain('⌊ √(N/2) ⌋ + ⌊ √(N/4) ⌋');
    expect(text).not.toContain('cout');
  });

  it('puts difficulty on the Codeforces scale and picks the band, newest contests first', () => {
    expect(atcoderToCodeforces(400)).toBe(900);
    expect(atcoderToCodeforces(800)).toBe(1200);
    const found = atcoderCandidates(
      {
        abc300_c: { difficulty: 500 },
        abc410_d: { difficulty: 700 },
        abc410_a: { difficulty: -900 },
        abc410_g: { difficulty: 2400 },
        agc050_a: { difficulty: 600 },
        abc411_c: { difficulty: 600, is_experimental: true },
        abc412_c: { difficulty: 600 },
      },
      new Set(['abc412_c']),
    );
    expect(found.map((f) => f.taskId)).toEqual(['abc410_d', 'abc300_c']);
    expect(found[0]).toMatchObject({ contest: 'abc410', rating: 1150 });
  });

  it('accepts a case only with an answer the examples give, and checks answers to it exactly', () => {
    const samples = [{ input: '20', output: '5' }, { input: '3\n1 2 3', output: 'Yes\nNo' }];
    expect(answerInSamples('5', samples)).toBe(true);
    expect(answerInSamples('No', samples)).toBe(true);
    expect(answerInSamples('6', samples)).toBe(false);
    expect(caseRight(' 5. ', '5')).toBe(true);
    expect(caseRight('yes', 'Yes')).toBe(true);
    expect(caseRight('5.0', '5')).toBe(true);
    expect(caseRight('4', '5')).toBe(false);
  });
});

describe('Stack Exchange', () => {
  const q = (over: Partial<SeQuestion>): SeQuestion => ({
    question_id: 1, title: 't', body: '<p>words</p>', tags: ['mathematics'], score: 20, accepted_answer_id: 2,
    link: 'https://puzzling.stackexchange.com/questions/1/t', creation_date: 0, ...over,
  });
  it('takes a question with an accepted answer, in words, about mathematics', () => {
    expect(seQuestionFits(q({}), 10)).toBe(true);
    { const { accepted_answer_id: _gone, ...noAnswer } = q({}); expect(seQuestionFits(noAnswer, 10)).toBe(false); }
    expect(seQuestionFits(q({ score: 3 }), 10)).toBe(false);
    expect(seQuestionFits(q({ tags: ['mathematics', 'lateral-thinking'] }), 10)).toBe(false);
    expect(seQuestionFits(q({ body: '<p>see</p><img src="x.png">' }), 10)).toBe(false);
  });
  it('turns away an item whose tags or date are broken, instead of throwing later', () => {
    expect(seQuestionFits(q({ creation_date: 1_700_000_000 }), 10)).toBe(true);
    expect(seQuestionFits(q({ creation_date: 1e30 }), 10)).toBe(false);
    expect(seQuestionFits(q({ creation_date: NaN }), 10)).toBe(false);
    { const { tags: _gone, ...noTags } = q({}); expect(seQuestionFits(noTags as SeQuestion, 10)).toBe(false); }
    { const { title: _gone, ...noTitle } = q({}); expect(seQuestionFits(noTitle as SeQuestion, 10)).toBe(false); }
  });
});

/**
 * Note-graph tests.
 *
 * The behaviour worth pinning is what makes this different from any other notes application: a
 * link to a note that does not exist yet is kept rather than discarded, because it records the
 * intention to write it; and the graph can be read against the mastery model, which is how
 * "read about and never practised" becomes a thing the system can say out loud.
 *
 * Plus one parsing trap that would quietly poison everything: `arr[[i]]` in a code fence is not
 * a link to a note called "i".
 */

import { describe, it, expect } from 'vitest';
import { noteSlug } from './markdown.ts';
import {
  parseLinks,
  stripLinks,
  stub,
  buildGraph,
  backlinksOf,
  outboundOf,
  coverage,
  parseTags,
  rewriteLinks,
  linkFirstMention,
  linkContext,
  unlinkedMentions,
  type NoteRef,
} from './notes.ts';

const note = (id: string, title: string, body: string, nodeId: string | null = null): NoteRef => ({
  id,
  slug: noteSlug(title),
  title,
  body,
  nodeId,
});

describe('reading the links out of a note', () => {
  it('finds a plain wiki-link', () => {
    expect(parseLinks('See [[Chain Rule]] for this.')).toEqual([
      { target: 'Chain Rule', label: 'Chain Rule' },
    ]);
  });

  it('uses the alias after a pipe as the label', () => {
    expect(parseLinks('the [[Chain Rule|rule for composites]] applies')).toEqual([
      { target: 'Chain Rule', label: 'rule for composites' },
    ]);
  });

  it('does not list the same target twice', () => {
    expect(parseLinks('[[Limits]] and again [[limits]]')).toHaveLength(1);
  });

  it('ignores brackets inside code, which are array indices and not links', () => {
    // A student writing about arrays will type arr[[i]] sooner or later, and turning that into a
    // link produces a graph full of ghosts nobody can explain afterwards.
    expect(parseLinks('```js\nconst x = arr[[i]];\n```')).toHaveLength(0);
    expect(parseLinks('inline `arr[[i]]` here')).toHaveLength(0);
    expect(parseLinks('but [[Real Link]] outside code')).toHaveLength(1);
  });

  it('ignores an empty pair of brackets', () => {
    expect(parseLinks('[[]] and [[   ]]')).toHaveLength(0);
  });
});

describe('showing a note without its markup', () => {
  it('replaces a link with the text a reader would see', () => {
    expect(stripLinks('see [[Chain Rule|the rule]] now')).toBe('see the rule now');
    expect(stripLinks('see [[Chain Rule]] now')).toBe('see Chain Rule now');
  });

  it('makes a preview that stops being a preview at the right length', () => {
    expect(stub('# Heading\n\nSome  body   text.')).toBe('Heading Some body text.');
    expect(stub('x'.repeat(400))).toHaveLength(160);
    expect(stub('x'.repeat(400)).endsWith('…')).toBe(true);
  });
});

describe('slugs', () => {
  it('folds Turkish letters the same way everywhere', () => {
    // Two functions that disagree about what "Türev" slugs to produce links that look broken in
    // the graph and work in the editor.
    expect(noteSlug('Türev Kuralları')).toBe('turev-kurallari');
    expect(noteSlug('İntegral')).toBe('integral');
    expect(noteSlug('Chain Rule')).toBe('chain-rule');
  });

  it('never produces an empty slug', () => {
    expect(noteSlug('...')).toBe('note');
    expect(noteSlug('')).toBe('note');
  });
});

describe('the graph', () => {
  const notes = [
    note('1', 'Chain Rule', 'Follows from [[Limits]]. See also [[Product Rule]].'),
    note('2', 'Limits', 'The foundation. Nothing links out of here yet.'),
    note('3', 'Loose Thought', 'Unconnected to anything.'),
  ];

  it('resolves a link to a note that exists', () => {
    const graph = buildGraph(notes);
    const resolved = graph.edges.find((e) => e.toSlug === 'limits')!;
    expect(resolved.toId).toBe('2');
    expect(resolved.fromId).toBe('1');
  });

  it('keeps a link to a note that has not been written', () => {
    // This is the most useful thing about the syntax: it records the intention to write it.
    const graph = buildGraph(notes);
    expect(graph.wanted.map((w) => w.slug)).toEqual(['product-rule']);
    expect(graph.wanted[0]!.referencedBy).toEqual(['1']);
    expect(graph.rationale.summary).toMatch(/reading list you made for yourself/);
  });

  it('answers what links here', () => {
    const graph = buildGraph(notes);
    expect(backlinksOf(graph, '2').map((e) => e.fromId)).toEqual(['1']);
    expect(backlinksOf(graph, '1')).toHaveLength(0);
    expect(outboundOf(graph, '1')).toHaveLength(2);
  });

  it('names the notes connected to nothing at all', () => {
    const graph = buildGraph(notes);
    expect(graph.orphans.map((n) => n.id)).toEqual(['3']);
    expect(graph.rationale.summary).toMatch(/Not a problem in itself/);
  });

  it('does not call a linked-to note an orphan', () => {
    const graph = buildGraph(notes);
    expect(graph.orphans.some((n) => n.id === '2')).toBe(false);
  });

  it('orders wanted notes by how often they are asked for', () => {
    const many = [
      note('1', 'A', 'see [[Missing One]]'),
      note('2', 'B', 'see [[Missing One]] and [[Missing Two]]'),
    ];
    const graph = buildGraph(many);
    expect(graph.wanted[0]!.slug).toBe('missing-one');
    expect(graph.wanted[0]!.referencedBy).toHaveLength(2);
  });

  it('says so when there is nothing there', () => {
    expect(buildGraph([]).rationale.summary).toBe('No notes yet.');
  });
});

describe('where reading and practice have come apart', () => {
  it('names topics written about and never attempted', () => {
    // Reading about something feels like learning it and measurably is not, which is how a
    // student arrives at an exam confident and unprepared.
    const report = coverage([
      { nodeId: 'a', notes: 4, mastery: 0, hasEvidence: false },
      { nodeId: 'b', notes: 1, mastery: 0, hasEvidence: false },
      { nodeId: 'c', notes: 2, mastery: 0.7, hasEvidence: true },
    ]);

    expect(report.readNotPractised.map((t) => t.nodeId)).toEqual(['a', 'b']);
    expect(report.rationale.summary).toMatch(/feels like learning it and is not the same thing/);
  });

  it('names topics practised with nothing written, weakest first', () => {
    const report = coverage([
      { nodeId: 'a', notes: 0, mastery: 0.8, hasEvidence: true },
      { nodeId: 'b', notes: 0, mastery: 0.3, hasEvidence: true },
    ]);
    expect(report.practisedNotWritten.map((t) => t.nodeId)).toEqual(['b', 'a']);
  });

  it('says so when the two are in step', () => {
    const report = coverage([{ nodeId: 'a', notes: 2, mastery: 0.7, hasEvidence: true }]);
    expect(report.readNotPractised).toHaveLength(0);
    expect(report.practisedNotWritten).toHaveLength(0);
    expect(report.rationale.summary).toBe('Reading and practice are in step.');
  });
});

describe('tags', () => {
  it('reads them out of the body, once each, in the order written', () => {
    expect(parseTags('marked #weak and #exam/final, still #weak')).toEqual(['weak', 'exam/final']);
  });

  it('does not read one out of a code fence', () => {
    expect(parseTags('```sh\n# a comment\n```')).toEqual([]);
  });

  it('is not fooled by a number or a C sharp', () => {
    expect(parseTags('question #1 about C# generics')).toEqual([]);
  });
});

describe('the nodes of the graph', () => {
  it('gives an unwritten name a dot of its own', () => {
    // Leaving them out would hide the most interesting thing on the map: the places the
    // student's own writing points at and has not gone yet.
    const graph = buildGraph([note('1', 'Limits', 'leads to [[Continuity]]')]);

    expect(graph.nodes.map((n) => [n.id, n.existing])).toEqual([
      ['1', true],
      ['wanted:continuity', false],
    ]);
  });

  it('sizes a note by how much links to it', () => {
    const graph = buildGraph([
      note('1', 'A', 'see [[C]]'),
      note('2', 'B', 'see [[C]]'),
      note('3', 'C', ''),
    ]);

    const degrees = new Map(graph.nodes.map((n) => [n.title, n.degree]));
    expect(degrees.get('C')).toBe(2);
    expect(degrees.get('A')).toBe(1);
  });

  it('carries the tags of each note', () => {
    const graph = buildGraph([note('1', 'A', 'about #proofs')]);
    expect(graph.nodes[0]?.tags).toEqual(['proofs']);
  });
});

describe('what links here, and what talks about it without linking', () => {
  it('shows the line a link was written on', () => {
    const body = 'first line\nthe [[Chain Rule]] is for composites\nlast line';
    expect(linkContext(body, 'chain-rule')).toBe('the Chain Rule is for composites');
    expect(linkContext(body, 'nothing-like-it')).toBeNull();
  });

  it('finds notes that mention a title without linking to it', () => {
    // The student wrote about the chain rule in four notes before they ever made a note called
    // Chain Rule. Those four are invisible to the graph until somebody looks for them.
    const target = note('1', 'Chain Rule', '');
    const mentions = unlinkedMentions(
      [
        target,
        note('2', 'Derivatives', 'the chain rule shows up everywhere here'),
        note('3', 'Linked', 'this one already says [[Chain Rule]] properly'),
        note('4', 'Elsewhere', 'nothing to do with it'),
      ],
      target,
    );

    expect(mentions.map((m) => m.title)).toEqual(['Derivatives']);
    expect(mentions[0]?.context).toContain('chain rule shows up');
  });

  it('does not count a title buried inside a longer word', () => {
    const target = note('1', 'Set', '');
    const mentions = unlinkedMentions([target, note('2', 'Other', 'a subset of the whole')], target);
    expect(mentions).toHaveLength(0);
  });
});

describe('renaming a note', () => {
  it('points the links at the new name and keeps the aliases', () => {
    const body = 'see [[Limitler]] and [[Limitler|the idea]] again';
    expect(rewriteLinks(body, 'limitler', 'Limit Kavramı')).toBe(
      'see [[Limit Kavramı]] and [[Limit Kavramı|the idea]] again',
    );
  });

  it('leaves other links alone', () => {
    expect(rewriteLinks('[[Limitler]] and [[Türev]]', 'limitler', 'Limit')).toBe(
      '[[Limit]] and [[Türev]]',
    );
  });

  it('does not rewrite anything inside code', () => {
    // A rename that edits a line of somebody's code has done real damage.
    const body = '```js\nconst x = arr[[Limitler]];\n```\nand [[Limitler]] outside';
    expect(rewriteLinks(body, 'limitler', 'Limit')).toBe(
      '```js\nconst x = arr[[Limitler]];\n```\nand [[Limit]] outside',
    );
  });
});

describe('turning a mention into a link', () => {
  it('links the first plain mention and keeps how it was written', () => {
    expect(linkFirstMention('the chain rule shows up again and again', 'Chain Rule')).toBe(
      'the [[Chain Rule|chain rule]] shows up again and again',
    );
  });

  it('links only the first, because eleven links to one note is noise', () => {
    expect(linkFirstMention('Chain Rule and Chain Rule', 'Chain Rule')).toBe(
      '[[Chain Rule]] and Chain Rule',
    );
  });

  it('skips a mention that is already a link, and one inside code', () => {
    expect(linkFirstMention('see [[Chain Rule]] here', 'Chain Rule')).toBeNull();
    expect(linkFirstMention('`chain rule` in code', 'Chain Rule')).toBeNull();
  });

  it('says there is nothing to do when the note never mentions it', () => {
    expect(linkFirstMention('about something else', 'Chain Rule')).toBeNull();
  });
});

describe('a body built to make link rewriting quadratic', () => {
  it('walks twenty thousand masked links and code spans at once', () => {
    // Every mention is already a link, and every link sits beside a code span: the old scan
    // checked each occurrence against every masked interval from the start — O(n²).
    const links = '[[aaa]]'.repeat(28_000);
    const coded = '`c`[[aaa]]'.repeat(20_000);
    const t = performance.now();
    expect(linkFirstMention(links, 'aaa')).toBeNull();
    expect(rewriteLinks(coded, 'aaa', 'Bbb')).toBe('`c`[[Bbb]]'.repeat(20_000));
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

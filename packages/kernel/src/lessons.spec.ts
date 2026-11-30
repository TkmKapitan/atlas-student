import { describe, it, expect } from 'vitest';
import { courseModel, coverageOf, inCourse, lineup, parseChannelRef, placeVideos, topicOf, type CatalogueVideo, type Standing } from './lessons.ts';

/** A weekly plan in the shape a catalogue publishes one. */
const DIFF = [
  'Introduction: the order of an equation, its solutions, and initial value problems',
  'First-order equations: separation of variables; exact differential equations',
  'Integrating factors; Bernoulli equations',
  'Substitutions in first-order equations; the Riccati equation',
  'Linear equations of higher order: the Wronskian and independent solutions',
  'Constant coefficients: the characteristic equation; reduction of order',
  'Forced equations: the method of undetermined coefficients',
  'Variation of parameters; equations of Cauchy-Euler type',
  'The Laplace transform: definition, shifting and derivatives',
  'Inverse Laplace transforms, and solving initial value problems with them',
  'Power series solutions about an ordinary point',
  'Fourier series: even and odd extensions, sine and cosine series',
].map((title, i) => ({ id: `d${i + 1}`, title, weekNo: i + 1 }));

const CALC = [
  'Functions and their graphs: polynomials, trigonometric and exponential functions',
  'Inverse functions; logarithms and hyperbolic functions',
  'Limits of functions: one-sided limits, limits at infinity, the epsilon-delta definition; continuity',
  'The derivative: tangent lines and rates of change; differentiation rules',
  'Implicit differentiation; the Mean Value Theorem; linear approximation',
  "Using derivatives: L'Hopital's rule; maxima and minima",
].map((title, i) => ({ id: `c${i + 1}`, title, weekNo: i + 1 }));

const diff = courseModel({ id: 'diff', title: 'DİFERANSİYEL DENKLEMLER I', code: 'MAT 2071', topics: DIFF })!;
const calc = courseModel({ id: 'calc', title: 'KALKÜLÜS I', code: 'MAT 1011', topics: CALC })!;

const video = (channelId: string, videoId: string, title: string, context = '', seconds: number | null = 3600): CatalogueVideo => ({
  videoId, channelId, title, context, seconds, published: null, url: `https://www.youtube.com/watch?v=${videoId}`,
});

describe('which course a video belongs to', () => {
  it('reads the course from the title or the playlist, in either language of the course name', () => {
    expect(diff).not.toBeNull();
    expect(inCourse(diff.domain, 'Bernoulli Equations Made Easy (Differential Equations 24.5)')).toBe(true);
    expect(inCourse(diff.domain, 'Exact Equations\nDifferential Equations')).toBe(true);
    expect(inCourse(diff.domain, 'Peterson Statistics Lesson 1')).toBe(false);
  });

  it('keeps Calculus 3 out of Calculus I, and takes Calculus 1 or a plain calculus playlist', () => {
    expect(inCourse(calc.domain, 'Calculus 3 Lecture 13.1: Partial Derivatives')).toBe(false);
    expect(inCourse(calc.domain, 'Calculus 1 Lecture 2.1: An Introduction to Limits')).toBe(true);
    expect(inCourse(calc.domain, 'Implicit Differentiation\nNew Calculus Video Playlist')).toBe(true);
  });

  it('keeps complex or numerical analysis out of a real analysis course', () => {
    const analiz = courseModel({ id: 'an', title: 'ANALİZ I', code: 'MAT 2051', topics: [{ id: 'a1', title: 'Sequences of Real Numbers', weekNo: 1 }] })!;
    expect(inCourse(analiz.domain, 'Lecture 7: Convergent Sequences of Real Numbers\nMIT 18.100A Real Analysis')).toBe(true);
    expect(inCourse(analiz.domain, 'Complex Analysis L06: Analytic Functions and the Cauchy-Riemann Conditions')).toBe(false);
    expect(inCourse(analiz.domain, 'Numerical Analysis: Newton’s Method')).toBe(false);
  });
});

describe('which topic', () => {
  it('goes by the words that set a week apart, not the ones every week shares', () => {
    expect(topicOf(diff, 'Bernoulli Equations Made Easy (Differential Equations 24.5)')?.topicId).toBe('d3');
    expect(topicOf(diff, 'Exact Differential Equations (Differential Equations 13)')?.topicId).toBe('d2');
    expect(topicOf(diff, 'Inverse Laplace Transforms (Differential Equations 31)')?.topicId).toBe('d10');
    // "Differential Equations" alone names no week.
    expect(topicOf(diff, 'Differential Equations — Lecture 1')).toBeNull();
    expect(topicOf(calc, 'Calculus 1 Lecture 2.1: An Introduction to Limits')?.topicId).toBe('c3');
  });

  it('does not place a title that shares one passing word with a week and is about something else', () => {
    expect(topicOf(calc, 'Calculus 1 Lecture 0.1: Lines, Angle of Inclination, and the Distance Formula')).toBeNull();
    expect(topicOf(calc, 'Net Change Theorem - Calculus Word Problems')).toBeNull();
    expect(topicOf(calc, 'Calculus 1 Lecture 2.1: Tangent Lines and the Derivative')?.topicId).toBe('c4');
  });
});

describe('coverage and order', () => {
  const leonard = 'UCoHhuummRZaIVX7bD4t2czg';
  const other = 'UC9rTsvTxJnx1DNrDA3Rqa6A';
  const catalogue = [
    video(leonard, 'a', 'Bernoulli Equations Made Easy (Differential Equations 24.5)'),
    video(leonard, 'b', 'Exact Differential Equations (Differential Equations 13)'),
    video(other, 'c', 'Bernoulli Equations', 'Differential Equations', 900),
    video(other, 'd', 'Riccati Equations', 'Differential Equations', 700),
    video(other, 'e', 'Fourier sine and cosine series', 'Differential Equations', 800),
    video(leonard, 'f', 'Calculus 3 Lecture 13.1: Partial Derivatives'),
    video(leonard, 'g', 'Bernoulli Equations, Part 2 (Differential Equations 25)'),
  ];
  const placed = placeVideos(diff, catalogue);

  it('counts the weeks each teacher has a video for', () => {
    expect(coverageOf(diff, placed, leonard).covered).toBe(2);
    expect(coverageOf(diff, placed, other).covered).toBe(3);
    expect(placed.some((p) => p.videoId === 'f')).toBe(false);
  });

  it('gathers every video a teacher has on a topic, in lecture order', () => {
    const groups = lineup('d3', placed, new Map(), new Map());
    expect(groups.find((g) => g.channelId === leonard)?.videos.map((v) => v.videoId)).toEqual(['a', 'g']);
  });

  it('reads "Lecture 2.10" as after "Lecture 2.9", whatever the upload dates say', () => {
    const lectures = placeVideos(calc, [
      { ...video(leonard, 'x', 'Calculus 1 Lecture 2.10: Tangent Lines and Rates of Change'), published: '2015-01-01' },
      { ...video(leonard, 'y', 'Calculus 1 Lecture 2.9: Differentiation Rules and the Tangent Line'), published: '2016-01-01' },
    ]);
    expect(lineup('c4', lectures, new Map(), new Map())[0]?.videos.map((v) => v.videoId)).toEqual(['y', 'x']);
  });

  it('leaves out a teacher set aside for the topic', () => {
    const groups = lineup('d3', placed, new Map(), new Map(), (id) => id === leonard);
    expect(groups.map((g) => g.channelId)).toEqual([other]);
  });

  it('puts the favourite first even when someone else covers more, then the other teachers', () => {
    const standings = new Map<string, Standing>([
      [leonard, { channelId: leonard, favourite: true, gotIt: 0, partly: 0, not: 0 }],
      [other, { channelId: other, favourite: false, gotIt: 0, partly: 0, not: 0 }],
    ]);
    const cover = new Map([[leonard, 2], [other, 3]]);
    const order = lineup('d3', placed, standings, cover);
    expect(order.map((g) => g.videos[0]!.videoId)).toEqual(['a', 'c']);
    // Where the favourite has nothing, the next teacher stands in.
    expect(lineup('d4', placed, standings, cover)[0]?.videos[0]?.videoId).toBe('d');
  });
});

describe('naming a channel', () => {
  it('takes an id, a /channel/ link, or an @handle', () => {
    expect(parseChannelRef('UCoHhuummRZaIVX7bD4t2czg')).toEqual({ channelId: 'UCoHhuummRZaIVX7bD4t2czg' });
    expect(parseChannelRef('https://www.youtube.com/channel/UCoHhuummRZaIVX7bD4t2czg/videos')).toEqual({ channelId: 'UCoHhuummRZaIVX7bD4t2czg' });
    expect(parseChannelRef('youtube.com/@ProfessorLeonard')).toEqual({ handle: '@ProfessorLeonard' });
    expect(parseChannelRef('@ProfessorLeonard')).toEqual({ handle: '@ProfessorLeonard' });
  });

  it('refuses anything that is not YouTube', () => {
    expect(parseChannelRef('https://evil.example/@ProfessorLeonard')).toBeNull();
    expect(parseChannelRef('javascript:alert(1)')).toBeNull();
    expect(parseChannelRef('')).toBeNull();
  });

  it('refuses a malformed percent escape rather than throwing', () => {
    // The URL parses; decoding its path does not. The throw used to escape as a 500.
    expect(parseChannelRef('https://youtube.com/%')).toBeNull();
    expect(parseChannelRef('https://youtube.com/@%zz')).toBeNull();
    expect(parseChannelRef('https://youtube.com/%40ProfessorLeonard')).toEqual({ handle: '@ProfessorLeonard' });
  });
});

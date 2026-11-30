/**
 * Videos that make a topic stick, chosen by what is in the student's notes this week — and the
 * music to study to.
 *
 * The Discover feed reads a fixed list of channels and only ever sees their latest uploads, so a
 * video on the Completeness Axiom turns up there by luck. These are the other half: a short,
 * verified library of the explanations that are actually worth an evening — 3Blue1Brown's
 * Essence series, Mathologer, Veritasium, Fireship, StatQuest — each tagged with the phrases a
 * syllabus or a board uses for its subject, matched against the student's own class notes and
 * the topic they are on. Every id was checked against YouTube's own oEmbed service when it was
 * added (2026-10-01); a video that disappears shows as unavailable in the player rather than
 * being replaced by a guess.
 *
 * The match is the same explainable one the notes use for weeks (topic-match.ts): a video is
 * recommended because the notes say "eigenvalue", and the card says so.
 */

import { z } from 'zod';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { matchTopic } from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { topicNotes } from './materials.ts';
import { documentText } from './intake.ts';
import { listTopics } from './setup.ts';
import { parseJson } from './util.ts';
import { lessonsView, type LessonsView } from './lessons.ts';

interface LibraryVideo {
  readonly id: string;
  readonly title: string;
  readonly channel: string;
  /** Written like a syllabus line, so the topic matcher scores it like one. */
  readonly about: string;
}

const LIBRARY: readonly LibraryVideo[] = [
  // Linear algebra — Essence of linear algebra (3Blue1Brown).
  { id: 'fNk_zzaMoSs', channel: '3Blue1Brown', title: 'Vectors | Essence of linear algebra 1', about: 'Vectors, vector addition and scalar multiplication' },
  { id: 'k7RM-ot2NWY', channel: '3Blue1Brown', title: 'Linear combinations, span, and basis vectors', about: 'Linear combinations, span, basis, linear independence' },
  { id: 'kYB8IZa5AuE', channel: '3Blue1Brown', title: 'Linear transformations and matrices', about: 'Linear transformations and matrices' },
  { id: 'XkY2DOUCWMU', channel: '3Blue1Brown', title: 'Matrix multiplication as composition', about: 'Matrix multiplication, composition of linear transformations' },
  { id: 'Ip3X9LOh2dk', channel: '3Blue1Brown', title: 'The determinant', about: 'Determinants, determinant of a matrix, area and volume' },
  { id: 'jBsC34PxzoM', channel: '3Blue1Brown', title: "Cramer's rule, explained geometrically", about: "Cramer's rule, cofactors, determinants, systems of linear equations" },
  { id: 'uQhTuRlWMxw', channel: '3Blue1Brown', title: 'Inverse matrices, column space and null space', about: 'Inverse matrix, invertible matrices, column space, null space, rank, systems of linear equations' },
  { id: 'v8VSDg_WQlA', channel: '3Blue1Brown', title: 'Nonsquare matrices as transformations between dimensions', about: 'Nonsquare matrices, linear transformations between dimensions' },
  { id: 'LyGKycYT2v0', channel: '3Blue1Brown', title: 'Dot products and duality', about: 'Dot product, inner product, duality' },
  { id: 'eu6i7WJeinw', channel: '3Blue1Brown', title: 'Cross products', about: 'Cross product, vector product' },
  { id: 'P2LTAUO1TdA', channel: '3Blue1Brown', title: 'Change of basis', about: 'Change of basis, coordinates, similar matrices' },
  { id: 'PFDu9oVAE-g', channel: '3Blue1Brown', title: 'Eigenvectors and eigenvalues', about: 'Eigenvalues, eigenvectors, characteristic polynomial, diagonalization' },
  { id: 'TgKwz5Ikpc8', channel: '3Blue1Brown', title: 'Abstract vector spaces', about: 'Vector spaces, subspaces, abstract vector spaces, functions as vectors' },
  // Calculus and analysis.
  { id: 'WUvTyaaNkzM', channel: '3Blue1Brown', title: 'The essence of calculus', about: 'Calculus, derivative, integral, fundamental theorem' },
  { id: '9vKqVkMQHKk', channel: '3Blue1Brown', title: 'The paradox of the derivative', about: 'Derivative, instantaneous rate of change, differentiation' },
  { id: 'S0_qX4VJhMQ', channel: '3Blue1Brown', title: 'Derivative formulas through geometry', about: 'Derivative formulas, power rule, differentiation rules' },
  { id: 'YG15m2VwSjA', channel: '3Blue1Brown', title: 'Visualizing the chain rule and product rule', about: 'Chain rule, product rule, derivatives of composite functions' },
  { id: 'm2MIpDrF7Es', channel: '3Blue1Brown', title: "What's so special about Euler's number e?", about: 'Exponential function, Euler number e, derivative of exponential' },
  { id: 'qb40J4N1fa4', channel: '3Blue1Brown', title: 'Implicit differentiation', about: 'Implicit differentiation, related rates' },
  { id: 'kfF40MiS7zA', channel: '3Blue1Brown', title: "Limits, L'Hôpital's rule, and epsilon delta definitions", about: "Limits, epsilon delta definition of limit, L'Hopital rule, continuity, limit of a sequence" },
  { id: 'rfG8ce4nNh0', channel: '3Blue1Brown', title: 'Integration and the fundamental theorem of calculus', about: 'Integration, Riemann integral, fundamental theorem of calculus, integrability' },
  { id: 'FnJqaIESC2s', channel: '3Blue1Brown', title: 'What does area have to do with slope?', about: 'Integral and derivative, fundamental theorem, area under a curve' },
  { id: 'BLkz5LGWihw', channel: '3Blue1Brown', title: 'Higher order derivatives', about: 'Second derivative, higher order derivatives, concavity' },
  { id: '3d6DsjIBzJ4', channel: '3Blue1Brown', title: 'Taylor series', about: 'Taylor polynomials, Taylor series, power series, approximation' },
  { id: 'd-o3eB9sfls', channel: '3Blue1Brown', title: 'Why is pi here? A geometric answer to the Basel problem', about: 'Infinite series, convergence of series, Basel problem' },
  { id: 'jcKRGpMiVTw', channel: 'Mathologer', title: 'Ramanujan: Making sense of 1+2+3+... = -1/12', about: 'Divergent series, convergence of series, partial sums' },
  { id: 'w-I6XTVZXww', channel: 'Numberphile', title: '1 + 2 + 3 + 4 + ... = -1/12', about: 'Divergent series, infinite series, partial sums' },
  { id: 'OxGsU8oIWjY', channel: 'Veritasium', title: 'How an infinite hotel ran out of room', about: 'Countable and uncountable sets, cardinality, real numbers, Cantor diagonal argument' },
  { id: 'HeQX2HjkcNo', channel: 'Veritasium', title: "Math's fundamental flaw", about: 'Axioms, proof, completeness, foundations of mathematics, real number system' },
  { id: '3s7h2MHQtxc', channel: '3Blue1Brown', title: "Hilbert's curve: is infinite math useful?", about: 'Sequences of functions, limits, uniform convergence, continuity' },
  // Differential equations.
  { id: 'p_di4Zn4wz4', channel: '3Blue1Brown', title: "Differential equations, a tourist's guide", about: 'Differential equations, first order equations, phase space, initial value problems' },
  { id: 'ToIXSwZ1pJU', channel: '3Blue1Brown', title: 'Solving the heat equation', about: 'Heat equation, partial differential equations, boundary conditions' },
  { id: 'ly4S0oi3Yz8', channel: '3Blue1Brown', title: 'But what is a partial differential equation?', about: 'Partial differential equations, heat equation' },
  { id: 'r6sGWTCMz2k', channel: '3Blue1Brown', title: 'But what is a Fourier series?', about: 'Fourier series, periodic functions, convergence of Fourier series' },
  { id: 'spUNpyF58BY', channel: '3Blue1Brown', title: 'But what is the Fourier Transform?', about: 'Fourier transform, frequency' },
  { id: 'O85OWBJ2ayo', channel: '3Blue1Brown', title: 'How (and why) to raise e to the power of a matrix', about: 'Matrix exponential, systems of linear differential equations, eigenvalues' },
  // Programming.
  { id: 'x7X9w_GIm1s', channel: 'Fireship', title: 'Python in 100 seconds', about: 'Introduction to Python programming language, variables, input and output' },
  { id: 'rf60MejMz3E', channel: 'Fireship', title: 'Recursion in 100 seconds', about: 'Recursion, recursive functions' },
  { id: 'g2o22C3CRfU', channel: 'Fireship', title: 'Big-O notation in 100 seconds', about: 'Algorithm complexity, Big-O notation, efficiency of algorithms' },
  { id: 'ngCos392W4w', channel: 'Reducible', title: '5 simple steps for solving any recursive problem', about: 'Recursion, writing custom functions, algorithms' },
  { id: 'rfscVS0vtbw', channel: 'freeCodeCamp.org', title: 'Learn Python — full course for beginners', about: 'Python programming, loops, decision structures, functions, lists, file operations' },
  // Statistics.
  { id: 'sxQaBpKfDRk', channel: 'CrashCourse', title: 'What is statistics?', about: 'Statistics, introduction to statistics, data' },
  { id: 'SzZ6GpcfoQY', channel: 'StatQuest', title: 'Mean, variance and standard deviation', about: 'Mean, variance, standard deviation, descriptive statistics' },
  { id: 'qBigTkBLU6g', channel: 'StatQuest', title: 'Histograms, clearly explained', about: 'Histograms, distributions, descriptive statistics' },
  { id: 'vemZtEM63GY', channel: 'StatQuest', title: 'p-values: what they are and how to interpret them', about: 'Hypothesis testing, p-values, statistical significance' },
];

export interface VideoPick {
  readonly videoId: string;
  readonly url: string;
  readonly title: string;
  readonly channel: string;
  /** In the student's terms: the words in their notes or topic that matched. */
  readonly why: string;
  readonly score: number;
}

/** Videos for a topic, a course's current week, or everything in this week's notes. */
export function videosFor(app: AtlasApp, scope: { courseId?: string; topicId?: string; limit?: number } = {}): VideoPick[] {
  const limit = Math.max(1, Math.min(12, scope.limit ?? 4));
  const texts: string[] = [];
  let source = 'your recent class notes';

  if (scope.topicId) {
    const topic = app.store.repo('syllabus_topic').findById(scope.topicId);
    if (topic) {
      texts.push(String(topic.title));
      for (const n of topicNotes(app, scope.topicId, 4)) texts.push(n.text);
      source = 'this topic and its notes';
    }
  } else {
    // The last two weeks of class notes, for one course or all of them.
    const since = new Date(Date.parse(app.now) - 14 * 86_400_000).toISOString();
    const rows = app.store.db.all(
      `SELECT document_id FROM capture WHERE deleted_at IS NULL AND state = 'sorted' AND created_at >= ?
         ${scope.courseId ? 'AND course_id = ?' : ''} ORDER BY created_at DESC LIMIT 12`,
      scope.courseId ? [since, scope.courseId] : [since],
    ) as { document_id: string }[];
    for (const r of rows) texts.push(documentText(app, r.document_id).slice(0, 1500));
    for (const pace of classPace(app)) {
      if (scope.courseId && pace.courseId !== scope.courseId) continue;
      if (pace.nextTopic) texts.push(pace.nextTopic.title);
    }
  }
  const text = texts.join('\n');
  if (text.trim().length === 0) return [];

  const picks: VideoPick[] = [];
  for (const v of LIBRARY) {
    const match = matchTopic(text, [{ id: v.id, title: v.about, weekNo: null }]);
    if (!match) continue;
    picks.push({
      videoId: v.id,
      url: `https://www.youtube.com/watch?v=${v.id}`,
      title: v.title,
      channel: v.channel,
      why: `${source} mention ${match.matched.slice(0, 3).join(', ')}`,
      score: match.score,
    });
  }
  return picks.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Videos for each course's next class, for the Prepare screen: the lesson on the topic first — the
 * favourite teacher's when they have one — then an explanation from the library.
 */
export function videosForNextClasses(app: AtlasApp): { courseId: string; videos: VideoPick[] }[] {
  let lessons: LessonsView | null = null;
  return classPace(app).map((pace) => {
    const topic = pace.nextTopic ? listTopics(app, pace.courseId).find((t) => t.id === pace.nextTopic!.id) : undefined;
    if (!topic) return { courseId: pace.courseId, videos: [] };
    lessons ??= lessonsView(app);
    const lesson: VideoPick[] = (lessons.courses.find((c) => c.courseId === pace.courseId)?.topics.find((t) => t.topicId === topic.id)?.teachers[0]?.videos ?? [])
      .filter((v) => /^[A-Za-z0-9_-]{11}$/.test(v.videoId))
      .slice(0, 1)
      .map((v) => ({
        videoId: v.videoId,
        // Built from the id just checked, never passed through: a stored find's link is untrusted.
        url: `https://www.youtube.com/watch?v=${v.videoId}`,
        title: v.title,
        channel: v.channel,
        why: v.favourite ? 'the lesson on this topic, from your favourite teacher' : 'the lesson on this topic',
        score: 1,
      }));
    return { courseId: pace.courseId, videos: [...lesson, ...videosFor(app, { topicId: topic.id, limit: 3 })] };
  });
}

// --- music -----------------------------------------------------------------------------------

/**
 * Long, wordless streams that keep a dull page company. Checked against oEmbed on 2026-10-01;
 * one is suggested per week so the default does not wear thin, and the student's own playlist,
 * once given, replaces all of them.
 */
const STREAMS: readonly { id: string; title: string }[] = [
  { id: 'jfKfPfyJRdk', title: 'Lofi Girl — lofi hip hop radio, beats to relax/study to' },
  { id: '7NOSDKb0HlU', title: 'Chillhop Music — lofi hip hop radio, beats to study/relax to' },
  { id: 'HuFYqnbVbzY', title: 'Lofi Girl — jazz lofi radio' },
  { id: '4xDzrJKXOOY', title: 'Lofi Girl — synthwave radio' },
  { id: '5yx6BWlEVcY', title: 'Chillhop Radio — jazzy & lofi hip hop beats' },
  { id: 'lTRiuFIWV54', title: 'Lofi Girl — 1 A.M study session' },
  { id: 'tNkZsRW7h2c', title: 'Space ambient music, 24/7' },
  { id: 'WPni755-Krg', title: 'Study music, alpha waves' },
];

export interface FocusMusic {
  /** What to embed: a playlist or a single video, on YouTube's privacy-enhanced domain. */
  readonly embedUrl: string;
  readonly openUrl: string;
  readonly title: string;
  readonly mine: boolean;
  /** This week's suggestion, always offered alongside the student's own. */
  readonly weekly: { readonly embedUrl: string; readonly openUrl: string; readonly title: string };
}

const KEY = 'focus.music';

/** A YouTube address reduced to what can be embedded, or null for anything else. */
export function parseYouTube(raw: string): { kind: 'playlist' | 'video'; id: string } | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.replace(/^www\.|^m\.|^music\./, '');
  if (host !== 'youtube.com' && host !== 'youtu.be' && host !== 'youtube-nocookie.com') return null;
  const list = url.searchParams.get('list');
  if (list && /^[A-Za-z0-9_-]{10,64}$/.test(list)) return { kind: 'playlist', id: list };
  const v = host === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v') ?? url.pathname.split('/').pop() ?? '';
  return /^[A-Za-z0-9_-]{11}$/.test(v) ? { kind: 'video', id: v } : null;
}

const embedOf = (p: { kind: 'playlist' | 'video'; id: string }): string =>
  p.kind === 'playlist'
    ? `https://www.youtube-nocookie.com/embed/videoseries?list=${p.id}`
    : `https://www.youtube-nocookie.com/embed/${p.id}`;
const openOf = (p: { kind: 'playlist' | 'video'; id: string }): string =>
  p.kind === 'playlist' ? `https://www.youtube.com/playlist?list=${p.id}` : `https://www.youtube.com/watch?v=${p.id}`;

function weekly(app: AtlasApp): FocusMusic['weekly'] {
  const week = Math.floor(Date.parse(app.now) / (7 * 86_400_000));
  const s = STREAMS[week % STREAMS.length]!;
  const p = { kind: 'video' as const, id: s.id };
  return { embedUrl: embedOf(p), openUrl: openOf(p), title: s.title };
}

export function focusMusic(app: AtlasApp): FocusMusic {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  const saved = parseJson<{ kind: 'playlist' | 'video'; id: string; title?: string } | null>(row?.value_json, null);
  const week = weekly(app);
  if (saved && /^[A-Za-z0-9_-]{10,64}$/.test(saved.id)) {
    return { embedUrl: embedOf(saved), openUrl: openOf(saved), title: saved.title ?? 'Your playlist', mine: true, weekly: week };
  }
  return { embedUrl: week.embedUrl, openUrl: week.openUrl, title: week.title, mine: false, weekly: week };
}

export const focusMusicInput = z.object({ url: z.string().max(500).nullable(), title: z.string().max(120).optional() });

export function setFocusMusic(app: AtlasApp, raw: unknown): Result<FocusMusic, AtlasError> {
  const parsed = focusMusicInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'paste a YouTube address'));
  if (parsed.data.url === null || parsed.data.url.trim() === '') {
    app.store.db.run('DELETE FROM setting WHERE key = ?', [KEY]);
    return ok(focusMusic(app));
  }
  const p = parseYouTube(parsed.data.url);
  if (!p) return err(atlasError('validation_failed', 'that is not a YouTube video or playlist address'));
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [KEY, JSON.stringify({ ...p, title: parsed.data.title ?? (p.kind === 'playlist' ? 'Your playlist' : 'Your video') }), app.now],
  );
  return ok(focusMusic(app));
}

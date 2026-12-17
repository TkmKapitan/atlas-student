/**
 * The phone on its own: the student's AI key, and what to study with it, carried away from home.
 *
 * At home the phone reaches the desk and the desk's AI does the work. Away from home there is no
 * desk — but once the student has an API key, the only thing the desk added was the model, and the
 * phone can call that itself. So, when the student says so on the AI screen (per key, off by
 * default), the desk hands the phone what it needs over the sealed link:
 *
 * - **the key** of each cloud endpoint the student allowed — never a local one (a model on this
 *   computer cannot be reached from a bus) and never one over plain http. It is copied to the
 *   phone's private storage, and taken back the next time the phone is home if the student
 *   unticks it here (the phone forgets every key the desk no longer lists);
 * - **the month's money left** under the spending limit, so the phone stops where the desk would;
 * - **a study pack**: each topic the class has reached, with its own sources already stripped of
 *   the lecturers' names (the same scrubbing as everything sent to a model), and the name words
 *   themselves so the phone can take them out of what the student types.
 *
 * What the phone did comes back when it is home: every model call (cost included, counted against
 * the same limit) and every check taken away from the desk, recorded like one taken here.
 */

import { z } from 'zod';
import { ok, err, atlasError, AiTaskKinds, instant, type Result, type AtlasError } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { endpointsWithKeys } from './ai-endpoints.ts';
import { spendLimit } from './ai-spend.ts';
import { reachedTopics, topicMaterial } from './card-harvest.ts';
import { instructorKey, lecturersOf, nicknameWords } from './instructors.ts';

const KEY = 'ai.phone';
/** Topics packed for the phone, the newest weeks first. */
const PACK_TOPICS = 150;
/** Source text per topic: enough to ask, check and teach back against, small enough to carry. */
const PACK_CHARS = 8000;

const choiceInput = z.object({ endpoints: z.array(z.string().min(1).max(120)).max(20) }).strict();

function allowed(app: AtlasApp): Set<string> {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  if (!row) return new Set();
  try {
    const parsed = choiceInput.safeParse(JSON.parse(row.value_json));
    return new Set(parsed.success ? parsed.data.endpoints : []);
  } catch {
    return new Set();
  }
}

/** A key that may travel: a cloud endpoint, over https, with a key. */
function eligible(app: AtlasApp) {
  return endpointsWithKeys(app).filter((e) => !e.view.local && e.key !== null && e.view.baseUrl.startsWith('https://'));
}

export interface PhoneAiChoice {
  readonly endpoints: readonly { id: string; label: string; kind: string; onPhone: boolean }[];
}

export function phoneAiChoice(app: AtlasApp): PhoneAiChoice {
  const on = allowed(app);
  return { endpoints: eligible(app).map((e) => ({ id: e.view.id, label: e.view.label, kind: e.view.kind, onPhone: on.has(e.view.id) })) };
}

export function setPhoneAi(app: AtlasApp, raw: unknown): Result<PhoneAiChoice, AtlasError> {
  const parsed = choiceInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'pick which keys the phone may use'));
  const ids = new Set(eligible(app).map((e) => e.view.id));
  const kept = parsed.data.endpoints.filter((id) => ids.has(id));
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [KEY, JSON.stringify({ endpoints: kept }), app.now],
  );
  return ok(phoneAiChoice(app));
}

export interface PhoneAiConfig {
  readonly endpoints: readonly { id: string; kind: 'openai_compatible' | 'openrouter'; label: string; baseUrl: string; apiKey: string; models: readonly string[] }[];
  /** Paid models allowed at all (a spending limit above zero). */
  readonly allowPaid: boolean;
  /** Dollars left this month under the limit, as the desk counts them now. */
  readonly monthlyUsdLeft: number;
  /** The student's own name: taken out on the phone before anything goes to a model (@atlas/ai personal.ts). */
  readonly personalNames?: readonly string[];
}

/** For the phone, sealed: the keys it may use and the money left. Empty when nothing is allowed. */
export function phoneAiConfig(app: AtlasApp): PhoneAiConfig {
  const on = allowed(app);
  const limit = spendLimit(app);
  const monthlyUsd = limit.monthlyTry / limit.usdTry;
  return {
    endpoints: eligible(app)
      .filter((e) => on.has(e.view.id))
      .map((e) => ({ id: e.view.id, kind: e.view.kind, label: e.view.label, baseUrl: e.view.baseUrl, apiKey: e.key ?? '', models: e.view.models })),
    allowPaid: limit.monthlyTry > 0,
    monthlyUsdLeft: Math.max(0, Math.round((monthlyUsd - limit.spentUsd) * 10_000) / 10_000),
    personalNames: app.store.db
      .all<{ display_name: string }>('SELECT display_name FROM student_profile WHERE deleted_at IS NULL')
      .map((r) => String(r.display_name))
      // Setup's stand-in for "no name given" is not a name (as on the desk, app.ts).
      .filter((n) => n.trim().length >= 3 && !/^(student|test student|öğrenci|ogrenci)$/i.test(n.trim())),
  };
}

const usageInput = z
  .object({
    calls: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            providerId: z.string().min(1).max(120),
            model: z.string().min(1).max(200),
            taskKind: z.enum(AiTaskKinds),
            promptTokens: z.number().int().min(0).max(10_000_000),
            completionTokens: z.number().int().min(0).max(10_000_000),
            latencyMs: z.number().int().min(0).max(3_600_000),
            costUsd: z.number().finite().min(0).max(50),
            success: z.boolean(),
            at: z.string().datetime(),
          })
          .strict(),
      )
      .max(500),
  })
  .strict();

/**
 * The phone's model calls, counted here: in the AI log (as `phone:<endpoint>`) and against the
 * month's limit. Each call once, by its id — a resend after a dropped reply counts nothing twice.
 */
export function recordPhoneUsage(app: AtlasApp, raw: unknown): Result<{ recorded: number }, AtlasError> {
  const parsed = usageInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a list of the phone’s AI calls'));
  const now = Date.parse(app.now);
  let recorded = 0;
  for (const call of parsed.data.calls) {
    const at = Date.parse(call.at);
    // A clock far off is not trusted with the month's accounting: the call counts as made now.
    const when = Number.isFinite(at) && at <= now + 86_400_000 && at >= now - 60 * 86_400_000 ? call.at : app.now;
    const done = app.store.db.run(
      `INSERT OR IGNORE INTO ai_call (id, provider, model, task_kind, prompt_tokens, completion_tokens,
         latency_ms, cost_estimate_usd, cached, success, error, called_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?)`,
      [call.id, `phone:${call.providerId}`, call.model, call.taskKind, call.promptTokens, call.completionTokens, call.latencyMs, call.costUsd, call.success ? 1 : 0, when],
    );
    if (done.changes !== 1) continue;
    recorded++;
    app.ai.budget.record({
      at: instant(Date.parse(when)),
      usd: call.costUsd,
      provider: `phone:${call.providerId}`,
      model: call.model,
      taskKind: call.taskKind,
      local: false,
      promptTokens: call.promptTokens,
      completionTokens: call.completionTokens,
    } as never);
  }
  return ok({ recorded });
}

export interface AwayTopic {
  readonly nodeId: string;
  readonly title: string;
  readonly courseId: string;
  readonly course: string;
  readonly weekNo: number | null;
  /** The topic's own sources, names taken out; null when nothing is filed for it yet. */
  readonly material: string | null;
}

export interface AwayPack {
  readonly generatedAt: string;
  readonly topics: readonly AwayTopic[];
  /** Per course, the folded words of its lecturers' names (and the names the student gave them). */
  readonly scrub: Readonly<Record<string, readonly string[]>>;
}

/** What the phone studies with away from home. */
export function awayPack(app: AtlasApp): AwayPack {
  const topics = reachedTopics(app)
    .sort((a, b) => (b.weekNo ?? 0) - (a.weekNo ?? 0))
    .slice(0, PACK_TOPICS);
  const scrub: Record<string, string[]> = {};
  for (const courseId of new Set(topics.map((t) => t.courseId))) {
    const words = new Set<string>();
    for (const id of lecturersOf(app, courseId)) {
      const person = app.store.repo('instructor').findById(id);
      for (const w of instructorKey(String(person?.name ?? '')).split(' ')) if (w.length >= 3) words.add(w);
      for (const w of nicknameWords(app, id)) words.add(w);
    }
    scrub[courseId] = [...words];
  }
  return {
    generatedAt: app.now,
    topics: topics.map((t) => {
      const material = topicMaterial(app, t.nodeId, PACK_CHARS);
      return { nodeId: t.nodeId, title: t.title, courseId: t.courseId, course: t.course, weekNo: t.weekNo, material: material ? material.text : null };
    }),
    scrub,
  };
}


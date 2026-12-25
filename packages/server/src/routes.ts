/**
 * HTTP routes.
 *
 * Every request body is parsed with a zod schema before it reaches a service, and every
 * service returns a `Result` — so this layer never catches, never trusts, and maps domain
 * errors onto status codes in exactly one place.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { isErr, err, atlasError, LearningMethods, type AtlasError, type NodeId } from '@atlas/contracts';
import { withoutKeys } from '@atlas/ai';
import {
  AtlasApp,
  aiFailureText,
  profileInput,
  institutionInput,
  termInput,
  courseInput,
  coursePatchInput,
  topicInput,
  assessmentInput,
  ensureProfile,
  getProfile,
  createInstitution,
  createTerm,
  proposeTerm,
  adoptProposedTerm,
  termSource,
  confirmTermSource,
  activeTerm,
  createCourse,
  updateCourse,
  deleteCourse,
  listCourses,
  addTopic,
  listTopics,
  addPrerequisite,
  addAssessment,
  setAssessmentDate,
  updateAssessment,
  deleteAssessment,
  assessmentPatchInput,
  listAssessments,
  recordAttempt,
  loadMastery,
  buildMission,
  todaysMission,
  completeTask,
  decideTask,
  runwayView,
  searchAll,
  dashboard,
  academicState,
  readinessFor,
  graphView,
  topicRoute,
  suggestMethod,
  startTrial,
  completeTrial,
  methodReport,
  ladderFor,
  evaluateAchievements,
  offsiteStatus,
  setOffsite,
  copyNow,
  stopOffsite,
  updateStatus,
  setUpdateCheck,
  setStudentLang,
} from '@atlas/services';
import {
  createBackup,
  listBackupInfo,
  exportBundle,
  importBundle,
  studentEventCount,
  defaultExportDir,
  inspectDataDir,
  MIN_PASSPHRASE_LENGTH,
  keyStatus,
  setRecoveryPassword,
} from '@atlas/store';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createWriteStream, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { sessionToken } from './security.ts';
import { registerDocumentRoutes } from './documents-routes.ts';
import { registerExamRoutes } from './exam-routes.ts';
import { registerTravelRoutes } from './travel-routes.ts';
import { registerFocusRoutes } from './focus-routes.ts';
import { registerCommuteRoutes } from './commute-routes.ts';
import { registerSchedulerRoutes } from './scheduler-routes.ts';
import { registerJourneyRoutes } from './journey-routes.ts';
import { registerNoteRoutes } from './notes-routes.ts';
import { registerMobileRoutes } from './mobile-routes.ts';
import { registerNotificationRoutes } from './notifications-routes.ts';
import { registerDiscoveryRoutes } from './discovery-routes.ts';
import { registerIntakeRoutes } from './intake-routes.ts';
import { registerStudyRoutes } from './study-routes.ts';
import { registerTrashRoutes } from './trash-routes.ts';
import { registerCaptureRoutes } from './capture-routes.ts';
import { registerShareRoutes } from './share-routes.ts';
import { registerPrepareRoutes } from './prepare-routes.ts';
import { registerSourcesRoutes } from './sources-routes.ts';
import { registerLessonRoutes } from './lessons-routes.ts';
import { registerGymRoutes } from './gym-routes.ts';
import { registerCardRoutes } from './card-routes.ts';
import { registerPracticeRoutes } from './practice-routes.ts';
import { registerLearnRoutes } from './learn-routes.ts';
import { registerPhoneActivity } from './phone-activity.ts';
import { registerMobileMirror } from './mobile-mirror.ts';

/** Failures of an AI to answer: their reason is the student's to read. */
const AI_KINDS = new Set<AtlasError['kind']>(['provider_unavailable', 'provider_timeout', 'provider_error', 'no_route_available']);

/**
 * Paths on this computer taken out of a text: a Windows path (a folder name in it may have spaces,
 * so everything up to a colon, a quote or the line's end goes), \\server\share\…, /home/….
 */
export function withoutPaths(text: string): string {
  return text
    .replace(/(?<![\w])[A-Za-z]:[\\/][^:"'<>|\r\n]*/g, '[path]')
    .replace(/(?<![\w\\])\\{2,}[^\\\s"'<>|:]+\\[^:"'<>|\r\n]*/g, '[path]')
    .replace(/(?<![\w.:/])\/(?:Users|home|root|var|tmp|private|opt|etc|mnt|media|srv|Volumes)\/[^:"'<>|\r\n]*/g, '[path]')
    .slice(0, 400);
}

const STATUS: Record<AtlasError['kind'], number> = {
  not_found: 404,
  conflict: 409,
  constraint_violation: 409,
  version_mismatch: 409,
  storage_failure: 500,
  migration_failure: 500,
  corrupt_data: 500,
  validation_failed: 400,
  schema_violation: 502,
  forbidden: 403,
  protected_history: 403,
  budget_exceeded: 402,
  data_policy_blocked: 403,
  provider_unavailable: 503,
  provider_timeout: 504,
  provider_rate_limited: 429,
  provider_error: 502,
  no_route_available: 503,
  insufficient_evidence: 422,
  unsupported: 400,
  cancelled: 499,
  internal: 500,
};

const idParam = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/, 'invalid id') });

/**
 * Drop keys whose value is undefined.
 *
 * `exactOptionalPropertyTypes` distinguishes "absent" from "present and undefined", and zod
 * emits the latter for optional fields. Stripping them here means a PATCH with an omitted
 * field leaves that column alone instead of writing NULL over it.
 */
type Defined<T> = { [K in keyof T]-?: Exclude<T[K], undefined> };

function compact<T extends Record<string, unknown>>(input: T): Partial<Defined<T>> {
  return Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined),
  ) as Partial<Defined<T>>;
}

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };

/** Booleans serialise fine, but an object body keeps every response shape uniform. */
const mapOk = (result: Res<true>): Res<{ ok: true }> =>
  isErr(result) ? result : { ok: true, value: { ok: true } };

export function registerRoutes(server: FastifyInstance, app: AtlasApp): void {
  /**
   * Unwrap a Result onto the reply, or send the mapped error.
   *
   * Client errors (4xx) echo their message, because the caller can act on them. Server errors
   * do not: those messages carry filesystem paths and SQL text — `could not open database at
   * C:\Users\...` is a map of the machine, handed to whoever asked.
   */
  const send = <T>(reply: FastifyReply, result: Res<T>): FastifyReply => {
    if (isErr(result)) {
      const status = STATUS[result.error.kind] ?? 500;
      if (status >= 500) {
        server.log.error({ err: result.error }, 'request failed');
        // An AI that could not answer says why — the reasons are ATLAS's own (no model free, too
        // slow, unreachable) or the host's, with any key and any path on this computer taken out.
        // Everything else stays general: storage errors carry paths and SQL text.
        const said = AI_KINDS.has(result.error.kind) ? aiFailureText(result.error, (text) => withoutPaths(withoutKeys(text))) : '';
        return reply.code(status).send({
          error: result.error.kind,
          message: said || 'something went wrong on this machine — try again, and if it keeps happening, restart ATLAS',
          details: null,
        });
      }
      return reply.code(status).send({
        error: result.error.kind,
        message: result.error.message,
        details: result.error.details ?? null,
      });
    }
    return reply.send(result.value);
  };

  /**
   * Send a created entity's id as an object.
   *
   * Never send a bare string: Fastify serialises it as text/plain, and a client calling
   * response.json() on it throws — which silently breaks the caller rather than the request.
   * Every JSON endpoint returns an object or an array, without exception.
   */
  const sendId = (reply: FastifyReply, result: Res<string>): FastifyReply =>
    isErr(result) ? send(reply, result) : reply.send({ id: result.value });

  const badId = (reply: FastifyReply): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });

  const body = <T>(schema: z.ZodType<T>, raw: unknown): Res<T> => {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return { ok: true, value: parsed.data };
    return {
      ok: false,
      error: {
        kind: 'validation_failed',
        message: parsed.error.issues
          .map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`)
          .join('; '),
      },
    };
  };

  registerDocumentRoutes(server, app, send);
  registerExamRoutes(server, app, send);
  registerTravelRoutes(server, app, send);
  registerFocusRoutes(server, app, send);
  registerCommuteRoutes(server, app, send);
  registerSchedulerRoutes(server, app, send);
  registerJourneyRoutes(server, app, send);
  registerNoteRoutes(server, app, send);
  registerMobileRoutes(server, app, send);
  registerNotificationRoutes(server, app, send);
  registerDiscoveryRoutes(server, app, send);
  registerLessonRoutes(server, app, send);
  registerGymRoutes(server, app, send);
  registerCardRoutes(server, app, send);
  registerPracticeRoutes(server, app, send);
  registerLearnRoutes(server, app, send);
  registerPhoneActivity(server);
  registerMobileMirror(server);
  registerCaptureRoutes(server, app, send);
  registerShareRoutes(server, app, send);
  registerPrepareRoutes(server, app, send);
  registerSourcesRoutes(server, app, send);
  registerIntakeRoutes(server, app, send);
  registerStudyRoutes(server, app, send);
  registerTrashRoutes(server, app, send);

  // The knowledge map. Laid out on the server because the layout is deterministic arithmetic
  // and belongs with the engine that owns the graph — a client that positioned nodes itself
  // would draw a different picture on every device.
  server.get('/api/graph', async (request) => {
    const query = z.object({ courseId: z.string().regex(/^[0-9a-fA-F-]{36}$/).optional() }).safeParse(request.query);
    return graphView(app, query.success ? query.data.courseId : undefined);
  });

  // Learning methods. The suggestion is per topic; the report is the honest account of what
  // has actually been measured about this student, as opposed to assumed about them.
  // Evaluated on read. The XP is not: earning is a transition, and paying for it again on a
  // refresh would make looking at the page a source of income.
  server.get('/api/achievements', async () => evaluateAchievements(app));

  server.get('/api/methods', async () => methodReport(app));

  // Where the difficulty ladder has got to on one topic, and why it last moved.
  server.get('/api/ladder/:nodeId', async (request, reply) => {
    const params = z.object({ nodeId: z.string().regex(/^[0-9a-fA-F-]{36}$/) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, ladderFor(app, params.data.nodeId));
  });

  server.get('/api/methods/:nodeId', async (request, reply) => {
    const params = z.object({ nodeId: z.string().regex(/^[0-9a-fA-F-]{36}$/) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, suggestMethod(app, params.data.nodeId));
  });

  server.post('/api/methods/trials', async (request, reply) => {
    const body = z
      .object({
        nodeId: z.string().regex(/^[0-9a-fA-F-]{36}$/),
        method: z.enum(LearningMethods.values),
        taskId: z.string().regex(/^[0-9a-fA-F-]{36}$/).nullable().optional(),
      })
      .safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid trial' });
    }
    return send(reply, startTrial(app, { nodeId: body.data.nodeId, method: body.data.method, taskId: body.data.taskId ?? null }));
  });

  server.post('/api/methods/trials/:id/complete', async (request, reply) => {
    const params = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, completeTrial(app, params.data.id));
  });

  server.get('/api/graph/:nodeId', async (request, reply) => {
    const params = z.object({ nodeId: z.string().regex(/^[0-9a-fA-F-]{36}$/) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, topicRoute(app, params.data.nodeId));
  });

  // --- session ---------------------------------------------------------------

  server.get('/api/session', async () => ({
    token: sessionToken,
    dataDir: app.store.dataDir,
    today: app.today,
    timeZone: app.clock.timeZone(),
    schemaVersion: app.store.schemaVersion,
    warnings: app.warnings,
    startupBackup: app.startupBackup?.file ?? null,
    // The installed window attaches only to an installed core, never to a copy run from source
    // that happens to hold the same port.
    installed: process.env.ATLAS_PACKAGED === '1',
    // So a window of a newer version can tell this core is the one before it and stop it (by id,
    // after checking the process is an ATLAS core). Loopback only, like the token beside it.
    version: process.env.ATLAS_APP_VERSION ?? null,
    pid: process.pid,
  }));

  server.get('/api/health', async () => {
    const health = app.store.healthCheck();
    const verdict = inspectDataDir(app.store.dataDir);
    return {
      ok: health.ok,
      schemaVersion: app.store.schemaVersion,
      events: health.ok ? health.value.events : 0,
      dataState: verdict.kind,
      backups: listBackupInfo(app.store.dataDir).length,
    };
  });

  // --- setup -----------------------------------------------------------------

  server.get('/api/profile', async () => getProfile(app) ?? {});

  server.post('/api/profile', async (request, reply) => {
    const parsed = body(profileInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return sendId(reply, ensureProfile(app, parsed.value));
  });

  server.get('/api/term', async () => activeTerm(app) ?? {});

  // The term out of the university's published calendar, kept as unconfirmed until checked.
  server.get('/api/term/proposal', async (request, reply) => {
    const parsed = z.object({ university: z.string().regex(/^[a-z]{2,12}$/) }).safeParse(request.query);
    if (!parsed.success) return send(reply, err(atlasError('validation_failed', 'which university?')));
    return { proposal: proposeTerm(app, parsed.data.university) };
  });
  server.post('/api/term/adopt', async (request, reply) => {
    const parsed = body(z.object({ university: z.string().regex(/^[a-z]{2,12}$/) }), request.body ?? {});
    if (isErr(parsed)) return send(reply, parsed);
    return send(reply, adoptProposedTerm(app, parsed.value.university));
  });
  server.get('/api/term/source', async () => ({ source: termSource(app) }));
  server.post('/api/term/source/confirm', async (_request, reply) => send(reply, confirmTermSource(app)));

  server.post('/api/term', async (request, reply) => {
    const schema = termInput.extend({ institutionName: z.string().min(1).max(200).optional() });
    const parsed = body(schema, request.body);
    if (isErr(parsed)) return send(reply, parsed);

    let institutionId: string | null = null;
    if (parsed.value.institutionName) {
      const inst = createInstitution(app, { name: parsed.value.institutionName });
      if (isErr(inst)) return send(reply, inst);
      institutionId = inst.value;
    }
    return sendId(reply, createTerm(app, institutionId, parsed.value));
  });

  server.post('/api/institution', async (request, reply) => {
    const parsed = body(institutionInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return sendId(reply, createInstitution(app, parsed.value));
  });

  // --- courses ---------------------------------------------------------------

  server.get('/api/courses', async () => listCourses(app));

  server.post('/api/courses', async (request, reply) => {
    const parsed = body(courseInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    const term = activeTerm(app);
    return sendId(reply, createCourse(app, term?.id ?? null, parsed.value));
  });

  server.patch('/api/courses/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const parsed = body(coursePatchInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return send(reply, mapOk(updateCourse(app, params.data.id, compact(parsed.value))));
  });

  server.delete('/api/courses/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return send(reply, mapOk(deleteCourse(app, params.data.id)));
  });

  server.get('/api/courses/:id/topics', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return reply.send(listTopics(app, params.data.id));
  });

  server.post('/api/courses/:id/topics', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const parsed = body(topicInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return send(reply, addTopic(app, params.data.id, parsed.value));
  });

  server.post('/api/prerequisites', async (request, reply) => {
    const schema = z.object({ nodeId: z.string().min(1), prerequisiteNodeId: z.string().min(1) });
    const parsed = body(schema, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return send(reply, mapOk(addPrerequisite(app, parsed.value.nodeId, parsed.value.prerequisiteNodeId)));
  });

  // --- assessments -----------------------------------------------------------

  server.get('/api/assessments', async (request) => {
    const query = z.object({ courseId: z.string().optional() }).safeParse(request.query);
    return listAssessments(app, query.success ? query.data.courseId : undefined);
  });

  server.post('/api/courses/:id/assessments', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const parsed = body(assessmentInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return sendId(reply, addAssessment(app, params.data.id, parsed.value));
  });

  server.patch('/api/assessments/:id/date', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const parsed = body(z.object({ scheduledAt: z.string().datetime().nullable() }), request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return send(reply, setAssessmentDate(app, params.data.id, parsed.value.scheduledAt));
  });

  server.patch('/api/assessments/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const parsed = body(assessmentPatchInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    return send(reply, mapOk(updateAssessment(app, params.data.id, compact(parsed.value))));
  });

  server.delete('/api/assessments/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return send(reply, mapOk(deleteAssessment(app, params.data.id)));
  });

  server.get('/api/assessments/:id/readiness', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const readiness = readinessFor(app, params.data.id);
    return readiness ? reply.send(readiness) : reply.code(404).send({ error: 'not_found', message: 'assessment not found' });
  });

  // --- dashboard & mission ---------------------------------------------------

  server.get('/api/dashboard', async () => dashboard(app));
  server.get('/api/academic-state', async () => academicState(app) ?? {});
  server.get('/api/mission', async (_request, reply) => send(reply, todaysMission(app)));
  server.get('/api/runway', async () => runwayView(app));
  server.get('/api/search', async (request) => searchAll(app, (request.query as { q?: unknown }).q));

  server.post('/api/mission/rebuild', async (_request, reply) => send(reply, buildMission(app, true)));

  server.post('/api/tasks/:id/complete', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return send(reply, completeTask(app, params.data.id));
  });

  server.post('/api/tasks/:id/decide', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const body = z.object({ decision: z.enum(['again', 'drop']) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'again or drop' });
    return send(reply, decideTask(app, params.data.id, body.data.decision));
  });

  // --- study -----------------------------------------------------------------

  const attemptInput = z.object({
    nodeId: z.string().min(1),
    taskId: z.string().optional(),
    mode: z.enum(['practice', 'sra', 'exam', 'repair', 'diagnostic']).default('practice'),
    level: z
      .enum(['foundational', 'basic', 'intermediate', 'difficult', 'very_difficult', 'exam', 'extreme', 'transfer'])
      .default('intermediate'),
    dimension: z
      .enum(['recall', 'understanding', 'application', 'problem_solving', 'transfer', 'retention'])
      .default('application'),
    score: z.number().min(0).max(1),
    finalAnswerCorrect: z.boolean(),
    durationMs: z.number().int().min(0).max(86_400_000),
    expectedMs: z.number().int().min(1).max(86_400_000).default(300_000),
    confidence: z.number().min(0).max(1).default(0.9),
    selfConfidence: z.number().min(0).max(1).optional(),
    responseText: z.string().max(20_000).optional(),
    steps: z
      .array(
        z.object({
          ord: z.number().int().min(1).max(200),
          isValid: z.boolean().nullable(),
          nodeId: z.string().optional(),
          text: z.string().max(2000).optional(),
        }),
      )
      .max(200)
      .optional(),
  });

  server.post('/api/attempts', async (request, reply) => {
    const parsed = body(attemptInput, request.body);
    if (isErr(parsed)) return send(reply, parsed);
    const input = parsed.value;
    return send(
      reply,
      recordAttempt(app, {
        // Built explicitly rather than spread: `exactOptionalPropertyTypes` distinguishes an
        // absent key from one set to undefined, and only the former means "leave it alone".
        nodeId: input.nodeId as NodeId,
        mode: input.mode,
        level: input.level,
        dimension: input.dimension,
        score: input.score,
        finalAnswerCorrect: input.finalAnswerCorrect,
        durationMs: input.durationMs,
        expectedMs: input.expectedMs,
        confidence: input.confidence,
        gradedBy: 'student',
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
        ...(input.selfConfidence !== undefined ? { selfConfidence: input.selfConfidence } : {}),
        ...(input.responseText !== undefined ? { responseText: input.responseText } : {}),
        ...(input.steps
          ? {
              steps: input.steps.map((step) => ({
                ord: step.ord,
                isValid: step.isValid,
                ...(step.nodeId ? { nodeId: step.nodeId as NodeId } : {}),
                ...(step.text ? { text: step.text } : {}),
              })),
            }
          : {}),
      }),
    );
  });

  server.get('/api/topics/:id/mastery', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const mastery = loadMastery(app.store, params.data.id as NodeId);
    return reply.send({
      nodeId: mastery.nodeId,
      composite: mastery.composite,
      dimensions: Object.fromEntries(
        Object.entries(mastery.dimensions).map(([k, v]) => [k, v.value]),
      ),
      evidenceCount: mastery.evidenceCount,
      effectiveEvidence: mastery.totalEffectiveEvidence,
      consistency: mastery.consistency,
      integrityFlag: mastery.integrityFlag,
    });
  });

  // --- audit -----------------------------------------------------------------

  server.get('/api/audit', async (request) => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).safeParse(request.query);
    const limit = query.success ? query.data.limit : 50;
    return app.store.db.all(
      `SELECT decision_kind, entity_kind, entity_id, reason, created_at
         FROM ai_decision ORDER BY created_at DESC LIMIT ?`,
      [limit],
    );
  });

  server.get('/api/events', async (request) => {
    const query = z.object({ since: z.coerce.number().int().min(0).default(0) }).safeParse(request.query);
    return app.store.events.since(query.success ? query.data.since : 0, 200);
  });

  // --- data safety -----------------------------------------------------------

  server.get('/api/backups', async () => ({
    dataDir: app.store.dataDir,
    exportDir: defaultExportDir(),
    backups: listBackupInfo(app.store.dataDir).map((b) => ({
      file: b.file,
      createdAt: b.createdAt,
      byteSize: b.byteSize,
      kind: b.kind,
      eventHead: b.eventHead,
    })),
  }));

  server.post('/api/backups', async (_request, reply) => send(reply, createBackup(app.store, 'manual')));

  // A copy outside this computer: the folder, the first copy at once, the weekly one by the scheduler.
  server.get('/api/backup/offsite', async () => offsiteStatus(app));
  server.post('/api/backup/offsite', async (request, reply) => send(reply, setOffsite(app, request.body ?? {})));
  server.post('/api/backup/offsite/copy', async (_request, reply) => send(reply, copyNow(app)));
  server.delete('/api/backup/offsite', async () => stopOffsite(app));

  // Whether a newer ATLAS is out (asked weekly by the scheduler), and the switch for asking.
  server.get('/api/updates', async () => updateStatus(app));

  // The language the window is in, so what a model writes to the student comes in it too.
  server.post('/api/ui/lang', async (request, reply) => send(reply, setStudentLang(app, request.body ?? {})));
  server.post('/api/updates', async (request, reply) => send(reply, setUpdateCheck(app, request.body ?? {})));

  // The data key itself never leaves the store: the desk sees how it is held, and can add a
  // recovery copy under a password of the student's choosing.
  server.get('/api/data/encryption', async () => {
    const status = keyStatus(app.store.dataDir);
    return { encrypted: app.store.key !== null, holder: status.holder, recovery: status.recovery };
  });

  server.post('/api/data/recovery-password', async (request, reply) => {
    const parsed = body(z.object({ password: z.string().min(MIN_PASSPHRASE_LENGTH).max(512) }), request.body ?? {});
    if (isErr(parsed)) return send(reply, parsed);
    if (!app.store.key) return send(reply, err(atlasError('conflict', 'this data folder is not encrypted, so it has no key to keep a copy of')));
    const done = setRecoveryPassword(app.store.dataDir, app.store.key, parsed.value.password);
    if (isErr(done)) return send(reply, done);
    return { recovery: true };
  });

  /**
   * Your work from another computer: an exported bundle, brought in on a fresh start.
   *
   * Only into an empty folder (a bundle is a whole history, not something to merge into another
   * one), only an encrypted bundle (a plain one could have been written by anyone), streamed to a
   * file in the data folder rather than held in memory, and that file removed whatever happens.
   * What the bundle may contain is the import guard's to decide: never a paired phone, a provider
   * setting or a device's own settings.
   */
  server.post('/api/data/import', async (request, reply) => {
    if (studentEventCount(app.store) > 0) {
      return send(reply, err(atlasError('conflict', 'this folder already has work in it — a bundle is brought in only on a fresh start')));
    }
    // A real bundle (a year of PDFs and photos) can be large; how far it may inflate is bounded by
    // its own compressed size (inflateCap in store/export.ts), so a small bomb cannot become gigabytes.
    const part = await request.file({ limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 1, fields: 2, fieldSize: 1024 } });
    if (!part) return send(reply, err(atlasError('validation_failed', 'choose the bundle file')));
    const field = part.fields.passphrase as { value?: unknown } | undefined;
    const passphrase = typeof field?.value === 'string' ? field.value : '';
    const tmp = join(app.store.dataDir, `import-${randomUUID()}.atlasbundle`);
    try {
      await pipeline(part.file, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
      if (part.file.truncated) return send(reply, err(atlasError('validation_failed', 'that file is too large to be an ATLAS bundle')));
      if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
        return send(reply, err(atlasError('validation_failed', 'give the passphrase the bundle was exported with')));
      }
      return send(reply, importBundle(app.store, tmp, { passphrase }));
    } finally {
      rmSync(tmp, { force: true });
    }
  });

  server.post('/api/export', async (request, reply) => {
    // A bundle is the copy that leaves the machine — to OneDrive, a USB stick, or a git
    // remote. Plaintext has to be asked for explicitly; it is never the default.
    const schema = z
      .object({
        passphrase: z.string().min(MIN_PASSPHRASE_LENGTH).max(512).optional(),
        plaintext: z.boolean().default(false),
      })
      .refine((v) => v.passphrase !== undefined || v.plaintext, {
        message: 'supply a passphrase, or set plaintext:true to export unencrypted',
      });

    const parsed = body(schema, request.body ?? {});
    if (isErr(parsed)) return send(reply, parsed);

    const out = join(defaultExportDir(), `atlas-${app.today}.atlasbundle`);
    return send(
      reply,
      exportBundle(
        app.store,
        out,
        parsed.value.passphrase ? { passphrase: parsed.value.passphrase } : {},
      ),
    );
  });
}

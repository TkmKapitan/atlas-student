/**
 * The tutor never hands a lecturer's name to a model: not from the page in front of the student,
 * not from an earlier page (a cover that reads "Prof. Dr. …"), and not from the student's own words.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { isErr, instant, calendarDate, type Clock } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { systemContext } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic, addClassMeeting } from './setup.ts';
import { startStudy, askTutor } from './study.ts';

const NOW = instant('2030-10-03T15:00:00.000Z');
const clock: Clock = { now: () => NOW, timeZone: () => 'UTC', today: () => calendarDate('2030-10-03') };

/** Answers with one fixed reply, and remembers what it was asked. */
class Scripted {
  readonly id = 'scripted';
  readonly local = true;
  readonly capabilities = new Set(['text', 'structured', 'long_context']);
  readonly asked: string[] = [];
  async listModels() {
    return { ok: true as const, value: [] };
  }
  async health() {
    return { status: 'up' as const, models: ['scripted'], checkedAt: NOW };
  }
  async complete(req: { messages: { content: string }[] }) {
    this.asked.push(req.messages.map((m) => m.content).join('\n'));
    return {
      ok: true as const,
      value: { text: 'The integral adds up the pieces.', promptTokens: 5, completionTokens: 5, latencyMs: 1, model: 'scripted', finishReason: 'stop' as const },
    };
  }
  async embed() {
    return { ok: true as const, value: { vectors: [], dimensions: 0, model: 'scripted', latencyMs: 0 } };
  }
}

let app: AtlasApp;
afterEach(() => app?.close());

describe('the tutor and the lecturer’s name', () => {
  it('takes the name out of the cover page, the open page and the question before the model sees them', async () => {
    const model = new Scripted();
    const registry = new ProviderRegistry(0);
    registry.register(model as never).addModels({
      provider: 'scripted', model: 'scripted', roles: ['reasoning', 'light'], capabilities: ['text', 'structured', 'long_context'],
      contextTokens: 32_768, local: true, costInPerMTok: 0, costOutPerMTok: 0, enabled: true,
    } as never);
    const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock, registry });
    if (isErr(opened)) throw new Error(opened.error.message);
    app = opened.value;

    ensureProfile(app, { displayName: 'Test Student', timeZone: 'UTC', dailyCapacityMin: 240, prepMinutes: 45, bufferMinutes: 10 });
    const inst = createInstitution(app, { name: 'Test University' });
    if (isErr(inst)) throw new Error(inst.error.message);
    const term = createTerm(app, inst.value, {
      name: 'Fall 2030', kind: 'fall',
      startsOn: calendarDate('2030-09-16'), endsOn: calendarDate('2031-01-24'), week1StartsOn: calendarDate('2030-09-16'),
    });
    if (isErr(term)) throw new Error(term.error.message);
    const course = createCourse(app, term.value, { title: 'Calculus I', code: 'MAT 1001', priorityWeight: 1 });
    if (isErr(course)) throw new Error(course.error.message);
    const courseId = course.value;
    addClassMeeting(app, courseId, {
      kind: 'lecture', weekday: 2, startMinute: 600, endMinute: 700, locationId: null,
      startsOn: null, endsOn: null, instructor: 'Dr. Öğr. Üyesi Ayşe Kaya Demir',
    });
    const topic = addTopic(app, courseId, { title: 'Integrals', weekNo: 3 });
    if (isErr(topic)) throw new Error(topic.error.message);

    const ctx = systemContext(app.now);
    const document = app.store.repo('document').insert(ctx, {
      course_id: courseId, filename: 'notes.pdf', mime: 'application/pdf', byte_size: 1000,
      blob_hash: 'hash-notes', page_count: 2, ingest_state: 'parsed',
    } as never);
    if (isErr(document)) throw new Error(document.error.message);
    const pages = [
      'Lecture Notes\nCalculus I\nProf. Dr. Ayşe Kaya Demir',
      'Integrals\nThe integral of a function measures accumulated change, and it is defined as a limit of Riemann sums. ' +
        'As Ayşe Kaya Demir puts it in the lectures, refine the partition and the sum settles.',
    ];
    for (const [index, text] of pages.entries()) {
      const page = app.store.repo('document_page').insert(ctx, { document_id: String(document.value.id), page_no: index + 1, text_layer: text } as never);
      if (isErr(page)) throw new Error(page.error.message);
    }

    const started = await startStudy(app, { nodeId: topic.value.nodeId });
    if (isErr(started)) throw new Error(started.error.message);

    const asked = await askTutor(app, {
      sessionId: started.value.id,
      question: 'Ayşe Hoca derste bunu nasıl anlattı, integral neden bir limit?',
      pageNo: 2,
    });
    if (isErr(asked)) throw new Error(asked.error.message);

    expect(model.asked).toHaveLength(1);
    const prompt = model.asked[0] ?? '';
    expect(prompt).toMatch(/Riemann/);
    expect(prompt).toMatch(/the lecturer/);
    expect(prompt).not.toMatch(/Ayşe|Ayse|Kaya|Demir/i);
  });
});

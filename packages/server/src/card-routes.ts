/**
 * Flashcards: made on the desk or the phone, reviewed on either.
 *
 * The phone's routes are the same as the desk's under `/api/mobile`, behind its sealed ticket, plus
 * the pack it carries away (`/api/mobile/cards/pack`), and taking a card out of the deck while
 * reviewing it (users asked for it). That is a soft delete: the card goes to the trash on the
 * desk and can be brought back, so a stolen phone still cannot destroy anything. Listing and
 * editing stay on the desk.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  cardDecks,
  cardMarks,
  cardView,
  cardStats,
  scopeOf,
  undoReview,
  harvestView,
  harvestPending,
  harvestTopic,
  createCard,
  deleteCard,
  listCards,
  phoneCardPack,
  reviewCard,
  reviewQueue,
  storeClip,
  suggestFront,
  updateCard,
} from '@atlas/services';
import { sealedCaller } from './link-seal.ts';

const idParam = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

/** A picture for a card's back: PNG only, its size read from its own header. */
const PNG_MAX_BYTES = 8 * 1024 * 1024;
function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x89504e47) return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function registerCardRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply => reply.code(400).send({ error: 'validation_failed', message });
  const device = (request: FastifyRequest): string | null => sealedCaller(request)?.device?.name ?? null;

  // Desk only: taking an answer back, and how the deck is doing.
  server.post('/api/cards/undo', async (request, reply) => send(reply, undoReview(app, request.body)));
  server.get('/api/cards/stats', async (request) => cardStats(app, scopeOf(request.query)));

  /** Cards ATLAS makes from the week's material: what is done, what is waiting. */
  server.get('/api/cards/harvest', async () => harvestView(app));

  /** Make them now: this week's topics, or every pending one (a long job: it answers when done). */
  server.post('/api/cards/harvest', async (request) => {
    const scope = (request.body as { scope?: unknown } | null)?.scope;
    return { line: await harvestPending(app, { onlyThisWeek: scope !== 'all', budgetMs: 30 * 60_000 }) };
  });

  server.post('/api/cards/harvest/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, await harvestTopic(app, params.data.id));
  });

  for (const api of ['/api', '/api/mobile']) {
    server.get(`${api}/cards/decks`, async () => cardDecks(app));
    server.get(`${api}/cards/queue`, async (request) => reviewQueue(app, request.query));
    server.post(`${api}/cards/review`, async (request, reply) => send(reply, reviewCard(app, request.body, api === '/api' ? 'desk' : device(request))));
    server.post(`${api}/cards`, async (request, reply) => send(reply, createCard(app, request.body)));
    server.post(`${api}/cards/suggest`, async (request, reply) => send(reply, await suggestFront(app, request.body)));
    /** A picture for the back of a card: raw PNG from the desk, a sealed PNG from the phone. */
    server.post(`${api}/cards/image`, { bodyLimit: PNG_MAX_BYTES }, async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) return invalid(reply, 'send the picture as a PNG body');
      const bytes = new Uint8Array(request.body);
      const size = pngSize(bytes);
      if (!size) return invalid(reply, 'that is not a PNG');
      const stored = storeClip(app, bytes, size);
      if (!stored.ok) return send(reply, stored);
      return send(reply, { ok: true, value: { mediaAssetId: stored.value.mediaAssetId, url: `/api/notes/clips/${stored.value.mediaAssetId}` } });
    });
  }

  // ?days=N before a trip (1–14); three days otherwise.
  server.get('/api/mobile/cards/pack', async (request) => {
    const days = Number((request.query as { days?: unknown }).days);
    return phoneCardPack(app, Number.isInteger(days) ? days : undefined);
  });

  /** A card taken out of the deck on the phone (to the desk's trash, recoverable). */
  server.post('/api/mobile/cards/delete', async (request, reply) => {
    const body = z.object({ cardId: z.string().regex(/^[0-9a-fA-F-]{36}$/) }).safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid id');
    return send(reply, deleteCard(app, body.data.cardId));
  });

  /**
   * A card's words changed on the phone. Only the words: a picture is changed at the desk, and
   * the phone's pack carries pictures inlined, which are not what the card stores.
   */
  server.post('/api/mobile/cards/edit', async (request, reply) => {
    const body = z
      .object({
        cardId: z.string().regex(/^[0-9a-fA-F-]{36}$/),
        front: z.string().trim().min(1).max(2000),
        back: z.string().trim().min(1).max(20_000).optional(),
      })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'that is not a change to a card');
    return send(reply, updateCard(app, body.data.cardId, { front: body.data.front, ...(body.data.back !== undefined ? { back: body.data.back } : {}) }));
  });

  // --- the desk's own: the list, a change, a removal -------------------------------------------
  server.get('/api/cards', async (request) => ({ cards: listCards(app, request.query) }));
  server.get('/api/cards/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    const card = cardView(app, params.data.id);
    return card ? card : reply.code(404).send({ error: 'not_found', message: 'no such card' });
  });
  /** Where a document's pages already became cards. */
  server.get('/api/documents/:id/card-marks', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return { marks: cardMarks(app, params.data.id) };
  });
  server.post('/api/cards/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, updateCard(app, params.data.id, request.body));
  });
  server.delete('/api/cards/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, deleteCard(app, params.data.id));
  });
}

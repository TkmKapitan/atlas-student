/**
 * Where the student lives.
 *
 * Its own module because both the day planner and the commute predictor need it, and having
 * either own it made the two import each other. A cycle between two files that both run at
 * request time works until the day one of them grows a top-level constant that depends on the
 * other, and then it fails in a way nobody enjoys diagnosing.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { parseJson } from './util.ts';

export const homeInput = z.object({
  label: z.string().min(1).max(120).default('Home'),
  address: z.string().max(400).nullable().default(null),
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
  /** How the student usually gets to campus. Drives the fallback estimate, nothing else. */
  mode: z.enum(['walk', 'cycle', 'drive', 'transit', 'rideshare']).default('walk'),
});
export type HomeInput = z.infer<typeof homeInput>;

export interface Home extends HomeInput {
  readonly hasCoordinates: boolean;
}

/**
 * Home lives on the profile rather than in `campus_location`.
 *
 * It is not a campus, it is `identity`-class data that must never leave the machine, and the
 * `travel_plan` table already models an origin as free-form JSON rather than as a location
 * reference — so the schema was expecting exactly this.
 */
export function setHome(app: AtlasApp, input: HomeInput): Result<Home, AtlasError> {
  const repo = app.store.repo('student_profile');
  const row = repo.findAll({ limit: 1 })[0];
  if (!row) return err(atlasError('not_found', 'set up a profile before setting a home address'));

  const preferences = parseJson<Record<string, unknown>>(row.preferences_json, {});
  const updated = repo.update(studentContext(app.now), String(row.id), {
    preferences_json: JSON.stringify({ ...preferences, home: input }),
  } as never);
  return isErr(updated) ? updated : ok(toHome(input));
}

export function getHome(app: AtlasApp): Home | null {
  const row = app.store.repo('student_profile').findAll({ limit: 1 })[0];
  if (!row) return null;
  const preferences = parseJson<{ home?: unknown }>(row.preferences_json, {});
  const parsed = homeInput.safeParse(preferences.home);
  return parsed.success ? toHome(parsed.data) : null;
}

const toHome = (input: HomeInput): Home => ({
  ...input,
  hasCoordinates: input.latitude !== null && input.longitude !== null,
});

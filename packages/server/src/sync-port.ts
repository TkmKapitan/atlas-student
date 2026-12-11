/**
 * Syncing with the student's other computers, as the server sees it.
 *
 * The work is done by the launcher (`tools/atlas-run/src/sync-control.ts`), which owns the sync
 * package and the loop; the server only asks it what to show, passes on what the student chose,
 * and lets the computers of the same group read this one's outbox. Kept to this interface so the
 * server never holds a passphrase or a remote of its own.
 */

import type { Result, AtlasError } from '@atlas/contracts';
import type { AtlasApp } from '@atlas/services';

/** The header a computer of the group marks its requests with (sync's NEARBY_HEADER). */
export const NEARBY_REQUEST_HEADER = 'x-atlas-nearby';
/** The header its answers carry (sync's NEARBY_ANSWER_HEADER). */
export const NEARBY_ANSWER_HEADER = 'x-atlas-nearby-answer';

export interface SyncRunView {
  readonly at: string;
  readonly ok: boolean;
  /** One line for the student: what went and came, or what went wrong. */
  readonly line: string;
}

/** A run going now: which way, at which step, how far (see the sync engine's SyncProgress). */
export interface SyncProgressView {
  readonly way: 'folder' | 'git' | 'nearby';
  readonly step: 'look' | 'receive' | 'send' | 'files';
  readonly done: number;
  readonly total: number | null;
  readonly bytes: number;
  /** Seconds since the run began. */
  readonly seconds: number;
}

/** What the student's other computers fetched from this one lately (Nearby). */
export interface SyncServingView {
  readonly batches: number;
  readonly files: number;
  readonly bytes: number;
  readonly seconds: number;
}

export interface SyncView {
  /** Set up on this computer. */
  readonly on: boolean;
  /** Set up, but the passphrase cannot be opened here (a moved data folder): enter it again. */
  readonly needsPassphrase: boolean;
  readonly folder: { readonly dir: string; readonly last: SyncRunView | null } | null;
  readonly git: { readonly url: string; readonly last: SyncRunView | null } | null;
  readonly nearby: {
    readonly last: SyncRunView | null;
    /** Computers of the group heard on this network lately, and those typed in. */
    readonly peers: readonly { readonly address: string; readonly manual: boolean; readonly seenSecondsAgo: number | null }[];
    /** False when the announcement port could not be opened: only typed-in computers are asked. */
    readonly listening: boolean;
    /** Other ATLAS groups (another passphrase) heard on this network: kept apart, never asked. */
    readonly otherGroups?: number;
  } | null;
  readonly everyMinutes: number;
  readonly running: boolean;
  /** How far the run going now is; null when none is. */
  readonly progress?: SyncProgressView | null;
  /** The other computers fetching from this one, while they are. */
  readonly serving?: SyncServingView | null;
  /** Whether git is installed here (a private repository needs it). */
  readonly gitFound: boolean;
  /** This computer's address on the network and its port, to type in on another. */
  readonly here: { readonly addresses: readonly string[]; readonly port: number };
  /** Changes kept from both sides when two computers changed the same thing. */
  readonly conflicts: number;
}

export interface SyncSetup {
  /** Required the first time; left out, the one already kept here is used. */
  readonly passphrase?: string;
  readonly folder: string | null;
  readonly git: string | null;
  readonly nearby: boolean;
  /** Computers typed in, as "192.168.1.50" or "192.168.1.50:4317". */
  readonly peers: readonly string[];
  readonly everyMinutes?: number;
  /**
   * Join even though this computer set up a semester of its own and the others have theirs: both
   * are kept, side by side. Without it, that case is refused and explained (two of each).
   */
  readonly together?: boolean;
  /**
   * In that case, leave this computer's own semester (deleted the way the student deletes one, so
   * it can be brought back) and use the other computers'.
   */
  readonly replace?: boolean;
}

export interface SyncPort {
  view(): SyncView;
  setup(input: SyncSetup): Promise<Result<SyncView, AtlasError>>;
  /** Sync every way that is on, now, and say how it went. */
  now(): Promise<SyncView>;
  /** Stop syncing on this computer and forget the passphrase. What was synced stays. */
  off(): SyncView;
  readonly nearby: {
    /** Whether this computer answers the group at all (Nearby on and a passphrase here). */
    allowed(): boolean;
    /** Whether a request was marked by the group, now, once. */
    authorize(method: string, path: string, header: string | undefined): boolean;
    batchNames(): Promise<string[]>;
    batch(name: string): Promise<Uint8Array | null>;
    file(name: string): Promise<Uint8Array | null>;
    /** The mark this computer puts on an answer, so the asker knows a computer of the group sent it. */
    answer(requestMark: string, body: Uint8Array): string | null;
  };
  /** Begin: called once the server is listening (not when another copy already holds the port). */
  start(): void;
  /** Stop the loop; the last changes are pushed first. */
  close(): Promise<void>;
}

/** Made once the application is open: it needs the store. */
export type SyncPortFactory = (app: AtlasApp) => SyncPort;

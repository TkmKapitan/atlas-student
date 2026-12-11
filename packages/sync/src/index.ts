/**
 * @atlas/sync — encrypted event-log replication.
 *
 * The transport is deliberately dumb and never trusted: it only ever holds ciphertext, so a
 * private GitHub repo, a synced folder and a USB stick are interchangeable.
 */

export { sync, deviceId, buildBatch, applyBatch, encodeBatch, decodeBatch, pickWinner } from './engine.ts';
export type { SyncOptions, SyncResult, ApplyResult, SyncProgress } from './engine.ts';

export { FolderRemote, GitRemote } from './remote.ts';
export { syncBlobs, blobKey, blobName, sealBlob, openBlob, referencedBlobs, UPLOAD_BUDGET_BYTES } from './blobs.ts';
export type { BlobSyncResult } from './blobs.ts';
export type { Remote, GitRemoteOptions } from './remote.ts';

export {
  batchFileName,
  parseBatchName,
  batchSchema,
  BATCH_FORMAT,
  NON_SYNCED_TABLES,
} from './batch.ts';
export type { Batch, BatchRef, SyncEvent, SyncRow } from './batch.ts';

export {
  NearbyRemote,
  NearbyBeacon,
  NonceMemory,
  nearbyKeys,
  askWhoIsHere,
  markRequest,
  checkRequest,
  isPrivateV4,
  parsePeerAddress,
  nearbyFileName,
  nearbyFileNames,
  sealNearbyFile,
  fetchNearbyFiles,
  NEARBY_PORT,
  NEARBY_HEADER,
  NEARBY_ANSWER_HEADER,
  markAnswer,
  checkAnswer,
} from './nearby.ts';
export type { NearbyKeys, Peer, NearbyFilesResult, Distrust } from './nearby.ts';
export { installHome, machineIdentity } from './identity.ts';
export { syncableTables } from './engine.ts';
export { resolveGit } from './remote.ts';

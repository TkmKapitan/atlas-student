export { Db, openDb, type DbOptions, type Row, type SqlValue } from './db.ts';
export { Store, type StoreOptions } from './store.ts';
export {
  defaultDataDir,
  registryPath,
  dbPathFor,
  blobDirFor,
  backupDirFor,
  exportDirFor,
  defaultExportDir,
  ensureDataDirs,
  inspectDataDir,
  guardError,
  listBackups,
  readRegistry,
  lookupRegistry,
  type GuardVerdict,
  type Registry,
  type RegistryEntry,
} from './paths.ts';
export {
  TableRepository,
  columnsOf,
  type DbRow,
  type FindOptions,
  type Timestamped,
} from './repository.ts';
export {
  EventWriter,
  systemContext,
  studentContext,
  aiContext,
  type AtlasEvent,
  type MutationContext,
} from './events.ts';
export { BlobStore, type BlobRef } from './blobs.ts';
export { openAtlas, type OpenOptions, type OpenResult } from './bootstrap.ts';
export {
  createBackup,
  restoreBackup,
  listBackupInfo,
  pruneBackups,
  maybeAutoBackup,
  DEFAULT_RETENTION,
  type BackupInfo,
  type BackupKind,
  type RestoreResult,
  type RetentionPolicy,
} from './backup.ts';
export {
  exportBundle,
  importBundle,
  studentEventCount,
  BUNDLE_FORMAT,
  type BundleManifest,
  type ExportResult,
  type ImportResult,
  type ExportOptions,
} from './export.ts';
export { createTar, readTar, type TarEntry } from './tar.ts';
export {
  encryptBundle,
  decryptBundle,
  isEncryptedBundle,
  MIN_PASSPHRASE_LENGTH,
} from './crypto.ts';
export { migrate, currentVersion, MIGRATIONS, SCHEMA_VERSION, type Migration } from './schema/migrate.ts';
export {
  DATA_CLASS,
  isHardDeletable,
  isEgressForbidden,
  isExported,
} from './schema/data-class.ts';
export * from './keyring.ts';
export * from './os-secret.ts';
export { SecretStore, SECRETS_FILE } from './secrets.ts';

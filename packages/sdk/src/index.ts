import { Auth } from './auth.js';
import { Counters } from './counters.js';
import { Collections } from './db.js';
import { Email } from './email.js';
import { Friends } from './friends.js';
import { Generation } from './generation.js';
import { Keys } from './keys.js';
import { Kv } from './kv.js';
import { Live } from './live.js';
import { Logger } from './logger.js';
import { Native } from './native.js';
import { Photos } from './photos.js';
import { ApiProxy } from './proxy.js';
import { Push } from './push.js';
import { Reports } from './reports.js';
import { Roles } from './roles.js';
import { Rooms } from './rooms.js';
import { Runtime } from './runtime.js';
import type { FasInitOptions } from './types.js';
import { Webhooks } from './webhooks.js';

export type { AuthProvider } from './auth.js';
export type {
  BackupEnvelope,
  BackupExampleHandlers,
  BackupExampleView,
  BackupFailure,
  BackupInspection,
  BackupPreview,
  BackupResult,
  BackupSchema,
  ExportBackupOptions,
  ImportBackupOptions,
  ImportMode,
  ShareOrDownloadOptions,
  TransferHandle,
  TransferSupport,
} from './backup/index.js';
export {
  ABSOLUTE_BACKUP_MAX_BYTES,
  BACKUP_CAPABILITY_NAME,
  BACKUP_ENVELOPE_VERSION,
  BACKUP_FORMAT,
  backupFilename,
  DEFAULT_BACKUP_MAX_BYTES,
  detectTransferSupport,
  exportBackup,
  getBackupCapability,
  importBackup,
  mountBackupExample,
  previewBackup,
  probeBackupCapability,
  registerBackupCapability,
  shareOrDownloadBackup,
} from './backup/index.js';
export type { Collection, CollectionOptions, GeoBBox, QueryOptions, QueryResult } from './db.js';
export { Collections } from './db.js';
export type { Friend, FriendSearchResult, FriendshipStatus } from './friends.js';
export type {
  ContributeOptions,
  GenerationArtifact,
  GenerationAttempt,
  GenerationAttemptRecord,
  GenerationCatalogueEntry,
  GenerationContributor,
  GenerationEndReason,
  GenerationFormat,
  GenerationJob,
  GenerationJobDetail,
  GenerationJobSummary,
  GenerationLease,
  GenerationModel,
  GenerationOpenApp,
  GenerationOpenSet,
  GenerationReport,
  GenerationReview,
  GenerationSet,
  GenerationSetOptions,
  GenerationSetSummary,
  GenerationSubmission,
  GenerationSubmissionStatus,
  SpeechClip,
  SpeechInput,
  SpeechLibraryClip,
  SpeechListOptions,
  SpeechListResult,
  SpeechProfile,
} from './generation.js';
export {
  Generation,
  GenerationError,
  generationRetryDelay,
  generationVoices,
} from './generation.js';
export { Live } from './live.js';
export type { LiveChannel } from './live-channel.js';
export type { LiveSync } from './live-sync.js';
export type {
  LiveJoinOptions,
  LiveMessage,
  LivePeer,
  LiveReceiver,
  LiveSnapshot,
  LiveState,
  LiveSyncOptions,
  LiveTransferInfo,
  LiveTransferOptions,
} from './live-types.js';
export {
  LIVE_IDLE_MS,
  LIVE_MAX_FRAME_BYTES,
  LIVE_MAX_TRANSFER_BYTES,
  LIVE_SESSION_MS,
  LIVE_TRANSFER_TIMEOUT_MS,
  LiveError,
} from './live-types.js';
export type { NativeCursor, NativePoint, NativeStatus } from './native.js';
export type { Photo } from './photos.js';
export { PHOTO_LIMITS, Photos, preparePhoto } from './photos.js';
export { type ProxyDiagnostics, ProxyNoGrantError, ProxyRequestError } from './proxy.js';
export type {
  PushIsSupported,
  PushReminder,
  PushScheduleOptions,
  PushSupportReason,
  PushWhen,
} from './push.js';
export {
  PushNotConfiguredError,
  PushNotSignedInError,
  PushNotSupportedError,
  PushPermissionDeniedError,
} from './push.js';
export type { ReportInput, ReportReason, ReportResult } from './reports.js';
export type { DefaultRole, RoleAssignment } from './roles.js';
export { DEFAULT_ROLES } from './roles.js';
export type { ConnectionState, JoinOptions, Room, RoomMessage, RoomPeer } from './rooms.js';
export type {
  RuntimeAvailabilityOptions,
  RuntimeExposeOptions,
  RuntimeSchema,
  RuntimeStatus,
  RuntimeTool,
  RuntimeToolContext,
  RuntimeToolDefinition,
} from './runtime.js';
export {
  RUNTIME_AVAILABILITY_LIMITS,
  RUNTIME_LIMITS,
  Runtime,
  RuntimeAvailability,
  RuntimeError,
  RuntimeSession,
} from './runtime.js';
export type { DataAccessModel, FasInitOptions, Unsubscribe, User } from './types.js';
// React-dependent exports (useVoiceInput, UseVoiceInputReturn) live in the
// './hooks' subpath, NOT this barrel. Re-exporting them here forced the main
// entry to statically import 'react' — an *optional* peer dep — so any
// non-React consumer doing `import { initApp } from '@freeappstore/sdk'`
// crashed with ERR_MODULE_NOT_FOUND: react. See prod-smoke steps 2 & 6.

/** Root SDK instance — provides auth, kv, collections, counters, rooms, proxy, push and the other sub-clients. */
export class FreeAppStore {
  /** The id passed to `initApp`; also the app's FreeAppStore listing slug. */
  readonly appId: string;
  readonly auth: Auth;
  readonly kv: Kv;
  readonly collections: Collections;
  readonly counters: Counters;
  readonly rooms: Rooms;
  readonly live: Live;
  readonly runtime: Runtime;
  readonly proxy: ApiProxy;
  readonly roles: Roles;
  readonly keys: Keys;
  readonly email: Email;
  readonly log: Logger;
  readonly webhooks: Webhooks;
  readonly friends: Friends;
  readonly push: Push;
  readonly photos: Photos;
  readonly native: Native;
  readonly generation: Generation;
  readonly reports: Reports;

  constructor(opts: FasInitOptions) {
    const apiBase = opts.apiBase ?? 'https://api.freeappstore.online';
    this.appId = opts.appId;
    this.auth = new Auth(opts.appId, apiBase);
    this.kv = new Kv(opts.appId, apiBase, this.auth);
    this.collections = new Collections(opts.appId, apiBase, this.auth);
    this.counters = new Counters(opts.appId, apiBase, this.auth);
    this.rooms = new Rooms(opts.appId, apiBase, this.auth);
    this.live = new Live(opts.appId, apiBase, this.auth);
    this.runtime = new Runtime(opts.appId, apiBase, this.auth);
    this.proxy = new ApiProxy(opts.appId, apiBase, this.auth);
    this.roles = new Roles(opts.appId, apiBase, this.auth);
    this.keys = new Keys(opts.appId, apiBase, this.auth);
    this.email = new Email(opts.appId, apiBase, this.auth);
    this.log = new Logger(opts.appId, apiBase, this.auth);
    this.webhooks = new Webhooks(opts.appId, apiBase, this.auth);
    this.friends = new Friends(opts.appId, apiBase, this.auth);
    this.push = new Push(opts.appId, apiBase, this.auth);
    this.photos = new Photos(opts.appId, apiBase, this.auth);
    this.native = new Native(opts.appId, apiBase, this.auth);
    this.generation = new Generation(opts.appId, apiBase, this.auth);
    this.reports = new Reports(opts.appId, apiBase, this.auth);
  }
}

/** Create a new FreeAppStore SDK instance for the given app. */
export function initApp(opts: FasInitOptions): FreeAppStore {
  return new FreeAppStore(opts);
}

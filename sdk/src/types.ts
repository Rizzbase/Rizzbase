export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type Operator = "==" | "!=" | ">" | ">=" | "<" | "<=";
export type OrderDirection = "asc" | "desc";
export interface Yap<T = JsonValue> { id: string; data: T }
export interface YapInput<T = JsonValue> { id: string; data: T }
export type BatchMutation =
  | { operation: "lobby.create"; lobbyId: string; name: string }
  | { operation: "lobby.update"; lobbyId: string; name: string }
  | { operation: "lobby.delete"; lobbyId: string }
  | { operation: "yap.create"; lobbyId: string; yapId: string; data: JsonValue }
  | { operation: "yap.update"; lobbyId: string; yapId: string; data: JsonValue }
  | { operation: "yap.delete"; lobbyId: string; yapId: string }
  // Neutral aliases for the same mutations. They are mapped to the
  // lobby and yap operations above before reaching the engine.
  | { operation: "collection.create"; collectionId: string; name: string }
  | { operation: "collection.update"; collectionId: string; name: string }
  | { operation: "collection.delete"; collectionId: string }
  | { operation: "document.create"; collectionId: string; documentId: string; data: JsonValue }
  | { operation: "document.update"; collectionId: string; documentId: string; data: JsonValue }
  | { operation: "document.delete"; collectionId: string; documentId: string };
export interface IndexDefinition { name: string; fieldPath: string }
export interface QueryPage<T = JsonValue> { yaps: Yap<T>[]; nextCursor: string }
export interface Lobby {
  id: string;
  name: string;
  createdAt: string;
  yaps: Record<string, JsonValue>;
}
/** Neutral alias for Lobby. The underlying shape is unchanged. */
export type Collection = Lobby;
/** Neutral alias for Yap. The underlying shape is unchanged. */
export type Document<T = JsonValue> = Yap<T>;
/** Neutral alias for YapInput. The underlying shape is unchanged. */
export type DocumentInput<T = JsonValue> = YapInput<T>;
/** Neutral alias for QueryPage. The underlying shape is unchanged. */
export type DocumentQueryPage<T = JsonValue> = QueryPage<T>;
export interface Project {
  version: number;
  projectId?: string;
  name: string;
  createdAt: string;
  lobbies: Record<string, Lobby>;
  events?: Event[];
  sync?: ProjectSync;
}
export interface Event<T = JsonValue> {
  id: string;
  kind: string;
  source?: string;
  createdAt: string;
  data: T;
}
export interface EventQueryOptions {
  kind?: string;
  source?: string;
  limit?: number;
  cursor?: string;
}
export interface EventPage<T = JsonValue> {
  events: Event<T>[];
  nextCursor: string;
}
export type TimeSeriesTimestamp = string | number | Date;
export type TimeSeriesAggregateKind = "count" | "sum" | "avg" | "min" | "max" | "first" | "last";
export interface TimeSeriesCollection {
  id: string;
  name: string;
  createdAt: string;
  retentionMs?: number;
  pointCount: number;
}
export interface TimeSeriesPoint {
  series: string;
  metric?: string;
  tags?: Record<string, string>;
  timestamp: string;
  value: number;
}
export interface TimeSeriesPointInput {
  series: string;
  metric?: string;
  tags?: Record<string, string>;
  timestamp: TimeSeriesTimestamp;
  value: number;
}
export interface CreateTimeSeriesOptions {
  retentionMs?: number;
}
export interface TimeSeriesQueryOptions {
  series?: string;
  metric?: string;
  tags?: Record<string, string>;
  from?: TimeSeriesTimestamp;
  to?: TimeSeriesTimestamp;
  limit?: number;
  order?: OrderDirection;
}
export interface TimeSeriesAggregateOptions extends TimeSeriesQueryOptions {
  aggregate: TimeSeriesAggregateKind;
}
export interface TimeSeriesDownsampleOptions extends TimeSeriesQueryOptions {
  bucketMs: number;
  aggregate: TimeSeriesAggregateKind;
}
export interface TimeSeriesAggregate {
  aggregate: TimeSeriesAggregateKind;
  count: number;
  value?: number;
  firstAt?: string;
  lastAt?: string;
}
export interface TimeSeriesBucket {
  start: string;
  end: string;
  aggregate: TimeSeriesAggregateKind;
  count: number;
  value: number;
}
export interface ProjectSync {
  ownerPublicKey: number[];
  membershipHistory: unknown[];
  operations: SyncOperation[];
  conflicts?: SyncConflict[];
}
export interface SyncIdentityInfo {
  actorId: string;
  signingPublicKey: number[];
  encryptionPublicKey: number[];
  identityEnvelope: number[];
}
export interface SyncOperation {
  projectId: string;
  membershipEpoch: number;
  id: { actor: string; sequence: number };
  key: string;
  clock: Record<string, number>;
  encryptedValue?: number[];
  deleted?: boolean;
  signature?: number[];
}
export interface SyncConflict {
  key: string;
  operations: SyncOperation[];
}
export interface LockMetadata {
  pid: number;
  hostname: string;
  startedAt: string;
  engineVersion: string;
  token: string;
}
export interface LockDiagnostics {
  present: boolean;
  state: "active" | "stale" | "unknown" | "";
  ageMs?: number;
  metadata?: LockMetadata;
  problem?: string;
}
export interface DoctorReport {
  exists: boolean;
  regular: boolean;
  paged: boolean;
  readable: boolean;
  encodedSize: number;
  formatVersion: number;
  formatValid: boolean;
  permissions?: string;
  lock: LockDiagnostics;
  tempFiles: string[];
  engineVersion: string;
  formatCompatible: boolean;
  projectValid?: boolean;
  projectCheckReason?: string;
  problems: string[];
}
export interface Filter { field: string; operator: Operator; value: JsonValue }
export interface OrderBy { field: string; direction: OrderDirection }
export interface QueryOptions { where?: readonly Filter[]; orderBy?: OrderBy; limit?: number; cursor?: string }
export interface RetryOptions {
  /** Total calls for retry-safe read operations, including the first attempt. Default: 3. */
  maxAttempts?: number;
  /** Full-jitter exponential-backoff base. Default: 75 ms. */
  baseDelayMs?: number;
  /** Maximum backoff delay. Default: 1000 ms. */
  maxDelayMs?: number;
  /** Maximum additional retry time after the first timeout, including calls and backoff. Default: 2000 ms. */
  totalBudgetMs?: number;
  /** Maximum engine-side wait to acquire a write lock. Default: 1000 ms and less than timeoutMs. */
  lockWaitMs?: number;
}
export interface CloudProject {
  id: string;
  name: string;
  sizeBytes: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  role?: CloudRole;
}
export interface CloudKey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  /** The plain key. Present only on the object createKey returns, in the
   * moment it is created, and never again. Keys are account keys, not
   * project scoped keys, so keep them on a server. */
  apiKey?: string;
}
export interface CloudUsage {
  projectCount: number;
  projectLimit: number;
  storageBytes: number;
  storageLimitBytes: number;
}
export interface CloudSyncWork {
  path: string;
  version: number;
  pulled: boolean;
}
export interface CloudSyncResult {
  startingVersion: number;
  pulled: boolean;
  version: number;
}
/** One encrypted change pack as the cloud orders it. The pack bytes are
 * ciphertext sealed on the sending device. The cloud holds routing facts
 * only and never record content. */
export interface CloudPack {
  id: string;
  projectId: string;
  baseVersion: number;
  version: number;
  deviceId: string;
  sizeBytes: number;
  createdAt?: string;
}
export interface CloudObject {
  id: string;
  projectId: string;
  sizeBytes: number;
  createdAt?: string;
  updatedAt?: string;
}
export type CloudRole = "owner" | "editor" | "viewer";
export interface CloudMember {
  userId: string;
  email: string;
  role: CloudRole;
  createdAt?: string;
}
export interface RizzbaseCloudOptions {
  /** API key for the cloud account. Takes precedence over RIZZBASE_CLOUD_API_KEY. */
  apiKey?: string;
  /** API base URL. Takes precedence over RIZZBASE_CLOUD_URL. Default: https://api.rizzbase.tech */
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Default: 60000. */
  timeoutMs?: number;
}
export interface RizzbaseOptions {
  /** Explicit trusted executable; takes precedence over RIZZBASE_BINARY and PATH. */
  binaryPath?: string;
  /** Per-process timeout, default 30 seconds. */
  timeoutMs?: number;
  /** Safe retry and lock-wait policy. Writes are never replayed after timeout. */
  retry?: RetryOptions;
}

export interface ForeignKey { field: string; referencedLobbyId: string; referencedField?: string; onDelete?: "restrict" }
export interface Relation { name: string; fromLobbyId: string; fromField: string; toLobbyId: string; toField?: string }
export interface RelationalSchema { lobbyId: string; required?: string[]; unique?: string[]; foreignKeys?: ForeignKey[]; relations?: Relation[] }
export type AggregateKind = "count" | "sum" | "avg" | "min" | "max";
export interface AggregateOptions { where?: Filter[]; field?: string; aggregate: AggregateKind; groupBy?: string }
export interface AggregateResult { group?: JsonValue; aggregate: AggregateKind; count: number; value?: number }
export interface JoinOptions { relation?: string; spec?: Relation; type?: "inner" | "left"; query?: QueryOptions; offset?: number }
export interface JoinRow<L = JsonValue, R = JsonValue> { left: Yap<L>; right?: Yap<R> }

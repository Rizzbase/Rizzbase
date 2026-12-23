import { link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { ensureCompatibleEngine, resolveBinary } from "./binary.js";
import { RizzbaseError } from "./errors.js";
import { callEngine } from "./transport.js";
import type { AggregateOptions, AggregateResult, BatchMutation, Collection, CreateTimeSeriesOptions, DoctorReport, Document, DocumentInput, DocumentQueryPage, Event, EventPage, EventQueryOptions, Filter, IndexDefinition, JoinOptions, JoinRow, JsonValue, Lobby, Operator, OrderDirection, Project, QueryOptions, QueryPage, RelationalSchema, RetryOptions, RizzbaseOptions, SyncIdentityInfo, TimeSeriesAggregate, TimeSeriesAggregateOptions, TimeSeriesBucket, TimeSeriesCollection, TimeSeriesDownsampleOptions, TimeSeriesPoint, TimeSeriesPointInput, TimeSeriesQueryOptions, TimeSeriesTimestamp, Yap, YapInput } from "./types.js";
export { RizzbaseCloud } from "./cloud.js";
export { RizzbaseError } from "./errors.js";
export { installEngine } from "./install.js";
export type { ErrorCode } from "./errors.js";
export type { InstallEngineOptions } from "./install.js";
export type { AggregateKind, AggregateOptions, AggregateResult, BatchMutation, CloudKey, CloudMember, CloudObject, CloudPack, CloudProject, CloudRole, CloudSyncResult, CloudSyncWork, CloudUsage, Collection, CreateTimeSeriesOptions, DoctorReport, Document, DocumentInput, DocumentQueryPage, Event, EventPage, EventQueryOptions, Filter, ForeignKey, IndexDefinition, JoinOptions, JoinRow, JsonValue, JsonPrimitive, LockDiagnostics, LockMetadata, Lobby, Operator, OrderBy, OrderDirection, Project, ProjectSync, QueryOptions, QueryPage, Relation, RelationalSchema, RetryOptions, RizzbaseCloudOptions, RizzbaseOptions, SyncConflict, SyncIdentityInfo, SyncOperation, TimeSeriesAggregate, TimeSeriesAggregateKind, TimeSeriesAggregateOptions, TimeSeriesBucket, TimeSeriesCollection, TimeSeriesDownsampleOptions, TimeSeriesPoint, TimeSeriesPointInput, TimeSeriesQueryOptions, TimeSeriesTimestamp, Yap, YapInput } from "./types.js";

const MAX_BACKUP_SIZE = 64 << 20;
const READ_OPERATIONS = new Set(["open", "lobby.list", "yap.get", "yap.list", "yap.query", "event.list", "event.query", "index.list", "relation.schema.get", "relation.schema.list", "yap.aggregate", "yap.join", "timeseries.list", "timeseries.query", "timeseries.latest", "timeseries.aggregate", "timeseries.downsample"]);
const WRITE_OPERATIONS = new Set(["create.paged", "project.migrate", "project.batch", "lobby.create", "lobby.delete", "yap.create", "yap.bulkCreate", "yap.update", "yap.delete", "sync.initialize", "event.append", "timeseries.create", "timeseries.delete", "timeseries.append", "timeseries.prune", "relation.schema.set", "relation.schema.delete"]);
const sleep = (delayMs: number) => new Promise(resolve => setTimeout(resolve, delayMs));

function normalizeRetryOptions(options: RetryOptions | undefined, timeoutMs: number) {
  if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options))) {
    invalid("retry must be an options object.");
  }
  const retry = options ?? {};
  const allowed = new Set(["maxAttempts", "baseDelayMs", "maxDelayMs", "totalBudgetMs", "lockWaitMs"]);
  for (const key of Object.keys(retry)) {
    if (!allowed.has(key)) invalid(`Unknown retry option: ${key}.`);
  }
  const maxAttempts = retry.maxAttempts ?? 3;
  const baseDelayMs = retry.baseDelayMs ?? 75;
  const maxDelayMs = retry.maxDelayMs ?? 1000;
  const totalBudgetMs = retry.totalBudgetMs ?? Math.min(2000, Math.max(0, timeoutMs - 1));
  const lockWaitMs = retry.lockWaitMs ?? Math.min(1000, Math.max(0, timeoutMs - 1));
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) invalid("retry.maxAttempts must be an integer from 1 to 10.");
  if (!Number.isSafeInteger(baseDelayMs) || baseDelayMs < 0) invalid("retry.baseDelayMs must be a non-negative integer.");
  if (!Number.isSafeInteger(maxDelayMs) || maxDelayMs < baseDelayMs) invalid("retry.maxDelayMs must be an integer at least baseDelayMs.");
  if (!Number.isSafeInteger(totalBudgetMs) || totalBudgetMs < 0 || totalBudgetMs >= timeoutMs) invalid("retry.totalBudgetMs must be non-negative and less than timeoutMs.");
  if (!Number.isSafeInteger(lockWaitMs) || lockWaitMs < 0 || lockWaitMs >= timeoutMs) invalid("retry.lockWaitMs must be non-negative and less than timeoutMs.");
  return { maxAttempts, baseDelayMs, maxDelayMs, totalBudgetMs, lockWaitMs };
}

function invalid(message: string): never {
  throw new RizzbaseError(message, "INVALID_ARGUMENT");
}

function validateJson(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object" || value === null) invalid("Yaps and filter values must contain only JSON values.");
  if (ancestors.has(value)) invalid("Circular JSON values are not supported.");
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    invalid("Use plain JSON objects, not class instances.");
  }
  ancestors.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) validateJson(value[i], ancestors);
  } else {
    if (Object.getOwnPropertySymbols(value).length) invalid("JSON objects cannot have symbol keys.");
    for (const item of Object.values(value)) validateJson(item, ancestors);
  }
  ancestors.delete(value);
}

function validateQuery(options: QueryOptions): void {
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 0)) invalid("limit must be a non-negative safe integer.");
  if (options.cursor !== undefined && (typeof options.cursor !== "string" || options.cursor.length > 4096)) invalid("cursor must be a string no longer than 4096 characters.");
  if (options.where !== undefined && !Array.isArray(options.where)) invalid("where must be an array of filters.");
  for (const filter of options.where ?? []) {
    if (!filter || typeof filter.field !== "string" || filter.field.split(".").some((segment: string) => !segment.trim())) invalid("Query fields must have non-empty path segments.");
    if (!["==", "!=", ">", ">=", "<", "<="].includes(filter.operator)) invalid(`Invalid query operator: ${String(filter.operator)}.`);
    validateJson(filter.value);
  }
  if (options.orderBy !== undefined) {
    if (!options.orderBy || typeof options.orderBy.field !== "string" || options.orderBy.field.split(".").some(segment => !segment.trim())) {
      invalid("orderBy field must have non-empty path segments.");
    }
    if (options.orderBy.direction !== "asc" && options.orderBy.direction !== "desc") {
      invalid("orderBy direction must be asc or desc.");
    }
  }
}

const TIME_SERIES_AGGREGATES = new Set(["count", "sum", "avg", "min", "max", "first", "last"]);

function validatePlainOptions(options: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!options || typeof options !== "object" || Array.isArray(options) ||
    (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)) {
    invalid(`${label} must be an options object.`);
  }
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) invalid(`Unknown ${label} option: ${key}.`);
  }
  return options as Record<string, unknown>;
}

function validateTimeSeriesId(timeSeriesId: string): string {
  if (typeof timeSeriesId !== "string" || !timeSeriesId.trim() || Buffer.byteLength(timeSeriesId) > 128) {
    invalid("Time series IDs must be between 1 and 128 bytes.");
  }
  return timeSeriesId;
}

function validateTimeSeriesName(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value) > 256) {
    invalid(`${label} must be between 1 and 256 bytes.`);
  }
  return value;
}

function validateTimeSeriesTags(tags: Record<string, string> | undefined): Record<string, string> | undefined {
  if (tags === undefined) return undefined;
  if (!tags || typeof tags !== "object" || Array.isArray(tags) ||
    (Object.getPrototypeOf(tags) !== Object.prototype && Object.getPrototypeOf(tags) !== null)) {
    invalid("Time series tags must be a plain object.");
  }
  const entries = Object.entries(tags);
  if (entries.length > 32) invalid("Time series tags must have at most 32 entries.");
  const normalized: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!key.trim() || Buffer.byteLength(key) > 128) invalid("Time series tag names must be between 1 and 128 bytes.");
    if (typeof value !== "string" || Buffer.byteLength(value) > 256) invalid("Time series tag values must be strings of at most 256 bytes.");
    normalized[key] = value;
  }
  return normalized;
}

function normalizeTimeSeriesTimestamp(value: TimeSeriesTimestamp, label: string): string {
  let date: Date;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid(`${label} must be a valid timestamp.`);
    date = new Date(value);
  } else if (typeof value === "string" && value.trim()) {
    date = new Date(value);
  } else {
    invalid(`${label} must be a valid timestamp.`);
  }
  if (Number.isNaN(date.getTime())) invalid(`${label} must be a valid timestamp.`);
  return date.toISOString();
}

function normalizeTimeSeriesPoint(point: TimeSeriesPointInput): TimeSeriesPoint {
  if (!point || typeof point !== "object" || Array.isArray(point) ||
    (Object.getPrototypeOf(point) !== Object.prototype && Object.getPrototypeOf(point) !== null)) {
    invalid("Each time series point must be a plain object.");
  }
  for (const key of Object.keys(point)) {
    if (!["series", "metric", "tags", "timestamp", "value"].includes(key)) invalid(`Unknown time series point field: ${key}.`);
  }
  const series = validateTimeSeriesName(point.series, "Time series series names");
  const metric = point.metric === undefined ? undefined : validateTimeSeriesName(point.metric, "Time series metric names");
  const tags = validateTimeSeriesTags(point.tags);
  if (typeof point.value !== "number" || !Number.isFinite(point.value)) invalid("Time series point values must be finite numbers.");
  const normalized: TimeSeriesPoint = {
    series,
    timestamp: normalizeTimeSeriesTimestamp(point.timestamp, "Time series point timestamp"),
    value: point.value,
  };
  if (metric !== undefined) normalized.metric = metric;
  if (tags !== undefined) normalized.tags = tags;
  return normalized;
}

function normalizeTimeSeriesQuery(
  options: TimeSeriesQueryOptions,
  extraAllowed: readonly string[] = [],
): Record<string, unknown> {
  const allowed = ["series", "metric", "tags", "from", "to", "limit", "order", ...extraAllowed];
  validatePlainOptions(options, allowed, "time series query");
  const normalized: Record<string, unknown> = {};
  if (options.series !== undefined) normalized.series = validateTimeSeriesName(options.series, "Time series series names");
  if (options.metric !== undefined) normalized.metric = validateTimeSeriesName(options.metric, "Time series metric names");
  const tags = validateTimeSeriesTags(options.tags);
  if (tags !== undefined) normalized.tags = tags;
  const from = options.from === undefined ? undefined : normalizeTimeSeriesTimestamp(options.from, "Time series query from");
  const to = options.to === undefined ? undefined : normalizeTimeSeriesTimestamp(options.to, "Time series query to");
  if (from !== undefined && to !== undefined && from > to) invalid("Time series query from must not be after to.");
  if (from !== undefined) normalized.from = from;
  if (to !== undefined) normalized.to = to;
  if (options.limit !== undefined) {
    if (!Number.isSafeInteger(options.limit) || options.limit < 0) invalid("Time series query limit must be a non negative safe integer.");
    normalized.limit = options.limit;
  }
  if (options.order !== undefined) {
    if (options.order !== "asc" && options.order !== "desc") invalid("Time series query order must be asc or desc.");
    normalized.order = options.order;
  }
  return normalized;
}

function validateTimeSeriesAggregate(value: unknown): string {
  if (typeof value !== "string" || !TIME_SERIES_AGGREGATES.has(value)) {
    invalid("Time series aggregate must be one of count, sum, avg, min, max, first or last.");
  }
  return value;
}

function exportError(error: unknown): RizzbaseError {
  if (error instanceof RizzbaseError) return error;
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "EEXIST") return new RizzbaseError("Backup destination already exists; choose a new file path.", "FILE_EXISTS", { cause: error });
  if (code === "ENOENT") return new RizzbaseError("Backup destination directory does not exist.", "FILE_NOT_FOUND", { cause: error });
  if (code === "EACCES" || code === "EPERM") return new RizzbaseError("Permission denied while writing the backup.", "PERMISSION_DENIED", { cause: error });
  return new RizzbaseError("Could not export the Project to a JSON backup.", "EXPORT_FAILED", { cause: error });
}

type CanonicalBatchMutation =
  | { operation: "lobby.create"; lobbyId: string; name: string }
  | { operation: "lobby.update"; lobbyId: string; name: string }
  | { operation: "lobby.delete"; lobbyId: string }
  | { operation: "yap.create"; lobbyId: string; yapId: string; data: JsonValue }
  | { operation: "yap.update"; lobbyId: string; yapId: string; data: JsonValue }
  | { operation: "yap.delete"; lobbyId: string; yapId: string };

function validateBatchMutations(mutations: readonly BatchMutation[]): CanonicalBatchMutation[] {
  if (!Array.isArray(mutations) || mutations.length === 0 || mutations.length > 100) {
    invalid("mutations must be a non-empty array of at most 100 items.");
  }
  const definitions: Record<string, {
    canonical: CanonicalBatchMutation["operation"];
    collectionField: string;
    documentField?: string;
    allowed: string[];
  }> = {
    "lobby.create": { canonical: "lobby.create", collectionField: "lobbyId", allowed: ["operation", "lobbyId", "name"] },
    "lobby.update": { canonical: "lobby.update", collectionField: "lobbyId", allowed: ["operation", "lobbyId", "name"] },
    "lobby.delete": { canonical: "lobby.delete", collectionField: "lobbyId", allowed: ["operation", "lobbyId"] },
    "yap.create": { canonical: "yap.create", collectionField: "lobbyId", documentField: "yapId", allowed: ["operation", "lobbyId", "yapId", "data"] },
    "yap.update": { canonical: "yap.update", collectionField: "lobbyId", documentField: "yapId", allowed: ["operation", "lobbyId", "yapId", "data"] },
    "yap.delete": { canonical: "yap.delete", collectionField: "lobbyId", documentField: "yapId", allowed: ["operation", "lobbyId", "yapId"] },
    "collection.create": { canonical: "lobby.create", collectionField: "collectionId", allowed: ["operation", "collectionId", "name"] },
    "collection.update": { canonical: "lobby.update", collectionField: "collectionId", allowed: ["operation", "collectionId", "name"] },
    "collection.delete": { canonical: "lobby.delete", collectionField: "collectionId", allowed: ["operation", "collectionId"] },
    "document.create": { canonical: "yap.create", collectionField: "collectionId", documentField: "documentId", allowed: ["operation", "collectionId", "documentId", "data"] },
    "document.update": { canonical: "yap.update", collectionField: "collectionId", documentField: "documentId", allowed: ["operation", "collectionId", "documentId", "data"] },
    "document.delete": { canonical: "yap.delete", collectionField: "collectionId", documentField: "documentId", allowed: ["operation", "collectionId", "documentId"] },
  };
  const normalized: CanonicalBatchMutation[] = [];
  for (const mutation of mutations) {
    if (!mutation || typeof mutation !== "object" || Array.isArray(mutation) ||
      (Object.getPrototypeOf(mutation) !== Object.prototype && Object.getPrototypeOf(mutation) !== null)) {
      invalid("Each batch mutation must be a plain object.");
    }
    const item = mutation as unknown as Record<string, unknown>;
    const operation = item.operation;
    const definition = typeof operation === "string" ? definitions[operation] : undefined;
    if (!definition) invalid("Unsupported batch mutation operation.");
    for (const key of Object.keys(mutation)) {
      if (!definition.allowed.includes(key)) invalid(`Unexpected field in ${String(operation)}: ${key}.`);
    }
    for (const key of definition.allowed) {
      if (!(key in mutation)) invalid(`${String(operation)} requires ${key}.`);
    }
    const neutral = String(operation).startsWith("collection.") || String(operation).startsWith("document.");
    const lobbyId = item[definition.collectionField];
    if (typeof lobbyId !== "string" || !lobbyId.trim() || Buffer.byteLength(lobbyId) > 128) {
      invalid(`${neutral ? "Collection" : "Lobby"} IDs must be between 1 and 128 bytes.`);
    }
    if (definition.canonical === "lobby.delete") {
      normalized.push({ operation: definition.canonical, lobbyId });
    } else if (definition.canonical === "lobby.create" || definition.canonical === "lobby.update") {
      if (typeof item.name !== "string" || !item.name.trim() || Buffer.byteLength(item.name) > 256) {
        invalid(`${neutral ? "Collection" : "Lobby"} names must be between 1 and 256 bytes.`);
      }
      normalized.push({ operation: definition.canonical, lobbyId, name: item.name });
    } else {
      const yapId = item[definition.documentField!];
      if (typeof yapId !== "string" || !yapId.trim() || Buffer.byteLength(yapId) > 128) {
        invalid(`${neutral ? "Document" : "Yap"} IDs must be between 1 and 128 bytes.`);
      }
      if (definition.canonical === "yap.delete") {
        normalized.push({ operation: definition.canonical, lobbyId, yapId });
      } else {
        validateJson(item.data);
        normalized.push({ operation: definition.canonical, lobbyId, yapId, data: item.data as JsonValue });
      }
    }
  }
  return normalized;
}

function validateIndexName(name: string): void {
  if (typeof name !== "string" || name.length > 64 || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) {
    invalid("Index name must be 1 to 64 ASCII letters, digits, underscores, or hyphens and start with a letter.");
  }
}

function validateIndexFieldPath(fieldPath: string): void {
  if (typeof fieldPath !== "string" || Buffer.byteLength(fieldPath) < 1 || Buffer.byteLength(fieldPath) > 256) {
    invalid("Index field path must be 1 to 256 bytes.");
  }
  const segments = fieldPath.split(".");
  if (segments.length > 8) invalid("Index field path must have at most 8 segments.");
  for (const segment of segments) {
    if (Buffer.byteLength(segment) < 1 || Buffer.byteLength(segment) > 64 || segment.trim() !== segment) {
      invalid("Each index field path segment must be 1 to 64 bytes without surrounding whitespace.");
    }
  }
}

export class Rizzbase {
  readonly path: string;
  #passphrase: string;
  #options: RizzbaseOptions;
  #retry: ReturnType<typeof normalizeRetryOptions>;
  // Serialize this instance's operations. A failed write doesn't poison the queue.
  #queue: Promise<unknown> = Promise.resolve();

  constructor(path: string, passphrase: string, options: RizzbaseOptions = {}) {
    if (typeof path !== "string" || !path.endsWith(".rizz")) invalid("Invalid project path: expected a .rizz file.");
    if (typeof passphrase !== "string" || !passphrase.length) invalid("Passphrase must not be empty.");
    if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > 2_147_483_647)) invalid("timeoutMs must be a positive 32-bit integer.");
    const timeoutMs = options.timeoutMs ?? 30_000;
    this.#retry = normalizeRetryOptions(options.retry, timeoutMs);
    this.path = resolve(path);
    this.#passphrase = passphrase;
    this.#options = { ...options };
  }

  private request(operation: string, fields: object = {}): Promise<Record<string, unknown>> {
    const job = this.#queue.then(async () => {
      const binary = await resolveBinary(this.#options);
      await ensureCompatibleEngine(binary);
      const payload = {
        operation,
        path: this.path,
        passphrase: this.#passphrase,
        ...fields,
        ...(WRITE_OPERATIONS.has(operation) ? { lockWaitMs: this.#retry.lockWaitMs } : {}),
      };
      let retryDeadline: number | undefined;
      for (let attempt = 1; ; attempt++) {
        const timeoutMs = attempt === 1
          ? this.#options.timeoutMs ?? 30_000
          : Math.min(this.#options.timeoutMs ?? 30_000, Math.max(0, (retryDeadline ?? 0) - Date.now()));
        if (timeoutMs <= 0) throw new RizzbaseError("Safe retry budget expired.", "ENGINE_TIMEOUT");
        try {
          return await callEngine(binary, payload, timeoutMs);
        } catch (error) {
          const safeReadTimeout = READ_OPERATIONS.has(operation) &&
            error instanceof RizzbaseError && error.code === "ENGINE_TIMEOUT";
          if (!safeReadTimeout || attempt >= this.#retry.maxAttempts) throw error;
          retryDeadline ??= Date.now() + this.#retry.totalBudgetMs;
          const remainingMs = retryDeadline - Date.now();
          if (remainingMs <= 0) throw error;
          const ceiling = Math.min(this.#retry.maxDelayMs, this.#retry.baseDelayMs * 2 ** (attempt - 1));
          const delayCeiling = Math.floor(Math.min(ceiling, remainingMs));
          const delayMs = Math.floor(Math.random() * (delayCeiling + 1));
          await sleep(delayMs);
        }
      }
    });
    this.#queue = job.catch(() => {});
    return job;
  }

  async create(name: string): Promise<Project> { return (await this.request("create", { name })).project as Project; }
  async createPaged(name: string): Promise<Project> { return (await this.request("create.paged", { name })).project as Project; }
  async migrateToPaged(destinationPath: string): Promise<Project> {
    if (typeof destinationPath !== "string" || !destinationPath.endsWith(".rizz")) invalid("Invalid destination path: expected a .rizz file.");
    const destination = resolve(destinationPath);
    if (destination === this.path) invalid("Migration destination must differ from the source Project path.");
    return (await this.request("project.migrate", { destinationPath: destination })).project as Project;
  }
  async open(): Promise<Project> { return (await this.request("open")).project as Project; }
  async initializeSync(): Promise<SyncIdentityInfo> {
    return (await this.request("sync.initialize")).syncIdentity as SyncIdentityInfo;
  }
  async doctor(): Promise<DoctorReport> { return (await this.request("doctor")).doctor as DoctorReport; }
  async export(backupPath: string): Promise<void> {
    if (typeof backupPath !== "string" || !backupPath.endsWith(".json")) invalid("Invalid backup path: expected a .json file.");
    const destination = resolve(backupPath);
    if (destination === this.path) invalid("Backup path must differ from the Project path.");
    const project = await this.open();
    const data = Buffer.from(`${JSON.stringify(project, null, 2)}\n`);
    if (data.length > MAX_BACKUP_SIZE) {
      data.fill(0);
      throw new RizzbaseError("Project JSON backup exceeds the 64 MiB limit.", "EXPORT_FAILED");
    }
    let temporaryDirectory: string | undefined;
    try {
      temporaryDirectory = await mkdtemp(join(dirname(destination), ".rizzbase-backup-"));
      const temporary = join(temporaryDirectory, "backup.json");
      await writeFile(temporary, data, { mode: 0o600, flag: "wx" });
      await link(temporary, destination);
    } catch (error) {
      throw exportError(error);
    } finally {
      try {
        if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
      } finally {
        data.fill(0);
      }
    }
  }
  async importBackup(backupPath: string): Promise<Project> {
    if (typeof backupPath !== "string" || !backupPath.endsWith(".json")) invalid("Invalid backup path: expected a .json file.");
    if (resolve(backupPath) === this.path) invalid("Backup path must differ from the Project path.");
    return (await this.request("project.import", { backupPath: resolve(backupPath) })).project as Project;
  }
  async createLobby(name: string): Promise<Lobby> { return (await this.request("lobby.create", { name })).lobby as Lobby; }
  async listLobbies(): Promise<Lobby[]> { return (await this.request("lobby.list")).lobbies as Lobby[] ?? []; }
  async deleteLobby(lobbyId: string): Promise<void> { await this.request("lobby.delete", { lobbyId }); }
  async createIndex(name: string, fieldPath: string): Promise<void> {
    validateIndexName(name);
    validateIndexFieldPath(fieldPath);
    await this.request("index.create", { indexName: name, fieldPath });
  }
  async listIndexes(): Promise<IndexDefinition[]> {
    return (await this.request("index.list")).indexes as IndexDefinition[] ?? [];
  }
  async dropIndex(name: string): Promise<void> {
    validateIndexName(name);
    await this.request("index.drop", { indexName: name });
  }
  async setRelationalSchema(schema: RelationalSchema): Promise<RelationalSchema> {
    return (await this.request("relation.schema.set", { schema })).schema as RelationalSchema;
  }
  async getRelationalSchema(lobbyId: string): Promise<RelationalSchema> {
    return (await this.request("relation.schema.get", { lobbyId })).schema as RelationalSchema;
  }
  async listRelationalSchemas(): Promise<RelationalSchema[]> {
    return (await this.request("relation.schema.list")).schemas as RelationalSchema[] ?? [];
  }
  async deleteRelationalSchema(lobbyId: string): Promise<void> {
    await this.request("relation.schema.delete", { lobbyId });
  }
  async aggregateYaps(lobbyId: string, options: AggregateOptions): Promise<AggregateResult[]> {
    return (await this.request("yap.aggregate", { lobbyId, aggregateOptions: options })).aggregates as AggregateResult[] ?? [];
  }
  async joinYaps<L = JsonValue, R = JsonValue>(options: JoinOptions): Promise<JoinRow<L, R>[]> {
    return (await this.request("yap.join", { joinOptions: options })).joinRows as JoinRow<L, R>[] ?? [];
  }
  async applyBatch(mutations: readonly BatchMutation[]): Promise<void> {
    const normalized = validateBatchMutations(mutations);
    await this.request("project.batch", { mutations: normalized });
  }
  async createYap<T extends JsonValue>(lobbyId: string, yapId: string, data: T): Promise<Yap<T>> {
    validateJson(data);
    return (await this.request("yap.create", { lobbyId, yapId, data })).yap as Yap<T>;
  }
  async createYaps<T extends JsonValue>(lobbyId: string, yaps: readonly YapInput<T>[]): Promise<Yap<T>[]> {
    if (!Array.isArray(yaps) || yaps.length === 0 || yaps.length > 1000) invalid("yaps must be a non-empty array of at most 1000 items.");
    const ids = new Set<string>();
    for (const yap of yaps) {
      if (!yap || typeof yap.id !== "string" || !yap.id.trim() || Buffer.byteLength(yap.id) > 128) invalid("Each Yap requires an ID between 1 and 128 bytes.");
      if (ids.has(yap.id)) invalid(`Duplicate Yap ID in batch: ${yap.id}.`);
      ids.add(yap.id);
      validateJson(yap.data);
    }
    return (await this.request("yap.bulkCreate", { lobbyId, yaps })).yaps as Yap<T>[];
  }
  async getYap<T = JsonValue>(lobbyId: string, yapId: string): Promise<T> {
    return (await this.request("yap.get", { lobbyId, yapId })).data as T;
  }
  async listYaps<T = JsonValue>(lobbyId: string): Promise<Yap<T>[]> {
    return (await this.request("yap.list", { lobbyId })).yaps as Yap<T>[] ?? [];
  }
  async updateYap<T extends JsonValue>(lobbyId: string, yapId: string, data: T): Promise<Yap<T>> {
    validateJson(data);
    return (await this.request("yap.update", { lobbyId, yapId, data })).yap as Yap<T>;
  }
  async deleteYap(lobbyId: string, yapId: string): Promise<void> { await this.request("yap.delete", { lobbyId, yapId }); }
  async appendEvent<T extends JsonValue>(kind: string, data: T, source = ""): Promise<Event<T>> {
    if (typeof kind !== "string" || !kind.trim() || Buffer.byteLength(kind) > 256) invalid("Event kind must be between 1 and 256 bytes.");
    if (typeof source !== "string" || Buffer.byteLength(source) > 256) invalid("Event source must be at most 256 bytes.");
    validateJson(data);
    return (await this.request("event.append", { kind, source, data })).event as Event<T>;
  }
  async listEvents<T = JsonValue>(): Promise<Event<T>[]> {
    return (await this.request("event.list")).events as Event<T>[] ?? [];
  }
  async queryEvents<T = JsonValue>(options: EventQueryOptions = {}): Promise<EventPage<T>> {
    if (!options || typeof options !== "object" || Array.isArray(options)) invalid("event query options must be an object.");
    for (const key of Object.keys(options)) {
      if (!["kind", "source", "limit", "cursor"].includes(key)) invalid(`Unknown event query option: ${key}.`);
    }
    if (options.kind !== undefined && (typeof options.kind !== "string" || Buffer.byteLength(options.kind) > 256)) invalid("event kind filter must be a string of at most 256 bytes.");
    if (options.source !== undefined && (typeof options.source !== "string" || Buffer.byteLength(options.source) > 256)) invalid("event source filter must be a string of at most 256 bytes.");
    if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 0)) invalid("event query limit must be a non-negative safe integer.");
    if (options.cursor !== undefined && (typeof options.cursor !== "string" || options.cursor.length > 4096)) invalid("event query cursor must be a string no longer than 4096 characters.");
    const response = await this.request("event.query", { eventQuery: options });
    if (!response.eventPage) throw new RizzbaseError("Engine response omitted the event query page.", "ENGINE_PROTOCOL_ERROR");
    return response.eventPage as EventPage<T>;
  }
  async createTimeSeries(name: string, options: CreateTimeSeriesOptions = {}): Promise<TimeSeriesCollection> {
    validateTimeSeriesName(name, "Time series names");
    validatePlainOptions(options, ["retentionMs"], "create time series");
    const fields: Record<string, unknown> = { name };
    if (options.retentionMs !== undefined) {
      if (!Number.isSafeInteger(options.retentionMs) || options.retentionMs <= 0) {
        invalid("retentionMs must be a positive safe integer.");
      }
      fields.retentionMs = options.retentionMs;
    }
    return (await this.request("timeseries.create", fields)).timeSeries as TimeSeriesCollection;
  }
  async listTimeSeries(): Promise<TimeSeriesCollection[]> {
    return (await this.request("timeseries.list")).timeSeriesList as TimeSeriesCollection[] ?? [];
  }
  async deleteTimeSeries(timeSeriesId: string): Promise<void> {
    await this.request("timeseries.delete", { timeSeriesId: validateTimeSeriesId(timeSeriesId) });
  }
  async appendTimeSeriesPoints(timeSeriesId: string, points: readonly TimeSeriesPointInput[]): Promise<TimeSeriesPoint[]> {
    validateTimeSeriesId(timeSeriesId);
    if (!Array.isArray(points) || points.length === 0 || points.length > 1000) {
      invalid("points must be an array of 1 to 1000 time series points.");
    }
    const normalized = points.map(point => normalizeTimeSeriesPoint(point));
    return (await this.request("timeseries.append", { timeSeriesId, points: normalized })).points as TimeSeriesPoint[] ?? [];
  }
  async queryTimeSeries(timeSeriesId: string, options: TimeSeriesQueryOptions = {}): Promise<TimeSeriesPoint[]> {
    validateTimeSeriesId(timeSeriesId);
    const timeSeriesQuery = normalizeTimeSeriesQuery(options);
    return (await this.request("timeseries.query", { timeSeriesId, timeSeriesQuery })).points as TimeSeriesPoint[] ?? [];
  }
  async latestTimeSeries(timeSeriesId: string, options: TimeSeriesQueryOptions = {}): Promise<TimeSeriesPoint[]> {
    validateTimeSeriesId(timeSeriesId);
    const timeSeriesQuery = normalizeTimeSeriesQuery(options);
    return (await this.request("timeseries.latest", { timeSeriesId, timeSeriesQuery })).points as TimeSeriesPoint[] ?? [];
  }
  async aggregateTimeSeries(timeSeriesId: string, options: TimeSeriesAggregateOptions): Promise<TimeSeriesAggregate> {
    validateTimeSeriesId(timeSeriesId);
    const timeSeriesQuery = normalizeTimeSeriesQuery(options, ["aggregate"]);
    timeSeriesQuery.aggregate = validateTimeSeriesAggregate(options?.aggregate);
    return (await this.request("timeseries.aggregate", { timeSeriesId, timeSeriesQuery })).aggregate as TimeSeriesAggregate;
  }
  async downsampleTimeSeries(timeSeriesId: string, options: TimeSeriesDownsampleOptions): Promise<TimeSeriesBucket[]> {
    validateTimeSeriesId(timeSeriesId);
    const timeSeriesQuery = normalizeTimeSeriesQuery(options, ["bucketMs", "aggregate"]);
    if (!Number.isSafeInteger(options?.bucketMs) || options.bucketMs <= 0) {
      invalid("bucketMs must be a positive safe integer.");
    }
    timeSeriesQuery.bucketMs = options.bucketMs;
    timeSeriesQuery.aggregate = validateTimeSeriesAggregate(options?.aggregate);
    return (await this.request("timeseries.downsample", { timeSeriesId, timeSeriesQuery })).buckets as TimeSeriesBucket[] ?? [];
  }
  async pruneTimeSeries(timeSeriesId: string, before: TimeSeriesTimestamp): Promise<number> {
    validateTimeSeriesId(timeSeriesId);
    const normalizedBefore = normalizeTimeSeriesTimestamp(before, "Time series prune before");
    const response = await this.request("timeseries.prune", { timeSeriesId, before: normalizedBefore });
    return (response.pruned ?? response.count) as number;
  }
  async queryYaps<T = JsonValue>(lobbyId: string, options: QueryOptions = {}): Promise<Yap<T>[]> {
    validateQuery(options);
    return (await this.request("yap.query", { lobbyId, query: options })).yaps as Yap<T>[] ?? [];
  }
  async queryYapPage<T = JsonValue>(lobbyId: string, options: QueryOptions = {}): Promise<QueryPage<T>> {
    validateQuery(options);
    return (await this.request("yap.query", { lobbyId, query: options })).page as QueryPage<T>;
  }
  query<T = JsonValue>(lobbyId: string): YapQuery<T> { return new YapQuery<T>(this, lobbyId); }

  // Neutral aliases. Collections are Lobbies and Documents are Yaps; these
  // delegate to the methods above and return the same shapes.
  async createCollection(name: string): Promise<Collection> { return this.createLobby(name); }
  async listCollections(): Promise<Collection[]> { return this.listLobbies(); }
  async deleteCollection(collectionId: string): Promise<void> { return this.deleteLobby(collectionId); }
  async createDocument<T extends JsonValue>(collectionId: string, documentId: string, data: T): Promise<Document<T>> {
    return this.createYap(collectionId, documentId, data);
  }
  async createDocuments<T extends JsonValue>(collectionId: string, documents: readonly DocumentInput<T>[]): Promise<Document<T>[]> {
    return this.createYaps(collectionId, documents);
  }
  async getDocument<T = JsonValue>(collectionId: string, documentId: string): Promise<T> {
    return this.getYap(collectionId, documentId);
  }
  async listDocuments<T = JsonValue>(collectionId: string): Promise<Document<T>[]> {
    return this.listYaps(collectionId);
  }
  async updateDocument<T extends JsonValue>(collectionId: string, documentId: string, data: T): Promise<Document<T>> {
    return this.updateYap(collectionId, documentId, data);
  }
  async deleteDocument(collectionId: string, documentId: string): Promise<void> {
    return this.deleteYap(collectionId, documentId);
  }
  async queryDocuments<T = JsonValue>(collectionId: string, options: QueryOptions = {}): Promise<Document<T>[]> {
    return this.queryYaps(collectionId, options);
  }
  async queryDocumentPage<T = JsonValue>(collectionId: string, options: QueryOptions = {}): Promise<DocumentQueryPage<T>> {
    return this.queryYapPage(collectionId, options);
  }
  queryCollection<T = JsonValue>(collectionId: string): DocumentQuery<T> { return new DocumentQuery<T>(this, collectionId); }
}

/** Immutable builder: each where/limit returns a new query. */
export class YapQuery<T = JsonValue> {
  constructor(protected readonly db: Rizzbase, protected readonly lobbyId: string, protected readonly options: QueryOptions = {}) {}
  protected clone(options: QueryOptions): YapQuery<T> {
    return new YapQuery<T>(this.db, this.lobbyId, options);
  }
  where(field: string, operator: Operator, value: JsonValue): YapQuery<T> {
    const filter: Filter = { field, operator, value };
    const options = { ...this.options, where: [...(this.options.where ?? []), filter] };
    validateQuery(options);
    return this.clone(options);
  }
  limit(n: number): YapQuery<T> {
    const options = { ...this.options, limit: n };
    validateQuery(options);
    return this.clone(options);
  }
  orderBy(field: string, direction: OrderDirection = "asc"): YapQuery<T> {
    const options = { ...this.options, orderBy: { field, direction } };
    validateQuery(options);
    return this.clone(options);
  }
  after(cursor: string): YapQuery<T> {
    const options = { ...this.options, cursor };
    validateQuery(options);
    return this.clone(options);
  }
  async exec(): Promise<Yap<T>[]> { return this.db.queryYaps<T>(this.lobbyId, this.options); }
  async execPage(): Promise<QueryPage<T>> { return this.db.queryYapPage<T>(this.lobbyId, this.options); }
}

/**
 * Neutral alias for YapQuery with the same immutable builder behaviour.
 * Chained calls keep returning DocumentQuery instances.
 */
export class DocumentQuery<T = JsonValue> extends YapQuery<T> {
  protected override clone(options: QueryOptions): DocumentQuery<T> {
    return new DocumentQuery<T>(this.db, this.lobbyId, options);
  }
  override where(field: string, operator: Operator, value: JsonValue): DocumentQuery<T> {
    return super.where(field, operator, value) as DocumentQuery<T>;
  }
  override limit(n: number): DocumentQuery<T> {
    return super.limit(n) as DocumentQuery<T>;
  }
  override orderBy(field: string, direction: OrderDirection = "asc"): DocumentQuery<T> {
    return super.orderBy(field, direction) as DocumentQuery<T>;
  }
  override after(cursor: string): DocumentQuery<T> {
    return super.after(cursor) as DocumentQuery<T>;
  }
  override async exec(): Promise<Document<T>[]> { return super.exec(); }
  override async execPage(): Promise<DocumentQueryPage<T>> { return super.execPage(); }
}

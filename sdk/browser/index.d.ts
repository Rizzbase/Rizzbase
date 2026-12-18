export class RizzbaseBrowserError extends Error {
  code: string;
  status: number;
  constructor(message: string, code?: string, status?: number);
}

export type AppRulePreset =
  | "private"
  | "public_write_private_read"
  | "shared_workspace"
  | "admin_only";

export const APP_RULE_PRESETS: AppRulePreset[];

export type MigrationSource = "supabase" | "firebase" | "generic";

export interface RizzbaseBrowserOptions {
  projectId: string;
  publishableKey?: string;
  secretKey?: string;
  passphrase?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  queueStorage?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
  sessionToken?: string | AppSession;
  session?: string | AppSession;
}

export interface SealedRecord<T = unknown> {
  id: string;
  projectId: string;
  collection: string;
  sealed?: string;
  sizeBytes: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  value?: T;
}

export interface AppUser {
  id: string;
  email?: string | null;
  anonymous?: boolean;
  createdAt?: string;
  [key: string]: unknown;
}

export interface AppSession {
  token: string;
  expiresAt?: string | null;
}

export interface AppAuthResult {
  user: AppUser;
  session: AppSession;
}

export interface RizzbaseAppAuth {
  signUp(email: string, password: string): Promise<AppAuthResult>;
  signUp(input: { email: string; password: string }): Promise<AppAuthResult>;
  signIn(email: string, password: string): Promise<AppAuthResult>;
  signIn(input: { email: string; password: string }): Promise<AppAuthResult>;
  signInAnonymously(): Promise<AppAuthResult>;
  upgrade(email: string, password: string): Promise<AppAuthResult>;
  upgrade(input: { email: string; password: string }): Promise<AppAuthResult>;
  me(): Promise<AppUser>;
  signOut(): Promise<{ signedOut: true }>;
  resetPassword(token: string, password: string): Promise<unknown>;
  resetPassword(input: { token: string; password: string }): Promise<unknown>;
}

export interface MigrationRecord {
  externalId: string | null;
  data: Record<string, unknown>;
}

export interface MigrationCollection {
  name: string;
  records: MigrationRecord[];
}

export interface MigrationAppUser {
  email: string;
  externalId: string | null;
  passwordResetRequired: true;
}

export interface ParsedMigrationExport {
  source: MigrationSource;
  collections: MigrationCollection[];
  users: MigrationAppUser[];
  warnings: string[];
}

export interface PlannedMigrationRecord {
  id: string;
  externalId: string | null;
  data: Record<string, unknown>;
}

export interface PlannedMigrationCollection {
  sourceCollection: string;
  collection: string;
  count: number;
  records: PlannedMigrationRecord[];
}

export interface MigrationPlan {
  source: MigrationSource;
  collections: PlannedMigrationCollection[];
  users: MigrationAppUser[];
  totals: { collections: number; records: number; users: number };
  warnings: string[];
}

export interface ImportProgress {
  completed: number;
  total: number;
  imported: number;
  failed: number;
  collection: string;
  id: string;
}

export interface ImportRecordsOptions {
  source?: MigrationSource | string;
  data: unknown;
  collectionMap?: Record<string, string>;
  passphrase?: string;
  onProgress?: (progress: ImportProgress) => void;
}

export interface ImportRecordsResult {
  source: MigrationSource;
  total: number;
  imported: number;
  failed: number;
  failures: Array<{
    collection: string;
    sourceCollection: string;
    id: string;
    externalId: string | null;
    code: string;
    message: string;
  }>;
  users: MigrationAppUser[];
  warnings: string[];
}

export interface QueuedRecord {
  queued: true;
  collection: string;
  id: string;
  queueLength: number;
}

export interface RizzbaseBrowserClient {
  auth: RizzbaseAppAuth;
  setSession(token: string | AppSession | null): AppSession | null;
  getSession(): AppSession | null;
  put<T>(
    collection: string,
    id: string | null,
    value: T,
    options?: { passphrase?: string; expectedVersion?: number; queueWhenOffline?: boolean }
  ): Promise<SealedRecord<T> | QueuedRecord>;
  enqueuePut<T>(
    collection: string,
    id: string | null,
    value: T,
    options?: { passphrase?: string; expectedVersion?: number }
  ): Promise<QueuedRecord>;
  queueStatus(): { length: number; items: Array<{ collection: string; id: string; queuedAt: string | null; attempts: number }> };
  flushQueue(): Promise<{ sent: number; remaining: number; failed: { collection: string; id: string; code: string; message: string } | null }>;
  get<T>(
    collection: string,
    id: string,
    options?: { passphrase?: string }
  ): Promise<SealedRecord<T>>;
  list<T>(
    collection: string,
    options?: { passphrase?: string; limit?: number }
  ): Promise<Array<SealedRecord<T>>>;
  delete(
    collection: string,
    id: string
  ): Promise<{ id: string; collection: string; deleted: true }>;
  importRecords(options: ImportRecordsOptions): Promise<ImportRecordsResult>;
  importAppUsers(
    source: MigrationSource | string,
    users: unknown
  ): Promise<Record<string, unknown> & { sent: number }>;
  importAppUsers(options: {
    source?: MigrationSource | string;
    users?: unknown;
    data?: unknown;
  }): Promise<Record<string, unknown> & { sent: number }>;
}

export function createClient(options: RizzbaseBrowserOptions): RizzbaseBrowserClient;
export function sealRecord(value: unknown, passphrase: string): Promise<string>;
export function unsealRecord<T = unknown>(sealed: string, passphrase: string): Promise<T>;
export function parseMigrationExport(
  input: unknown,
  source?: MigrationSource | string
): ParsedMigrationExport;
export function planMigration(
  input: unknown,
  source?: MigrationSource | string
): MigrationPlan;

export class RizzbaseBrowserError extends Error {
  code: string;
  status: number;
  constructor(message: string, code?: string, status?: number);
}

export interface RizzbaseBrowserOptions {
  projectId: string;
  publishableKey?: string;
  secretKey?: string;
  passphrase?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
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

export interface RizzbaseBrowserClient {
  put<T>(
    collection: string,
    id: string | null,
    value: T,
    options?: { passphrase?: string; expectedVersion?: number }
  ): Promise<SealedRecord<T>>;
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
}

export function createClient(options: RizzbaseBrowserOptions): RizzbaseBrowserClient;
export function sealRecord(value: unknown, passphrase: string): Promise<string>;
export function unsealRecord<T = unknown>(sealed: string, passphrase: string): Promise<T>;

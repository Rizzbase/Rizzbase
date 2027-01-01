// Sealed branches, snapshots, previews, smart sync and pay as you go
// metering. Rizzbase language for ideas developers ask for elsewhere:
// clone a sealed project, test safely, promote or discard, restore to a
// minute, and see usage before any bill. The server only ever moves
// ciphertext and routing facts. Keys stay with the user.

export type ProjectKind = "main" | "branch" | "preview";

export const BRANCH_LIMITS = {
  free: { branchesPerProject: 2, previewsPerProject: 2, snapshotsPerProject: 5, historyDays: 7 },
  pro: { branchesPerProject: 10, previewsPerProject: 10, snapshotsPerProject: 50, historyDays: 30 },
} as const;

export function branchLimits(pro: boolean) {
  return pro ? BRANCH_LIMITS.pro : BRANCH_LIMITS.free;
}

const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;

export function cleanBranchName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!BRANCH_NAME.test(name) || name.includes("..") || name.endsWith("/")) return null;
  return name;
}

export function cleanSnapshotLabel(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "Snapshot";
  if (typeof value !== "string") return null;
  const label = value.trim();
  return label.length >= 1 && label.length <= 120 ? label : null;
}

// Preview projects delete themselves. Default three days, one hour floor,
// seven day ceiling, so a forgotten pull request project cannot rent
// storage forever.
export function previewExpiryHours(value: unknown): number | null {
  if (value === undefined || value === null) return 72;
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 1 || hours > 168) return null;
  return Math.floor(hours);
}

export function previewExpiresAt(now: Date, hours: number): string {
  return new Date(now.getTime() + hours * 3600_000).toISOString();
}

export function isExpiredPreview(kind: string, expiresAt: string | null, now = new Date()): boolean {
  return kind === "preview" && !!expiresAt && Date.parse(expiresAt) <= now.getTime();
}

// Point in time restore picks the newest sealed history point at or
// before the minute asked for. It never invents a state between points.
export function pickRestorePoint<T extends { created_at: string }>(
  points: T[], atIso: string
): T | null {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) return null;
  let best: T | null = null;
  for (const point of points) {
    const t = Date.parse(point.created_at.replace(" ", "T") + (point.created_at.includes("T") ? "" : "Z"));
    if (!Number.isNaN(t) && t <= at && (!best || t > Date.parse(best.created_at.replace(" ", "T") + (best.created_at.includes("T") ? "" : "Z")))) {
      best = point;
    }
  }
  return best;
}

// Smart sync: one session, batched packs, honest retry guidance.
// A batch is a chain: each pack starts from the version before it.
export const SYNC_BATCH_MAX_PACKS = 20;
export const SYNC_BATCH_MAX_BYTES = 10 * 1024 * 1024;
export const SYNC_RATE_LIMIT_PER_MINUTE = 120;

export interface SyncPackInput {
  expectedVersion: number;
  deviceId: string;
  dataBase64: string;
  idempotencyKey?: string;
}

export function cleanSyncBatch(value: unknown): SyncPackInput[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > SYNC_BATCH_MAX_PACKS) return null;
  const packs: SyncPackInput[] = [];
  let total = 0;
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const row = item as Record<string, unknown>;
    const expectedVersion = Number(row.expectedVersion);
    const deviceId = typeof row.deviceId === "string" ? row.deviceId.trim() : "";
    const dataBase64 = typeof row.dataBase64 === "string" ? row.dataBase64 : "";
    const idempotencyKey = typeof row.idempotencyKey === "string" ? row.idempotencyKey.trim() : undefined;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return null;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(deviceId)) return null;
    if (!dataBase64 || dataBase64.length > Math.ceil(SYNC_BATCH_MAX_BYTES * 4 / 3) + 8) return null;
    if (idempotencyKey !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) return null;
    total += Math.floor(dataBase64.length * 3 / 4);
    if (total > SYNC_BATCH_MAX_BYTES) return null;
    packs.push({ expectedVersion, deviceId, dataBase64, idempotencyKey });
  }
  for (let i = 1; i < packs.length; i++) {
    if (packs[i].expectedVersion !== packs[i - 1].expectedVersion + 1) return null;
  }
  return packs;
}

export function retryAfterSeconds(attempt: number): number {
  const n = Math.max(0, Math.min(6, Math.floor(attempt) || 0));
  return Math.min(60, 2 ** n);
}

// Pay as you go for heavy builders. Rates raised a bit at Paul
// direction on 1 January 2027. Metering, caps, wallet balance and
// invoices ship now; charging stays gated until Bachs top up
// products exist and a signed webhook proof passes. No charge can
// happen from these numbers alone.
export const PAYG_PROPOSED_RATES = {
  currency: "USD",
  status: "approved_rates_charging_gated",
  storagePerGbMonthCents: 25,
  bandwidthPerGbCents: 15,
  syncOpsPer100kCents: 75,
  extraProjectPerMonthCents: 150,
  branchOrPreviewPerMonthCents: 75,
  snapshotStoragePerGbMonthCents: 25,
} as const;

export interface PaygUsage {
  storageBytes: number;
  storageLimitBytes: number;
  bandwidthBytes: number;
  syncOps: number;
  projectCount: number;
  projectLimit: number;
  branchPreviewCount: number;
  snapshotBytes: number;
}

export function paygEstimateCents(usage: PaygUsage): {
  totalCents: number;
  lines: Record<string, number>;
  rates: typeof PAYG_PROPOSED_RATES;
} {
  const gb = 1024 * 1024 * 1024;
  const overStorageGb = Math.max(0, usage.storageBytes - usage.storageLimitBytes) / gb;
  const lines = {
    storageOverage: Math.ceil(overStorageGb * PAYG_PROPOSED_RATES.storagePerGbMonthCents),
    bandwidth: Math.ceil((usage.bandwidthBytes / gb) * PAYG_PROPOSED_RATES.bandwidthPerGbCents),
    syncOps: Math.ceil((usage.syncOps / 100_000) * PAYG_PROPOSED_RATES.syncOpsPer100kCents),
    extraProjects: Math.max(0, usage.projectCount - usage.projectLimit) * PAYG_PROPOSED_RATES.extraProjectPerMonthCents,
    branchesPreviews: usage.branchPreviewCount * PAYG_PROPOSED_RATES.branchOrPreviewPerMonthCents,
    snapshotStorage: Math.ceil((usage.snapshotBytes / gb) * PAYG_PROPOSED_RATES.snapshotStoragePerGbMonthCents),
  };
  return {
    totalCents: Object.values(lines).reduce((a, b) => a + b, 0),
    lines,
    rates: PAYG_PROPOSED_RATES,
  };
}

export function cleanPaygCapCents(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > 100_000_00) return null;
  return cents;
}

export function paygCapState(estimateCents: number, capCents: number | null): {
  capped: boolean;
  percentOfCap: number | null;
  action: "none" | "warn_80" | "pause_overage";
} {
  if (capCents === null) return { capped: false, percentOfCap: null, action: "none" };
  const percent = capCents === 0 ? 100 : Math.floor((estimateCents / capCents) * 100);
  return {
    capped: true,
    percentOfCap: percent,
    action: estimateCents > capCents ? "pause_overage" : percent >= 80 ? "warn_80" : "none",
  };
}

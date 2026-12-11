// Real time sync by encrypted change packs.
//
// A pack is ciphertext sealed on the device with the project key. The
// Worker stores the bytes, records their order, and tells other devices
// that a new version exists. It never opens a pack, so a notice can only
// carry routing facts: which project, which pack, which version, which
// device sent it. Record content has no field to travel in.

export const MAX_PACK_BYTES = 5 * 1024 * 1024;
export const MAX_DEVICE_ID_LENGTH = 64;

export interface PackNotice {
  type: "pack";
  projectId: string;
  packId: string;
  baseVersion: number;
  version: number;
  deviceId: string;
}

export type PackDecision =
  | { ok: true; version: number }
  | { ok: false; code: "VERSION_CONFLICT"; currentVersion: number }
  | { ok: false; code: "VALIDATION_FAILED"; message: string };

// The one rule that keeps sync honest. A pack lands only on the exact
// version its writer started from. Anything else is a visible conflict
// for the caller to resolve, never a silent overwrite of fresh work.
export function decidePack(
  currentVersion: number,
  expectedVersion: number,
  sizeBytes: number
): PackDecision {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "Send the version you started from in the X-Expected-Version header.",
    };
  }
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "The uploaded change pack is empty.",
    };
  }
  if (sizeBytes > MAX_PACK_BYTES) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "A change pack may be at most 5 MB. Push a snapshot instead.",
    };
  }
  if (expectedVersion !== currentVersion) {
    return { ok: false, code: "VERSION_CONFLICT", currentVersion };
  }
  return { ok: true, version: currentVersion + 1 };
}

export function cleanDeviceId(value: string | null): string | null {
  if (value === null) return null;
  const deviceId = value.trim();
  if (deviceId.length === 0 || deviceId.length > MAX_DEVICE_ID_LENGTH) {
    return null;
  }
  // Device ids are routing labels chosen by the client. Keep them to a
  // plain alphabet so they stay safe in logs, headers and notices.
  if (!/^[A-Za-z0-9._-]+$/.test(deviceId)) return null;
  return deviceId;
}

// Parses the since query value for listing packs. Absent means from the
// start. Anything that is not a plain non negative integer is refused,
// so a crafted value can never widen the read.
export function parseSince(value: string | null): number | null {
  if (value === null) return 0;
  if (!/^\d+$/.test(value)) return null;
  const since = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(since)) return null;
  return since;
}

export function packNotice(input: {
  projectId: string;
  packId: string;
  baseVersion: number;
  version: number;
  deviceId: string;
}): PackNotice {
  return {
    type: "pack",
    projectId: input.projectId,
    packId: input.packId,
    baseVersion: input.baseVersion,
    version: input.version,
    deviceId: input.deviceId,
  };
}

export function packR2Key(projectId: string, version: number, packId: string): string {
  return `packs/${projectId}/${version}-${packId}`;
}

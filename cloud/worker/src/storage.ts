// Encrypted storage objects. The client seals bytes before upload and
// chooses an opaque object id, never a plain file name, so the server
// holds ciphertext plus routing facts only: id, size and timestamps.

export const MAX_OBJECT_BYTES = 25 * 1024 * 1024;

const OBJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function cleanObjectId(value: string): string | null {
  if (!OBJECT_ID_PATTERN.test(value)) return null;
  if (value.includes("..")) return null;
  return value;
}

export function objectR2Key(
  userId: string,
  projectId: string,
  objectId: string
): string {
  return `${userId}/${projectId}/objects/${objectId}`;
}

export type ObjectDecision =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

// Quota counts project files plus storage objects. Replacing an object
// only charges the growth, so a same size rewrite never trips the limit.
export function decideObjectPut(
  sizeBytes: number,
  existingSizeBytes: number,
  usedBytes: number,
  limitBytes: number
): ObjectDecision {
  if (sizeBytes === 0) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      message: "Send non empty ciphertext bytes.",
    };
  }
  if (sizeBytes > MAX_OBJECT_BYTES) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      message: "One storage object holds at most 25 MB in this version.",
    };
  }
  if (usedBytes - existingSizeBytes + sizeBytes > limitBytes) {
    return {
      ok: false,
      status: 403,
      code: "STORAGE_LIMIT_REACHED",
      message: "This account has used the storage its plan allows.",
    };
  }
  return { ok: true };
}

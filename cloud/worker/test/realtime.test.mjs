import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_PACK_BYTES,
  cleanDeviceId,
  decidePack,
  packNotice,
  packR2Key,
  parseSince,
} from "../src/realtime.ts";

test("a pack on the current version lands as the next version", () => {
  assert.deepEqual(decidePack(4, 4, 128), { ok: true, version: 5 });
});

test("a stale pack is refused and fresh work is never overwritten", () => {
  assert.deepEqual(decidePack(5, 4, 128), {
    ok: false,
    code: "VERSION_CONFLICT",
    currentVersion: 5,
  });
});

test("a pack from the future is refused the same way", () => {
  assert.equal(decidePack(4, 9, 128).code, "VERSION_CONFLICT");
});

test("empty and oversized packs are refused before any version claim", () => {
  assert.equal(decidePack(4, 4, 0).code, "VALIDATION_FAILED");
  assert.equal(decidePack(4, 4, MAX_PACK_BYTES + 1).code, "VALIDATION_FAILED");
  assert.equal(decidePack(4, 0, 128).code, "VALIDATION_FAILED");
});

test("device ids stay plain routing labels", () => {
  assert.equal(cleanDeviceId("phone-1"), "phone-1");
  assert.equal(cleanDeviceId("  laptop.2 "), "laptop.2");
  assert.equal(cleanDeviceId("a/b"), null);
  assert.equal(cleanDeviceId(""), null);
  assert.equal(cleanDeviceId(null), null);
  assert.equal(cleanDeviceId("x".repeat(65)), null);
});

test("since parses strictly", () => {
  assert.equal(parseSince(null), 0);
  assert.equal(parseSince("0"), 0);
  assert.equal(parseSince("12"), 12);
  assert.equal(parseSince("-1"), null);
  assert.equal(parseSince("1 OR 1=1"), null);
  assert.equal(parseSince("1.5"), null);
});

test("a notice carries routing facts only, never record content", () => {
  const notice = packNotice({
    projectId: "p1",
    packId: "k1",
    baseVersion: 4,
    version: 5,
    deviceId: "phone-1",
  });
  assert.deepEqual(Object.keys(notice).sort(), [
    "baseVersion",
    "deviceId",
    "packId",
    "projectId",
    "type",
    "version",
  ]);
});

test("pack storage keys are scoped to the project and version", () => {
  assert.equal(packR2Key("p1", 5, "k1"), "packs/p1/5-k1");
});

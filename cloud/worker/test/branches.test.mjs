import test from "node:test";
import assert from "node:assert/strict";
import {
  branchLimits, cleanBranchName, cleanPaygCapCents, cleanSnapshotLabel,
  cleanSyncBatch, isExpiredPreview, paygCapState, paygEstimateCents,
  pickRestorePoint, previewExpiryHours, retryAfterSeconds,
} from "../src/branches.ts";

test("branch names stay plain and safe", () => {
  assert.equal(cleanBranchName("feat/pharmacy-pos"), "feat/pharmacy-pos");
  assert.equal(cleanBranchName("../escape"), null);
  assert.equal(cleanBranchName("has space"), null);
  assert.equal(cleanBranchName(""), null);
});

test("preview expiry defaults and bounds", () => {
  assert.equal(previewExpiryHours(undefined), 72);
  assert.equal(previewExpiryHours(24), 24);
  assert.equal(previewExpiryHours(0), null);
  assert.equal(previewExpiryHours(999), null);
  assert.equal(isExpiredPreview("preview", "2027-01-01T00:00:00Z", new Date("2027-01-02T00:00:00Z")), true);
  assert.equal(isExpiredPreview("branch", "2027-01-01T00:00:00Z", new Date("2027-01-02T00:00:00Z")), false);
});

test("restore picks newest point at or before the minute", () => {
  const points = [
    { created_at: "2027-01-01 10:00:00", id: "a" },
    { created_at: "2027-01-01 10:05:00", id: "b" },
    { created_at: "2027-01-01 10:10:00", id: "c" },
  ];
  assert.equal(pickRestorePoint(points, "2027-01-01T10:07:00Z").id, "b");
  assert.equal(pickRestorePoint(points, "2027-01-01T09:00:00Z"), null);
});

test("sync batch must chain versions", () => {
  const pack = (v) => ({ expectedVersion: v, deviceId: "phone-1", dataBase64: "aGVsbG8=" });
  assert.equal(cleanSyncBatch([pack(3), pack(4)]).length, 2);
  assert.equal(cleanSyncBatch([pack(3), pack(5)]), null);
  assert.equal(cleanSyncBatch([]), null);
  assert.equal(retryAfterSeconds(0), 1);
  assert.equal(retryAfterSeconds(10), 64 > 60 ? 60 : 64);
});

test("pay as you go estimate and cap are honest and gated", () => {
  const estimate = paygEstimateCents({
    storageBytes: 2 * 1024 ** 3, storageLimitBytes: 1024 ** 3,
    bandwidthBytes: 1024 ** 3, syncOps: 100000,
    projectCount: 4, projectLimit: 3, branchPreviewCount: 2, snapshotBytes: 0,
  });
  assert.equal(estimate.rates.status, "approved_rates_charging_gated");
  assert.ok(estimate.totalCents > 0);
  assert.equal(paygCapState(900, 1000).action, "warn_80");
  assert.equal(paygCapState(1100, 1000).action, "pause_overage");
  assert.equal(cleanPaygCapCents(-5), null);
  assert.equal(branchLimits(false).branchesPerProject, 2);
  assert.equal(cleanSnapshotLabel(""), "Snapshot");
});

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir, cpus, totalmem, platform, arch, release } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { sealRecord, unsealRecord } from "../sdk/browser/index.js";

// Offline proof for a sealed whole project snapshot in JavaScript. This is
// not the Go engine .rizz benchmark in docs/benchmarks.md. It measures the
// browser SDK envelope path: PBKDF2 at 600000 iterations, AES 256 GCM,
// JSON encode and decode, and local file write and read. No network call
// exists in this script.
const passphrase = "benchmark only passphrase";
const repetitions = Number(process.env.RIZZBASE_BENCH_REPETITIONS ?? 3);
const cases = [
  { label: "small", records: 100, payloadBytes: 128 },
  { label: "medium", records: 5000, payloadBytes: 128 },
  { label: "near limit snapshot", records: 20000, payloadBytes: 1024 },
];

function project(count, payloadBytes) {
  return {
    name: "Offline benchmark",
    records: Array.from({ length: count }, (_, index) => ({
      id: `rec-${String(index).padStart(8, "0")}`,
      group: `group-${index % 20}`,
      score: index,
      payload: "x".repeat(payloadBytes),
    })),
  };
}

async function measure(action) {
  const samples = [];
  let value;
  for (let i = 0; i < repetitions; i += 1) {
    const started = performance.now();
    value = await action(i);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return {
    medianMs: Number(samples[Math.floor(samples.length / 2)].toFixed(3)),
    meanMs: Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(3)),
    samplesMs: samples.map((sample) => Number(sample.toFixed(3))),
    value,
  };
}

const results = [];
for (const item of cases) {
  const directory = await mkdtemp(join(tmpdir(), "rizzbase-offline-bench-"));
  const path = join(directory, "project.sealed.json");
  try {
    let data = project(item.records, item.payloadBytes);
    const save = await measure(async () => {
      const sealed = await sealRecord(data, passphrase);
      await writeFile(path, sealed, { mode: 0o600 });
      return sealed.length;
    });
    const sealedBytes = (await stat(path)).size;
    const open = await measure(async () => {
      const sealed = await readFile(path, "utf8");
      data = await unsealRecord(sealed, passphrase);
      return data.records.length;
    });
    const insertSave = await measure(async (index) => {
      data.records.push({ id: `new-${index}`, group: "group-0", score: item.records + index, payload: "y".repeat(item.payloadBytes) });
      const sealed = await sealRecord(data, passphrase);
      await writeFile(path, sealed, { mode: 0o600 });
      data.records.pop();
      return sealed.length;
    });
    const list = await measure(async () => {
      return [...data.records].sort((a, b) => b.score - a.score).slice(0, 100).length;
    });
    await writeFile(path, await sealRecord(data, passphrase), { mode: 0o600 });
    const reopen = await measure(async () => {
      const sealed = await readFile(path, "utf8");
      const opened = await unsealRecord(sealed, passphrase);
      if (opened.records.length !== item.records) throw new Error("record count changed");
      return opened.records.length;
    });
    results.push({
      ...item,
      sealedBytes,
      operations: {
        saveSealedSnapshot: { medianMs: save.medianMs, meanMs: save.meanMs, samplesMs: save.samplesMs },
        openUnlock: { medianMs: open.medianMs, meanMs: open.meanMs, samplesMs: open.samplesMs },
        insertOneAndSave: { medianMs: insertSave.medianMs, meanMs: insertSave.meanMs, samplesMs: insertSave.samplesMs },
        listOrderedPage100InMemory: { medianMs: list.medianMs, meanMs: list.meanMs, samplesMs: list.samplesMs },
        reopenVerify: { medianMs: reopen.medianMs, meanMs: reopen.meanMs, samplesMs: reopen.samplesMs },
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

console.log(JSON.stringify({
  measuredAt: new Date().toISOString(),
  runtime: process.version,
  platform: platform(),
  release: release(),
  architecture: arch(),
  cpu: cpus()[0]?.model ?? "unknown",
  cpuCount: cpus().length,
  totalMemoryBytes: totalmem(),
  repetitions,
  networkUsed: false,
  limits: [
    "JavaScript sealed snapshot only, not Go engine .rizz file performance",
    "Whole snapshot seals and opens at once",
    "List page runs in memory after unlock",
    "Near limit snapshot is about 20 MB plain JSON before sealing, below the 64 MiB engine file cap",
  ],
  results,
}, null, 2));

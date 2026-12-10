import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const directory = await mkdtemp(join(tmpdir(), "rizzbase-examples-"));
const marker = "private-marker-7f3a9c";

function runExample(fileName, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(here, fileName)], {
      env: {
        ...process.env,
        RIZZBASE_EXAMPLES_DIR: directory,
        RIZZBASE_PASSPHRASE: process.env.RIZZBASE_PASSPHRASE || "example-test-passphrase",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code, stdout, stderr }));
    const lines = input.trimEnd().split("\n");
    let index = 0;
    const sendNext = () => {
      if (index >= lines.length) {
        child.stdin.end();
        return;
      }
      child.stdin.write(`${lines[index]}\n`);
      index += 1;
      setTimeout(sendNext, 700);
    };
    setTimeout(sendNext, 1500);
  });
}

try {
  const journal = await runExample("journal.mjs", `a\ncalm\n${marker}\nl\nq\n`);
  assert.equal(journal.code, 0, journal.stderr);
  assert.match(journal.stdout, /Saved entry/);
  assert.match(journal.stdout, new RegExp(marker));

  const expenses = await runExample("expenses.mjs", "a\nTransport\n150000\na\nFood\n250050\nt\nq\n");
  assert.equal(expenses.code, 0, expenses.stderr);
  assert.match(expenses.stdout, /Total minor units: 400050/);

  const encrypted = await readFile(join(directory, "journal.rizz"));
  assert.equal(encrypted.includes(Buffer.from(marker)), false, "journal plaintext leaked into Project file");

  console.log("Example smoke tests passed.");
} finally {
  await rm(directory, { recursive: true, force: true });
}

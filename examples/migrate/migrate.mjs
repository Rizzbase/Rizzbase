// Move records and app users from Supabase or Firebase into Rizzbase Cloud.
//
// The script plans first and writes nothing until --apply is passed.
// Records seal on this machine before upload. Password material is dropped
// during parsing and never leaves this machine.
//
// Usage:
//   node examples/migrate/migrate.mjs --source supabase --file export.json
//   node examples/migrate/migrate.mjs --source firebase --file export.json --apply
//   node examples/migrate/migrate.mjs --source supabase --file export.csv --apply --users auth.json
//
// Environment for --apply:
//   RIZZBASE_PROJECT_ID, RIZZBASE_SECRET_KEY, RIZZBASE_RECORD_PASSPHRASE
// Optional: RIZZBASE_BASE_URL, RIZZBASE_COLLECTION_MAP as JSON text.

import { readFile } from "node:fs/promises";
import { createClient, planMigration } from "../../sdk/browser/index.js";

function parseArgs(argv) {
  const args = { source: "generic", apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--apply") args.apply = true;
    else if (flag === "--source") args.source = argv[++i];
    else if (flag === "--file") args.file = argv[++i];
    else if (flag === "--users") args.usersFile = argv[++i];
    else if (flag === "--map") args.map = argv[++i];
    else if (flag === "--help" || flag === "-h") args.help = true;
    else throw new Error(`Unknown flag ${flag}. Run with --help for usage.`);
  }
  return args;
}

function printPlan(plan, collectionMap) {
  console.log(`Source: ${plan.source}`);
  console.log(
    `Plan: ${plan.totals.records} records in ${plan.totals.collections} collections, ${plan.totals.users} app users.`
  );
  for (const entry of plan.collections) {
    const target =
      collectionMap[entry.sourceCollection] ??
      collectionMap[entry.collection] ??
      entry.collection;
    console.log(`  ${entry.sourceCollection} -> ${target}: ${entry.count} records`);
  }
  for (const warning of plan.warnings) {
    console.log(`Warning: ${warning}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.file) {
    console.log(
      "Usage: node examples/migrate/migrate.mjs --source supabase|firebase|generic --file export.json [--users auth.json] [--map '{\"old\":\"new\"}'] [--apply]"
    );
    console.log("Without --apply the script prints the plan and writes nothing.");
    return;
  }

  const collectionMap = JSON.parse(
    args.map ?? process.env.RIZZBASE_COLLECTION_MAP ?? "{}"
  );
  const exportText = await readFile(args.file, "utf8");
  const plan = planMigration(exportText, args.source);
  printPlan(plan, collectionMap);

  let usersText = null;
  if (args.usersFile) {
    usersText = await readFile(args.usersFile, "utf8");
    const usersPlan = planMigration(usersText, args.source);
    console.log(`App users in ${args.usersFile}: ${usersPlan.totals.users}.`);
    for (const warning of usersPlan.warnings) {
      console.log(`Warning: ${warning}`);
    }
  }

  if (!args.apply) {
    console.log("Dry run only. Pass --apply to write records and app users.");
    return;
  }

  const { RIZZBASE_PROJECT_ID, RIZZBASE_SECRET_KEY, RIZZBASE_RECORD_PASSPHRASE } =
    process.env;
  if (!RIZZBASE_PROJECT_ID || !RIZZBASE_SECRET_KEY || !RIZZBASE_RECORD_PASSPHRASE) {
    throw new Error(
      "Set RIZZBASE_PROJECT_ID, RIZZBASE_SECRET_KEY and RIZZBASE_RECORD_PASSPHRASE before --apply."
    );
  }

  const client = createClient({
    projectId: RIZZBASE_PROJECT_ID,
    secretKey: RIZZBASE_SECRET_KEY,
    passphrase: RIZZBASE_RECORD_PASSPHRASE,
    ...(process.env.RIZZBASE_BASE_URL
      ? { baseUrl: process.env.RIZZBASE_BASE_URL }
      : {}),
  });

  const result = await client.importRecords({
    source: args.source,
    data: exportText,
    collectionMap,
    onProgress: ({ completed, total, failed }) => {
      if (completed === total || completed % 25 === 0) {
        console.log(`Records: ${completed} of ${total}, ${failed} failed.`);
      }
    },
  });
  console.log(`Imported ${result.imported} records, ${result.failed} failed.`);
  for (const failure of result.failures) {
    console.log(
      `Failed: ${failure.collection}/${failure.id} (${failure.code}) ${failure.message}`
    );
  }

  const usersInput = usersText ?? (plan.users.length > 0 ? exportText : null);
  if (usersInput) {
    const users = await client.importAppUsers(args.source, usersInput);
    console.log(
      `Sent ${users.sent} app users. Every one of them must set a fresh password before signing in.`
    );
  }

  if (result.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exitCode = 1;
});

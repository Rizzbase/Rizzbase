import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Rizzbase, RizzbaseCloud } from "../sdk/dist/index.js";

// Server side bridge demo. Supabase proves who the user is. Rizzbase holds
// the encrypted project file. The Rizzbase key stays on this server because
// cloud keys are account keys, not project scoped keys.
//
// Required environment:
// SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_ACCESS_TOKEN,
// RIZZBASE_CLOUD_API_KEY, RIZZBASE_PASSPHRASE
// Optional: USER_PROJECT_MAP, RIZZBASE_EXAMPLES_DIR, RIZZBASE_BINARY

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in server secrets.`);
  return value;
}

async function requireSupabaseUser(accessToken) {
  const response = await fetch(`${required("SUPABASE_URL").replace(/\/$/, "")}/auth/v1/user`, {
    headers: {
      apikey: required("SUPABASE_ANON_KEY"),
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!response.ok) throw new Error("Supabase token verification failed.");
  const user = await response.json();
  if (!user.id) throw new Error("Supabase returned no user id.");
  return user;
}

async function readMapping(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function projectForUser(cloud, userId, mappingPath) {
  const mapping = await readMapping(mappingPath);
  if (mapping[userId]) return mapping[userId];
  const project = await cloud.createProject(`supabase-${userId}`);
  mapping[userId] = project.id;
  await mkdir(dirname(mappingPath), { recursive: true });
  await writeFile(mappingPath, JSON.stringify(mapping, null, 2), { mode: 0o600 });
  return project.id;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const user = await requireSupabaseUser(required("SUPABASE_ACCESS_TOKEN"));
const cloud = new RizzbaseCloud();
const dataDir = process.env.RIZZBASE_EXAMPLES_DIR || join(process.cwd(), ".rizzbase-supabase-demo");
const mappingPath = process.env.USER_PROJECT_MAP || join(dataDir, "user-projects.json");
const projectId = await projectForUser(cloud, user.id, mappingPath);
const localPath = join(dataDir, `${user.id}.rizz`);

const result = await cloud.sync(projectId, localPath, async ({ pulled }) => {
  const db = new Rizzbase(localPath, required("RIZZBASE_PASSPHRASE"));
  if (pulled || await exists(localPath)) {
    await db.open();
  } else {
    await mkdir(dataDir, { recursive: true });
    await db.create("Supabase bridge notes");
  }
  const collections = await db.listCollections();
  const collection = collections.find((item) => item.name === "notes") || await db.createCollection("notes");
  await db.createDocument(collection.id, `sync-${Date.now()}`, {
    message: "Synced through the Supabase auth bridge.",
    createdAt: new Date().toISOString(),
  });
});

console.log(`Synced project ${projectId} to version ${result.version}.`);

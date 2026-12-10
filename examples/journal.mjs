import { randomUUID } from "node:crypto";
import { openExampleProject, promptSession, recordError } from "./common.mjs";

// Encrypted personal journal. Entries stay in one local .rizz Project.
// No account, no server, no network call.
const input = promptSession();

try {
  const { db, collection } = await openExampleProject("journal.rizz", "Journal", "entries");
  console.log(`Journal entries are stored in the encrypted Project at ${db.path}`);

  while (true) {
    const action = (await input.question("\n[a]dd entry  [l]ist  [q]uit > ")).trim().toLowerCase();
    if (action === "q") break;

    if (action === "a") {
      const mood = (await input.question("Mood: ")).trim();
      const text = (await input.question("Entry: ")).trim();
      if (!text) {
        console.log("Entry text is required.");
        continue;
      }
      const id = `entry-${Date.now()}-${randomUUID().slice(0, 8)}`;
      await db.createDocument(collection.id, id, {
        mood: mood || "unspecified",
        text,
        createdAt: new Date().toISOString(),
      });
      console.log(`Saved entry ${id}.`);
      continue;
    }

    if (action === "l") {
      const entries = await db.queryCollection(collection.id)
        .orderBy("createdAt", "desc")
        .limit(20)
        .exec();
      if (!entries.length) {
        console.log("No entries yet.");
        continue;
      }
      for (const entry of entries) {
        console.log(`\n${entry.data.createdAt} [${entry.data.mood}]\n${entry.data.text}`);
      }
      continue;
    }

    console.log("Choose a, l, or q.");
  }
} catch (error) {
  recordError(error);
} finally {
  input.close();
}

import {
  DocumentQuery,
  Rizzbase,
  RizzbaseError,
  installEngine,
  type BatchMutation,
  type Collection,
  type Document,
  type DocumentInput,
  type DocumentQueryPage,
  type InstallEngineOptions,
  type JsonValue,
} from "../src/index.js";

async function example() {
  const db = new Rizzbase("./example.rizz", "private passphrase");
  await db.open();
  const lobby = await db.createLobby("general");
  await db.createYap(lobby.id, "welcome", { message: "hello" });
  const value = await db.getYap<{ message: string }>(lobby.id, "welcome");
  const results = await db.query(lobby.id)
    .where("message", "==", "hello")
    .orderBy("message", "asc")
    .limit(5)
    .exec();
  await db.export("./backup.json");
  const restored = new Rizzbase("./restored.rizz", "another private passphrase");
  await restored.importBackup("./backup.json");
  const arbitrary: JsonValue = { nested: [1, true, null] };

  const collection: Collection = await db.createCollection("neutral");
  const collections: Collection[] = await db.listCollections();
  const input: DocumentInput<{ message: string }> = { id: "welcome", data: { message: "hello" } };
  const document: Document<{ message: string }> = await db.createDocument(collection.id, input.id, input.data);
  const documents: Document<{ message: string }>[] = await db.createDocuments(collection.id, [input]);
  const documentValue = await db.getDocument<{ message: string }>(collection.id, document.id);
  const listed: Document[] = await db.listDocuments(collection.id);
  await db.updateDocument(collection.id, document.id, { message: "updated" });
  const queried: Document[] = await db.queryDocuments(collection.id, { limit: 5 });
  const page: DocumentQueryPage = await db.queryDocumentPage(collection.id, { limit: 5 });
  const documentQuery: DocumentQuery = db.queryCollection(collection.id)
    .where("message", "==", "hello")
    .orderBy("message", "asc")
    .limit(5);
  const mutations: BatchMutation[] = [
    { operation: "collection.create", collectionId: "batch", name: "batch" },
    { operation: "document.create", collectionId: "batch", documentId: "entry", data: { value: 1 } },
    { operation: "document.update", collectionId: "batch", documentId: "entry", data: { value: 2 } },
    { operation: "collection.update", collectionId: "batch", name: "renamed" },
    { operation: "document.delete", collectionId: "batch", documentId: "entry" },
    { operation: "collection.delete", collectionId: "batch" },
  ];
  await db.applyBatch(mutations);
  await db.deleteDocument(collection.id, document.id);
  await db.deleteCollection(collection.id);

  const installOptions: InstallEngineOptions = {
    version: "1.3.0",
    installDir: "./bin",
    releaseBaseUrl: "https://github.com/Rizzbase/Rizzbase/releases/download",
    releaseApiUrl: "https://api.github.com/repos/Rizzbase/Rizzbase/releases/latest",
  };
  const installedPath: string = await installEngine(installOptions);

  void [
    value.message, results, arbitrary, collections, documents, documentValue,
    listed, queried, page, documentQuery, installedPath,
  ];
  try { await db.listYaps(lobby.id); }
  catch (error) {
    if (error instanceof RizzbaseError) console.error(error.code, error.message);
  }
}
void example;

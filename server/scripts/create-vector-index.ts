/**
 * Creates the Atlas Vector Search index on `chunks.embedding`.
 * Works against Atlas cloud and the `mongodb-atlas-local` image in docker-compose.
 * Run once: npm run create-index --workspace server
 */
import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI!;
const dbName = process.env.MONGODB_DB ?? "repolens";
const dims = Number(process.env.EMBEDDING_DIMENSIONS ?? 1024);

const client = new MongoClient(uri);
await client.connect();
const chunks = client.db(dbName).collection("chunks");
const existing = await chunks.listSearchIndexes("chunk_embedding").toArray();
if (existing.length) {
  console.log("Vector index already exists:", existing[0]?.status);
} else {
  await chunks.createSearchIndex({
    name: "chunk_embedding",
    type: "vectorSearch",
    definition: {
      fields: [
        { type: "vector", path: "embedding", numDimensions: dims, similarity: "cosine" },
        { type: "filter", path: "repoId" },
        { type: "filter", path: "path" },
      ],
    },
  });
  console.log(`Created vector index chunk_embedding (${dims} dims, cosine). It builds in the background.`);
}
await client.close();

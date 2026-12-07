import { config } from "../config.js";

/**
 * Voyage AI embeddings (voyage-code-3 is trained for code retrieval).
 * Documents and queries are embedded with different `input_type`s, which
 * measurably improves retrieval for asymmetric search (short question -> code).
 */
const ENDPOINT = "https://api.voyageai.com/v1/embeddings";
const BATCH = 64;

export async function embed(texts: string[], inputType: "document" | "query"): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    out.push(...(await embedBatch(texts.slice(i, i + BATCH), inputType)));
  }
  return out;
}

async function embedBatch(input: string[], inputType: "document" | "query", attempt = 0): Promise<number[][]> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config().VOYAGE_API_KEY}` },
    body: JSON.stringify({
      input,
      model: config().EMBEDDING_MODEL,
      input_type: inputType,
      output_dimension: config().EMBEDDING_DIMENSIONS,
      truncation: true,
    }),
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 4) {
    const wait = Number(res.headers.get("retry-after")) * 1000 || 2 ** attempt * 1000;
    await new Promise((r) => setTimeout(r, wait));
    return embedBatch(input, inputType, attempt + 1);
  }
  if (!res.ok) throw new Error(`Embedding request failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { data: Array<{ embedding: number[]; index: number }> };
  return body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

export async function embedQuery(text: string): Promise<number[]> {
  const [v] = await embed([text], "query");
  if (!v) throw new Error("No embedding returned");
  return v;
}

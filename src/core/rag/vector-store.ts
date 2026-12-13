import crypto from 'node:crypto';
import type { ProviderConfig, RagChunk, VectorBackendType } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { cosineSimilarity } from './embeddings.js';

export interface VectorSearchHit {
  chunkId: string;
  score: number;
}

export interface VectorStoreHealth {
  ok: boolean;
  backend: VectorBackendType;
  latencyMs: number;
  detail: string;
}

/**
 * Pluggable Vector Store abstraction supporting:
 *  - Embedded SQLite (zero-dependency local-first default)
 *  - External Qdrant REST API (HNSW ANN + payload filtering for production scale)
 */
export interface VectorStoreAdapter {
  readonly backend: VectorBackendType;
  upsertChunks(chunks: RagChunk[]): Promise<void>;
  deleteByDocumentId(documentId: string): Promise<void>;
  search(queryVector: number[], limit: number): Promise<VectorSearchHit[]>;
  healthCheck(): Promise<VectorStoreHealth>;
}

function toDeterministicUuid(input: string): string {
  const hex = crypto.createHash('md5').update(input).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export class SqliteVectorStore implements VectorStoreAdapter {
  public readonly backend: VectorBackendType = 'sqlite';

  constructor(private readonly db: ShokenDatabase) {}

  async upsertChunks(_chunks: RagChunk[]): Promise<void> {
    // Vectors are persisted atomically alongside chunks in SQLite rag_chunks
  }

  async deleteByDocumentId(_documentId: string): Promise<void> {
    // Cascade-deleted in SQLite rag_chunks
  }

  async search(queryVector: number[], limit: number): Promise<VectorSearchHit[]> {
    const allChunks = this.db.listAllRagChunks();
    const hits: VectorSearchHit[] = [];
    for (const chunk of allChunks) {
      const score = cosineSimilarity(queryVector, chunk.embedding);
      if (score > 0.02) {
        hits.push({ chunkId: chunk.id, score });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }

  async healthCheck(): Promise<VectorStoreHealth> {
    const start = performance.now();
    const count = this.db.listAllRagChunks().length;
    return {
      ok: true,
      backend: 'sqlite',
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      detail: `嵌入式 SQLite 向量索引就绪（当前 ${count} 条向量切片）`,
    };
  }
}

export class QdrantVectorStore implements VectorStoreAdapter {
  public readonly backend: VectorBackendType = 'qdrant';

  constructor(private readonly getConfig: () => ProviderConfig) {}

  private headers(cfg: ProviderConfig): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.qdrantApiKey && cfg.qdrantApiKey !== '<redacted>') {
      h['api-key'] = cfg.qdrantApiKey;
    }
    return h;
  }

  private baseUrl(cfg: ProviderConfig): string {
    return (cfg.qdrantUrl || 'http://127.0.0.1:6333').trim().replace(/\/+$/, '');
  }

  private collection(cfg: ProviderConfig): string {
    return (cfg.qdrantCollection || 'shoken_rag').trim();
  }

  private async ensureCollection(cfg: ProviderConfig, vectorSize: number): Promise<void> {
    const url = `${this.baseUrl(cfg)}/collections/${encodeURIComponent(this.collection(cfg))}`;
    const check = await fetch(url, {
      method: 'GET',
      headers: this.headers(cfg),
      signal: AbortSignal.timeout(6000),
    });
    if (check.ok) return;

    const create = await fetch(url, {
      method: 'PUT',
      headers: this.headers(cfg),
      body: JSON.stringify({
        vectors: {
          size: vectorSize,
          distance: 'Cosine',
        },
        hnsw_config: {
          m: 16,
          ef_construct: 100,
        },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!create.ok) {
      throw new Error(`Qdrant create collection failed (${create.status}): ${(await create.text()).slice(0, 180)}`);
    }
  }

  async upsertChunks(chunks: RagChunk[]): Promise<void> {
    if (chunks.length === 0) return;
    const cfg = this.getConfig();
    const dim = chunks[0]?.embedding.length ?? 256;
    await this.ensureCollection(cfg, dim);

    const points = chunks.map((c) => ({
      id: toDeterministicUuid(c.id),
      vector: c.embedding,
      payload: {
        chunkId: c.id,
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        headingPath: c.headingPath,
        tokenCount: c.tokenCount,
      },
    }));

    const res = await fetch(
      `${this.baseUrl(cfg)}/collections/${encodeURIComponent(this.collection(cfg))}/points?wait=true`,
      {
        method: 'PUT',
        headers: this.headers(cfg),
        body: JSON.stringify({ points }),
        signal: AbortSignal.timeout(12_000),
      }
    );
    if (!res.ok) {
      throw new Error(`Qdrant upsert failed (${res.status}): ${(await res.text()).slice(0, 180)}`);
    }
  }

  async deleteByDocumentId(documentId: string): Promise<void> {
    const cfg = this.getConfig();
    const res = await fetch(
      `${this.baseUrl(cfg)}/collections/${encodeURIComponent(this.collection(cfg))}/points/delete?wait=true`,
      {
        method: 'POST',
        headers: this.headers(cfg),
        body: JSON.stringify({
          filter: {
            must: [{ key: 'documentId', match: { value: documentId } }],
          },
        }),
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok && res.status !== 404) {
      throw new Error(`Qdrant delete failed (${res.status})`);
    }
  }

  async search(queryVector: number[], limit: number): Promise<VectorSearchHit[]> {
    const cfg = this.getConfig();
    const res = await fetch(
      `${this.baseUrl(cfg)}/collections/${encodeURIComponent(this.collection(cfg))}/points/search`,
      {
        method: 'POST',
        headers: this.headers(cfg),
        body: JSON.stringify({
          vector: queryVector,
          limit,
          with_payload: true,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok) {
      throw new Error(`Qdrant search failed (${res.status})`);
    }
    const body = (await res.json()) as {
      result?: Array<{ score: number; payload?: { chunkId?: string } }>;
    };
    return (body.result ?? [])
      .filter((r) => Boolean(r.payload?.chunkId))
      .map((r) => ({ chunkId: r.payload!.chunkId!, score: Number(r.score) }));
  }

  async healthCheck(): Promise<VectorStoreHealth> {
    const start = performance.now();
    const cfg = this.getConfig();
    try {
      const res = await fetch(`${this.baseUrl(cfg)}/collections`, {
        headers: this.headers(cfg),
        signal: AbortSignal.timeout(5000),
      });
      const latencyMs = Math.round(performance.now() - start);
      if (!res.ok) {
        return {
          ok: false,
          backend: 'qdrant',
          latencyMs,
          detail: `Qdrant HTTP ${res.status}: ${(await res.text()).slice(0, 120)}`,
        };
      }
      return {
        ok: true,
        backend: 'qdrant',
        latencyMs,
        detail: `Qdrant 已连接（${this.baseUrl(cfg)} / ${this.collection(cfg)}）`,
      };
    } catch (err) {
      return {
        ok: false,
        backend: 'qdrant',
        latencyMs: Math.round(performance.now() - start),
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export class PluggableVectorStore {
  private readonly sqlite: SqliteVectorStore;
  private readonly qdrant: QdrantVectorStore;

  constructor(
    db: ShokenDatabase,
    private readonly getConfig: () => ProviderConfig
  ) {
    this.sqlite = new SqliteVectorStore(db);
    this.qdrant = new QdrantVectorStore(getConfig);
  }

  activeBackend(): VectorBackendType {
    return this.getConfig().vectorBackend === 'qdrant' ? 'qdrant' : 'sqlite';
  }

  async upsertChunks(chunks: RagChunk[]): Promise<VectorBackendType> {
    if (this.activeBackend() === 'qdrant') {
      try {
        await this.qdrant.upsertChunks(chunks);
        return 'qdrant';
      } catch {
        // Fallback gracefully to embedded SQLite if external Qdrant is unreachable
        return 'sqlite';
      }
    }
    return 'sqlite';
  }

  async deleteByDocumentId(documentId: string): Promise<void> {
    if (this.activeBackend() === 'qdrant') {
      try {
        await this.qdrant.deleteByDocumentId(documentId);
      } catch {
        // Keep local SQLite consistent even if Qdrant is temporarily offline
      }
    }
  }

  async search(queryVector: number[], limit: number): Promise<{ hits: VectorSearchHit[]; backend: VectorBackendType }> {
    if (this.activeBackend() === 'qdrant') {
      try {
        const hits = await this.qdrant.search(queryVector, limit);
        return { hits, backend: 'qdrant' };
      } catch {
        const hits = await this.sqlite.search(queryVector, limit);
        return { hits, backend: 'sqlite' };
      }
    }
    const hits = await this.sqlite.search(queryVector, limit);
    return { hits, backend: 'sqlite' };
  }

  async healthCheck(override?: {
    vectorBackend?: VectorBackendType;
    qdrantUrl?: string;
    qdrantApiKey?: string;
    qdrantCollection?: string;
  }): Promise<VectorStoreHealth> {
    const backend = override?.vectorBackend ?? this.activeBackend();
    if (backend === 'qdrant') {
      const temp = new QdrantVectorStore(() => ({
        ...this.getConfig(),
        ...(override ?? {}),
      }));
      return temp.healthCheck();
    }
    return this.sqlite.healthCheck();
  }
}

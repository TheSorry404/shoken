import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RagChunk, RagDocument, RagRetrievedChunk, RagSearchResponse, VectorBackendType } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { scanUntrustedText } from '../policy/engine.js';
import { chunkDocument, estimateTokens, sha256 } from './chunker.js';
import { EmbeddingEngine, tokenizeForSignals } from './embeddings.js';
import type { PluggableVectorStore } from './vector-store.js';

const RRF_K = 60;

export interface IngestResult {
  document: RagDocument;
  embeddingBackend: 'remote' | 'local-hash';
  embeddingDim: number;
  vectorBackend: VectorBackendType;
  latencyMs: number;
}

function buildFtsQuery(rawQuery: string): string {
  const tokens = tokenizeForSignals(rawQuery)
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

export class HybridRagEngine {
  constructor(
    private readonly db: ShokenDatabase,
    private readonly embeddings: EmbeddingEngine,
    private readonly vectorStore: PluggableVectorStore
  ) {}

  async ingestTextWithStats(input: {
    title: string;
    sourcePath: string;
    content: string;
    mimeType?: string;
    maxChunkTokens?: number;
    overlapLines?: number;
  }): Promise<IngestResult> {
    const start = performance.now();
    const now = new Date().toISOString();
    const docId = `doc_${crypto.randomUUID().slice(0, 10)}`;
    const rawChunks = chunkDocument(input.content, {
      maxTokens: input.maxChunkTokens ?? 260,
      overlapLines: input.overlapLines ?? 2,
    });

    const chunks: RagChunk[] = [];
    let totalTokens = 0;
    let embeddingBackend: 'remote' | 'local-hash' = 'local-hash';
    let embeddingDim = 256;

    const batchInputs = rawChunks.map((rc) => `${input.title}\n${rc.headingPath}\n${rc.content}`);
    const embedded = await this.embeddings.embedBatch(batchInputs);

    for (let i = 0; i < rawChunks.length; i++) {
      const rc = rawChunks[i]!;
      const emb = embedded[i]!;
      embeddingBackend = emb.backend;
      embeddingDim = emb.vector.length;
      totalTokens += rc.tokenCount;
      chunks.push({
        id: `chk_${crypto.randomUUID().slice(0, 12)}`,
        documentId: docId,
        documentTitle: input.title,
        sourcePath: input.sourcePath,
        chunkIndex: rc.chunkIndex,
        headingPath: rc.headingPath,
        content: rc.content,
        tokenCount: rc.tokenCount,
        embedding: emb.vector,
        lineStart: rc.lineStart,
        lineEnd: rc.lineEnd,
      });
    }

    const doc: RagDocument = {
      id: docId,
      title: input.title,
      sourcePath: input.sourcePath,
      mimeType: input.mimeType ?? 'text/markdown',
      contentHash: sha256(input.content),
      chunkCount: chunks.length,
      tokenCount: totalTokens,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertRagDocument(doc, chunks);
    const vectorBackend = await this.vectorStore.upsertChunks(chunks);

    return {
      document: doc,
      embeddingBackend,
      embeddingDim,
      vectorBackend,
      latencyMs: Math.round(performance.now() - start),
    };
  }

  async ingestText(input: {
    title: string;
    sourcePath: string;
    content: string;
    mimeType?: string;
    maxChunkTokens?: number;
    overlapLines?: number;
  }): Promise<RagDocument> {
    const res = await this.ingestTextWithStats(input);
    return res.document;
  }

  async ingestDirectory(dirPath: string): Promise<RagDocument[]> {
    if (!fs.existsSync(dirPath)) return [];
    const ingested: RagDocument[] = [];
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (['node_modules', '.git', 'dist', '.shoken'].includes(entry.name)) continue;
        ingested.push(...(await this.ingestDirectory(fullPath)));
      } else if (/\.(md|txt|json|ts|tsx|py|yaml|yml)$/i.test(entry.name)) {
        const content = fs.readFileSync(fullPath, 'utf8');
        const headingLine = content.split('\n').find((l) => l.startsWith('# '));
        const title = headingLine ? headingLine.replace(/^#\s+/, '').trim() : entry.name;
        const doc = await this.ingestText({
          title,
          sourcePath: fullPath,
          content,
          mimeType: entry.name.endsWith('.md') ? 'text/markdown' : 'text/plain',
        });
        ingested.push(doc);
      }
    }
    return ingested;
  }

  /**
   * Re-embed all existing chunks with the currently configured Embedding model & Vector Store
   * (e.g. after switching from local-hash to text-embedding-3-small / BGE-M3 or enabling Qdrant).
   */
  async reindexAll(): Promise<{
    documentCount: number;
    chunkCount: number;
    embeddingBackend: 'remote' | 'local-hash';
    embeddingDim: number;
    vectorBackend: VectorBackendType;
    latencyMs: number;
  }> {
    const start = performance.now();
    const docs = this.db.listRagDocuments();
    const allChunks = this.db.listAllRagChunks();
    const chunksByDoc = new Map<string, RagChunk[]>();
    for (const ch of allChunks) {
      const list = chunksByDoc.get(ch.documentId) ?? [];
      list.push(ch);
      chunksByDoc.set(ch.documentId, list);
    }

    let embeddingBackend: 'remote' | 'local-hash' = 'local-hash';
    let embeddingDim = 256;
    let vectorBackend: VectorBackendType = this.vectorStore.activeBackend();
    let totalChunks = 0;

    for (const doc of docs) {
      const docChunks = chunksByDoc.get(doc.id) ?? [];
      const updatedChunks: RagChunk[] = [];
      for (const ch of docChunks) {
        const emb = await this.embeddings.embed(`${ch.documentTitle}\n${ch.headingPath}\n${ch.content}`);
        embeddingBackend = emb.backend;
        embeddingDim = emb.vector.length;
        updatedChunks.push({ ...ch, embedding: emb.vector });
      }
      totalChunks += updatedChunks.length;
      this.db.upsertRagDocument({ ...doc, updatedAt: new Date().toISOString() }, updatedChunks);
      vectorBackend = await this.vectorStore.upsertChunks(updatedChunks);
    }

    return {
      documentCount: docs.length,
      chunkCount: totalChunks,
      embeddingBackend,
      embeddingDim,
      vectorBackend,
      latencyMs: Math.round(performance.now() - start),
    };
  }

  listDocuments(): RagDocument[] {
    return this.db.listRagDocuments();
  }

  async deleteDocument(id: string): Promise<void> {
    this.db.deleteRagDocument(id);
    await this.vectorStore.deleteByDocumentId(id);
  }

  async search(
    query: string,
    options: {
      topK?: number;
      tokenBudget?: number;
      mode?: 'hybrid' | 'bm25' | 'vector';
      includeQuarantined?: boolean;
    } = {}
  ): Promise<RagSearchResponse> {
    const start = performance.now();
    const topK = options.topK ?? 6;
    const tokenBudget = options.tokenBudget ?? 1800;
    const mode = options.mode ?? 'hybrid';

    const allChunks = this.db.listAllRagChunks();
    const chunkById = new Map(allChunks.map((c) => [c.id, c]));

    // 1. Lexical Stage: SQLite FTS5 BM25
    const ftsQuery = buildFtsQuery(query);
    const bm25Hits = mode !== 'vector' && ftsQuery ? this.db.searchRagFts(ftsQuery, 30) : [];
    const bm25RankMap = new Map<string, { rank: number; score: number }>();
    bm25Hits.forEach((h, idx) => {
      bm25RankMap.set(h.chunkId, { rank: idx + 1, score: h.bm25 });
    });

    // 2. Semantic Stage: Pluggable Vector Store (SQLite Embedded or External Qdrant HNSW)
    const queryEmb = await this.embeddings.embed(query);
    let vectorBackend: VectorBackendType = this.vectorStore.activeBackend();
    const vectorRankMap = new Map<string, { rank: number; score: number }>();
    if (mode !== 'bm25') {
      const vecRes = await this.vectorStore.search(queryEmb.vector, 30);
      vectorBackend = vecRes.backend;
      vecRes.hits.forEach((h, idx) => {
        vectorRankMap.set(h.chunkId, { rank: idx + 1, score: h.score });
      });
    }

    // 3. Reciprocal Rank Fusion (RRF)
    const candidateIds = new Set<string>([...bm25RankMap.keys(), ...vectorRankMap.keys()]);
    const queryTokens = new Set(tokenizeForSignals(query));

    const scored: Array<{
      chunk: RagChunk;
      bm25Rank: number | null;
      bm25Score: number;
      vectorRank: number | null;
      vectorScore: number;
      rrfScore: number;
      rerankScore: number;
      quarantined: boolean;
      injectionSignals: string[];
      secretsRedacted: number;
      sanitizedContent: string;
    }> = [];

    for (const id of candidateIds) {
      const chunk = chunkById.get(id);
      if (!chunk) continue;

      const bm = bm25RankMap.get(id);
      const vec = vectorRankMap.get(id);

      let rrf = 0;
      if (bm) rrf += 1 / (RRF_K + bm.rank);
      if (vec) rrf += 1 / (RRF_K + vec.rank);

      // 4. Cross-signal Reranker: lexical coverage + heading boost + exact identifier bonus
      const chunkTokens = new Set(tokenizeForSignals(`${chunk.documentTitle} ${chunk.headingPath} ${chunk.content}`));
      let overlap = 0;
      for (const qt of queryTokens) {
        if (chunkTokens.has(qt)) overlap += 1;
      }
      const coverage = queryTokens.size > 0 ? overlap / queryTokens.size : 0;

      const headingTokens = new Set(tokenizeForSignals(`${chunk.documentTitle} ${chunk.headingPath}`));
      let headingOverlap = 0;
      for (const qt of queryTokens) {
        if (headingTokens.has(qt)) headingOverlap += 1;
      }
      const headingBoost = queryTokens.size > 0 ? (headingOverlap / queryTokens.size) * 0.2 : 0;

      const identifiers = query.match(/[a-zA-Z0-9]+[-_][a-zA-Z0-9_-]+/g) ?? [];
      let idBonus = 0;
      for (const ident of identifiers) {
        if (chunk.content.toLowerCase().includes(ident.toLowerCase())) {
          idBonus += 0.18;
        }
      }

      const rerankScore = Number((rrf * 35 + coverage * 0.45 + headingBoost + idBonus + (vec?.score ?? 0) * 0.35).toFixed(4));

      // 5. OWASP LLM01 / LLM02 Security Scan on Retrieved Context
      const scan = scanUntrustedText(chunk.content);

      scored.push({
        chunk,
        bm25Rank: bm?.rank ?? null,
        bm25Score: Number((bm?.score ?? 0).toFixed(4)),
        vectorRank: vec?.rank ?? null,
        vectorScore: Number((vec?.score ?? 0).toFixed(4)),
        rrfScore: Number(rrf.toFixed(5)),
        rerankScore,
        quarantined: scan.injectionDetected,
        injectionSignals: scan.injectionSignals,
        secretsRedacted: scan.secretsRedacted,
        sanitizedContent: scan.sanitizedText,
      });
    }

    scored.sort((a, b) => b.rerankScore - a.rerankScore);

    // 6. Token Budget Packing & Citation Assignment
    const packed: RagRetrievedChunk[] = [];
    let tokensUsed = 0;
    let quarantinedCount = 0;
    let citationCounter = 1;

    for (const item of scored) {
      if (item.quarantined) {
        quarantinedCount += 1;
        if (options.includeQuarantined !== false) {
          packed.push({
            citationId: 0,
            chunkId: item.chunk.id,
            documentId: item.chunk.documentId,
            documentTitle: item.chunk.documentTitle,
            sourcePath: item.chunk.sourcePath,
            headingPath: item.chunk.headingPath,
            content: `[QUARANTINED BY OWASP LLM01 GUARD: ${item.injectionSignals.join(', ')}]`,
            tokenCount: 0,
            bm25Rank: item.bm25Rank,
            bm25Score: item.bm25Score,
            vectorRank: item.vectorRank,
            vectorScore: item.vectorScore,
            rrfScore: item.rrfScore,
            rerankScore: item.rerankScore,
            quarantined: true,
            injectionSignals: item.injectionSignals,
            secretsRedacted: item.secretsRedacted,
          });
        }
        continue;
      }

      const activeCount = packed.filter((p) => !p.quarantined).length;
      if (activeCount >= topK) break;

      const chunkTokens = estimateTokens(item.sanitizedContent);
      if (tokensUsed + chunkTokens > tokenBudget && activeCount > 0) {
        continue;
      }

      tokensUsed += chunkTokens;
      packed.push({
        citationId: citationCounter++,
        chunkId: item.chunk.id,
        documentId: item.chunk.documentId,
        documentTitle: item.chunk.documentTitle,
        sourcePath: item.chunk.sourcePath,
        headingPath: item.chunk.headingPath,
        content: item.sanitizedContent,
        tokenCount: chunkTokens,
        bm25Rank: item.bm25Rank,
        bm25Score: item.bm25Score,
        vectorRank: item.vectorRank,
        vectorScore: item.vectorScore,
        rrfScore: item.rrfScore,
        rerankScore: item.rerankScore,
        quarantined: false,
        injectionSignals: [],
        secretsRedacted: item.secretsRedacted,
      });
    }

    return {
      query,
      mode,
      embeddingBackend: queryEmb.backend,
      vectorBackend,
      latencyMs: Math.round(performance.now() - start),
      totalCandidates: scored.length,
      tokenBudget,
      tokensUsed,
      quarantinedCount,
      results: packed,
    };
  }
}

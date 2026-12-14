import type { ProviderConfig } from '../types.js';

const LOCAL_VECTOR_DIM = 256;

function fnv1a(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function tokenizeForSignals(text: string): string[] {
  const normalized = text.toLowerCase();
  const latin = normalized.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [];
  const cjk = normalized.match(/[\u4e00-\u9fff]{1,2}/g) ?? [];
  return [...latin, ...cjk];
}

/**
 * Deterministic 256-dim local hybrid semantic-projection embedding.
 * Combines word unigrams, word bigrams, and character trigrams via signed feature hashing
 * so offline hybrid retrieval still captures morphological and phrase similarity reliably.
 */
export function computeLocalEmbedding(text: string): number[] {
  const vec = new Float64Array(LOCAL_VECTOR_DIM);
  const tokens = tokenizeForSignals(text);

  const addFeature = (feature: string, weight: number) => {
    const h1 = fnv1a(feature);
    const h2 = fnv1a(`s:${feature}`);
    const idx = h1 % LOCAL_VECTOR_DIM;
    const sign = h2 % 2 === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    addFeature(`w:${tok}`, 1.2);
    if (i + 1 < tokens.length) {
      addFeature(`b:${tok}_${tokens[i + 1]!}`, 0.9);
    }
    if (tok.length >= 4) {
      for (let j = 0; j <= tok.length - 3; j++) {
        addFeature(`c:${tok.slice(j, j + 3)}`, 0.35);
      }
    }
  }

  let norm = 0;
  for (let i = 0; i < LOCAL_VECTOR_DIM; i++) {
    norm += (vec[i] ?? 0) * (vec[i] ?? 0);
  }
  norm = Math.sqrt(norm) || 1;

  const out: number[] = new Array(LOCAL_VECTOR_DIM);
  for (let i = 0; i < LOCAL_VECTOR_DIM; i++) {
    out[i] = Number(((vec[i] ?? 0) / norm).toFixed(6));
  }
  return out;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

export class EmbeddingEngine {
  private readonly remoteCooldownUntil = new Map<string, number>();
  private static readonly COOLDOWN_MS = 5 * 60_000;

  constructor(private readonly getConfig: () => ProviderConfig) {}

  private resolveRemoteTarget(): { apiBase: string; apiKey: string; model: string; key: string } | null {
    const cfg = this.getConfig();
    const apiBase = (cfg.embedApiBase || cfg.apiBase || '').trim().replace(/\/+$/, '');
    const apiKey = (cfg.embedApiKey || cfg.apiKey || '').trim();
    const model = (cfg.embedModel || '').trim();
    if (cfg.provider === 'demo' || !apiBase || !apiKey || apiKey === '<redacted>' || !model) {
      return null;
    }
    const key = `${apiBase}::${model}`;
    const until = this.remoteCooldownUntil.get(key) ?? 0;
    if (Date.now() < until) {
      return null;
    }
    return { apiBase, apiKey, model, key };
  }

  private tripCooldown(key: string): void {
    this.remoteCooldownUntil.set(key, Date.now() + EmbeddingEngine.COOLDOWN_MS);
  }

  async embed(text: string): Promise<{ vector: number[]; backend: 'remote' | 'local-hash' }> {
    const target = this.resolveRemoteTarget();
    if (target) {
      try {
        const res = await fetch(`${target.apiBase}/embeddings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${target.apiKey}`,
          },
          body: JSON.stringify({
            model: target.model,
            input: text.slice(0, 8000),
          }),
          signal: AbortSignal.timeout(6000),
        });
        if (res.ok) {
          const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
          const emb = data.data?.[0]?.embedding;
          if (Array.isArray(emb) && emb.length > 0) {
            return { vector: emb, backend: 'remote' };
          }
        }
        // Endpoint does not support /embeddings or rejected the request -> trip cooldown so large docs never hang
        this.tripCooldown(target.key);
      } catch {
        this.tripCooldown(target.key);
      }
    }

    return { vector: computeLocalEmbedding(text), backend: 'local-hash' };
  }

  async embedBatch(
    texts: string[]
  ): Promise<Array<{ vector: number[]; backend: 'remote' | 'local-hash' }>> {
    if (texts.length === 0) return [];
    const results: Array<{ vector: number[]; backend: 'remote' | 'local-hash' }> = new Array(texts.length);
    const BATCH_SIZE = 48;

    for (let offset = 0; offset < texts.length; offset += BATCH_SIZE) {
      const slice = texts.slice(offset, offset + BATCH_SIZE).map((t) => t.slice(0, 8000));
      const target = this.resolveRemoteTarget();
      let remoteOk = false;

      if (target) {
        try {
          const res = await fetch(`${target.apiBase}/embeddings`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${target.apiKey}`,
            },
            body: JSON.stringify({
              model: target.model,
              input: slice,
            }),
            signal: AbortSignal.timeout(8000),
          });
          if (res.ok) {
            const data = (await res.json()) as {
              data?: Array<{ index?: number; embedding?: number[] }>;
            };
            if (Array.isArray(data.data) && data.data.length === slice.length) {
              const sorted = [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
              if (sorted.every((item) => Array.isArray(item.embedding) && item.embedding.length > 0)) {
                for (let i = 0; i < sorted.length; i++) {
                  results[offset + i] = { vector: sorted[i]!.embedding!, backend: 'remote' };
                }
                remoteOk = true;
              }
            }
          }
          if (!remoteOk) this.tripCooldown(target.key);
        } catch {
          this.tripCooldown(target.key);
        }
      }

      if (!remoteOk) {
        for (let i = 0; i < slice.length; i++) {
          results[offset + i] = { vector: computeLocalEmbedding(slice[i]!), backend: 'local-hash' };
        }
      }
    }

    return results;
  }
}

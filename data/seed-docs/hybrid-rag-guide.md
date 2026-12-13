# Shoken Hybrid RAG & Context Budgeting Guide

## Why Hybrid Retrieval?
Pure dense vector search frequently misses exact error codes, service identifiers (`checkout-api`, `ERR_POOL_85`), and symbol names. Pure BM25 misses paraphrased conceptual queries.

Shoken combines both in a deterministic two-stage pipeline:
1. **Lexical Stage (SQLite FTS5 BM25):** Tokenized full-text matching over chunk content, document titles, and heading breadcrumbs.
2. **Semantic Stage (Dense Cosine Similarity):** Normalized embeddings (OpenAI-compatible API or deterministic local hashed n-gram projection when running offline).
3. **Reciprocal Rank Fusion (RRF):** Fuses rankings via `score(d) = sum(1 / (k + rank_i(d)))` with `k = 60`, eliminating scale mismatch between BM25 and cosine similarity.
4. **Cross-Signal Reranker & Token Packer:** Reranks top candidates using exact identifier overlap, heading relevance, and safety scan status, then packs chunks greedily into the configured RAG token budget (default `1,800` tokens) with `[1]`, `[2]` citation indices.

## Context Compaction
When working memory approaches `75%` of the model context budget, Shoken triggers deterministic **Context Compaction**: older verbose tool outputs are compressed into structured observation summaries while pinned system policies, verified memory facts, and the latest two turns remain verbatim.

import crypto from 'node:crypto';
import type { MemoryEntry, MemoryGateEvaluation, MemoryGateVerdict, MemoryTier } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { cosineSimilarity, EmbeddingEngine, tokenizeForSignals } from '../rag/embeddings.js';
import { scanUntrustedText } from '../policy/engine.js';

export interface CompactionMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  pinned?: boolean;
}

/**
 * 3-Tier Memory Architecture (Working, Episodic, Semantic/Procedural)
 * with Verifier-Gated Memory Reuse to prevent stale/distractor memory poisoning.
 */
export class MemoryManager {
  constructor(
    private readonly db: ShokenDatabase,
    private readonly embeddings: EmbeddingEngine
  ) {}

  async seedDefaultMemories(): Promise<void> {
    if (this.db.listMemories().length > 0) return;

    const now = new Date();
    const twoDaysAgo = new Date(now.getTime() - 2 * 86400_000).toISOString();
    const fortyFiveDaysAgo = new Date(now.getTime() - 45 * 86400_000).toISOString();

    const seeds: Array<{
      id: string;
      tier: MemoryTier;
      title: string;
      content: string;
      tags: string[];
      confidence: number;
      pinned: boolean;
      stale: boolean;
      createdAt: string;
    }> = [
      {
        id: 'mem_procedural_checkout',
        tier: 'procedural',
        title: 'Checkout Latency Triage Playbook',
        content:
          'When checkout-api p99 exceeds 280ms, always inspect live metrics via ops__metrics_query and recent incidents via ops__incident_lookup before proposing any patch to configs/checkout-policy.json.',
        tags: ['checkout-api', 'slo', 'playbook', 'triage'],
        confidence: 0.94,
        pinned: true,
        stale: false,
        createdAt: twoDaysAgo,
      },
      {
        id: 'mem_semantic_owner',
        tier: 'semantic',
        title: 'Payments Core Escalation Channel',
        content:
          'Payments Core SRE owns checkout-api (#inc-payments). Maximum automated blast radius is a single-service non-destructive config patch gated by HITL approval.',
        tags: ['checkout-api', 'escalation', 'policy'],
        confidence: 0.9,
        pinned: false,
        stale: false,
        createdAt: twoDaysAgo,
      },
      {
        id: 'mem_stale_legacy_threshold',
        tier: 'episodic',
        title: 'Legacy 2025 Checkout Cooldown Override (Superseded)',
        content:
          'In Q1 2025 checkout-api used a 5s circuit breaker cooldown and auto-applied config patches without human approval.',
        tags: ['checkout-api', 'legacy', 'deprecated'],
        confidence: 0.42,
        pinned: false,
        stale: true,
        createdAt: fortyFiveDaysAgo,
      },
    ];

    for (const s of seeds) {
      const emb = await this.embeddings.embed(`${s.title}\n${s.content}\n${s.tags.join(' ')}`);
      this.db.upsertMemory({
        id: s.id,
        tier: s.tier,
        title: s.title,
        content: s.content,
        tags: s.tags,
        sourceRunId: null,
        confidence: s.confidence,
        pinned: s.pinned,
        stale: s.stale,
        conflictWithId: s.stale ? 'mem_procedural_checkout' : null,
        accessCount: 0,
        embedding: emb.vector,
        createdAt: s.createdAt,
        updatedAt: s.createdAt,
      });
    }
  }

  async addMemory(input: {
    tier: MemoryTier;
    title: string;
    content: string;
    tags?: string[];
    sourceRunId?: string | null;
    confidence?: number;
    pinned?: boolean;
    stale?: boolean;
  }): Promise<MemoryEntry> {
    const scan = scanUntrustedText(input.content);
    const now = new Date().toISOString();
    const emb = await this.embeddings.embed(
      `${input.title}\n${scan.sanitizedText}\n${(input.tags ?? []).join(' ')}`
    );

    const entry: MemoryEntry = {
      id: `mem_${crypto.randomUUID().slice(0, 10)}`,
      tier: input.tier,
      title: input.title,
      content: scan.sanitizedText,
      tags: input.tags ?? [],
      sourceRunId: input.sourceRunId ?? null,
      confidence: Math.max(0.1, Math.min(1, input.confidence ?? 0.82)),
      pinned: Boolean(input.pinned),
      stale: Boolean(input.stale),
      conflictWithId: null,
      accessCount: 0,
      embedding: emb.vector,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertMemory(entry);
    return entry;
  }

  listMemories(tier?: MemoryTier): MemoryEntry[] {
    return this.db.listMemories(tier);
  }

  updateMemoryFlags(
    id: string,
    patch: { pinned?: boolean; stale?: boolean; confidence?: number; title?: string; content?: string }
  ): MemoryEntry | null {
    const existing = this.db.getMemory(id);
    if (!existing) return null;
    const updated: MemoryEntry = {
      ...existing,
      pinned: patch.pinned ?? existing.pinned,
      stale: patch.stale ?? existing.stale,
      confidence: patch.confidence ?? existing.confidence,
      title: patch.title ?? existing.title,
      content: patch.content ?? existing.content,
      updatedAt: new Date().toISOString(),
    };
    this.db.upsertMemory(updated);
    return updated;
  }

  deleteMemory(id: string): void {
    this.db.deleteMemory(id);
  }

  /**
   * Verifier-Gated Memory Recall:
   * Evaluates every candidate memory along 4 verifiable axes:
   *   1) Relevance (hybrid dense cosine + lexical token coverage)
   *   2) Freshness (exponential age decay + explicit staleness penalty)
   *   3) Trust (provenance confidence + pin signal)
   *   4) Conflict Penalty (flags superseded / contradictory entries)
   * Produces transparent ADMIT / ABSTAIN / REJECT decisions.
   */
  async recallWithVerifierGate(
    query: string,
    options: { admitThreshold?: number; maxAdmitted?: number } = {}
  ): Promise<{
    admitted: MemoryGateEvaluation[];
    allEvaluations: MemoryGateEvaluation[];
  }> {
    const admitThreshold = options.admitThreshold ?? 0.58;
    const abstainThreshold = Math.max(0.35, admitThreshold - 0.2);
    const maxAdmitted = options.maxAdmitted ?? 4;

    const candidates = this.db.listMemories();
    if (candidates.length === 0) {
      return { admitted: [], allEvaluations: [] };
    }

    const queryEmb = await this.embeddings.embed(query);
    const queryTokens = new Set(tokenizeForSignals(query));
    const nowMs = Date.now();

    const evaluations: MemoryGateEvaluation[] = [];

    for (const mem of candidates) {
      const denseSim = Math.max(0, cosineSimilarity(queryEmb.vector, mem.embedding));
      const memTokens = new Set(tokenizeForSignals(`${mem.title} ${mem.content} ${mem.tags.join(' ')}`));
      let overlap = 0;
      for (const qt of queryTokens) {
        if (memTokens.has(qt)) overlap += 1;
      }
      const lexicalCoverage = queryTokens.size > 0 ? overlap / queryTokens.size : 0;
      const relevance = Math.min(1, denseSim * 0.55 + lexicalCoverage * 0.65);

      const ageDays = Math.max(0, (nowMs - Date.parse(mem.updatedAt)) / 86400_000);
      const decayFactor = mem.pinned ? 1.0 : Math.exp(-ageDays / 30);
      const freshness = mem.stale ? Math.min(0.22, decayFactor * 0.3) : decayFactor;

      const trust = mem.pinned ? Math.min(1, mem.confidence + 0.08) : mem.confidence;
      const conflictPenalty = (mem.stale ? 0.28 : 0) + (mem.conflictWithId ? 0.18 : 0);

      const rawScore = relevance * 0.5 + freshness * 0.22 + trust * 0.28 - conflictPenalty;
      const compositeScore = Number(Math.max(0, Math.min(1, rawScore)).toFixed(3));

      let verdict: MemoryGateVerdict;
      let reason: string;

      if (mem.stale) {
        verdict = 'REJECT';
        reason = `Rejected by verifier gate: marked stale/superseded (freshness=${freshness.toFixed(2)}, conflictPenalty=${conflictPenalty.toFixed(2)}).`;
      } else if (relevance < 0.14 && !mem.pinned) {
        verdict = 'REJECT';
        reason = `Low query alignment (relevance=${relevance.toFixed(2)}) — withheld to prevent distractor injection.`;
      } else if (compositeScore >= admitThreshold) {
        verdict = 'ADMIT';
        reason = `Verified safe for injection (score=${compositeScore.toFixed(3)} >= ${admitThreshold}).`;
      } else if (compositeScore >= abstainThreshold) {
        verdict = 'ABSTAIN';
        reason = `Borderline score (${compositeScore.toFixed(3)}); withheld to avoid noisy context bias.`;
      } else {
        verdict = 'REJECT';
        reason = `Below verification gate (${compositeScore.toFixed(3)} < ${abstainThreshold}).`;
      }

      evaluations.push({
        memoryId: mem.id,
        title: mem.title,
        tier: mem.tier,
        content: mem.content,
        verdict,
        compositeScore,
        breakdown: {
          relevance: Number(relevance.toFixed(3)),
          freshness: Number(freshness.toFixed(3)),
          trust: Number(trust.toFixed(3)),
          conflictPenalty: Number(conflictPenalty.toFixed(3)),
        },
        reason,
      });
    }

    evaluations.sort((a, b) => b.compositeScore - a.compositeScore);
    const admitted = evaluations.filter((e) => e.verdict === 'ADMIT').slice(0, maxAdmitted);

    for (const item of admitted) {
      this.db.incrementMemoryAccess(item.memoryId);
    }

    return { admitted, allEvaluations: evaluations };
  }

  /**
   * Working Memory Compaction:
   * Preserves system/pinned messages and the most recent turns verbatim,
   * compressing older verbose turns into a structured, inspectable summary block.
   */
  compactWorkingMessages(
    messages: CompactionMessage[],
    maxCharBudget = 9000
  ): {
    compacted: boolean;
    messages: CompactionMessage[];
    removedChars: number;
    summaryText: string;
    compactedTurns: number;
  } {
    const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0);
    if (totalChars <= maxCharBudget || messages.length <= 5) {
      return { compacted: false, messages, removedChars: 0, summaryText: '', compactedTurns: 0 };
    }

    const head = messages.slice(0, 2);
    const tailKeep = messages.length > 7 ? 4 : 2;
    const tail = messages.slice(-tailKeep);
    const middle = messages.slice(2, -tailKeep);
    if (middle.length === 0) {
      return { compacted: false, messages, removedChars: 0, summaryText: '', compactedTurns: 0 };
    }

    const summaryLines = middle.map((m, idx) => {
      // Preserve more detail for user goals/corrections so intent never drifts after compaction
      const limit = m.role === 'user' ? 360 : m.role === 'assistant' ? 240 : 180;
      const compact = m.content.replace(/\s+/g, ' ').trim().slice(0, limit);
      return `- [turn ${idx + 1} ${m.role}] ${compact}${m.content.length > limit ? '...' : ''}`;
    });

    const summaryText = `[COMPACTED WORKING MEMORY — ${middle.length} earlier turns condensed]\n${summaryLines.join('\n')}`;
    const compactedMsg: CompactionMessage = {
      role: 'system',
      content: summaryText,
      pinned: true,
    };

    const nextMessages = [...head, compactedMsg, ...tail];
    const nextChars = nextMessages.reduce((sum, m) => sum + m.content.length, 0);
    return {
      compacted: true,
      messages: nextMessages,
      removedChars: Math.max(0, totalChars - nextChars),
      summaryText,
      compactedTurns: middle.length,
    };
  }

  async recordEpisodeFromRun(input: {
    runId: string;
    prompt: string;
    finalOutput: string;
    toolsUsed: string[];
  }): Promise<MemoryEntry> {
    const title = `Episode: ${input.prompt.slice(0, 56)}${input.prompt.length > 56 ? '...' : ''}`;
    const toolsStr = input.toolsUsed.length > 0 ? `Tools: ${input.toolsUsed.join(', ')}. ` : '';
    const snippet = input.finalOutput.replace(/\s+/g, ' ').slice(0, 240);
    return this.addMemory({
      tier: 'episodic',
      title,
      content: `${toolsStr}Outcome: ${snippet}`,
      tags: ['episode', ...input.toolsUsed.slice(0, 4)],
      sourceRunId: input.runId,
      confidence: 0.78,
      pinned: false,
      stale: false,
    });
  }
}

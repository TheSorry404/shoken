import crypto from 'node:crypto';
import type {
  FreeformMemoryIngestResult,
  MemoryConflictPair,
  MemoryEntry,
  MemoryGateEvaluation,
  MemoryGateVerdict,
  MemoryTier,
  ProviderConfig,
} from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { cosineSimilarity, EmbeddingEngine, tokenizeForSignals } from '../rag/embeddings.js';
import { createLlmProvider } from '../llm/provider.js';
import { scanUntrustedText } from '../policy/engine.js';

const BOUNDARY_TAG_RE =
  /<\/?(?:system|assistant|user|verified_memory|retrieved_knowledge|active_skill|available_skills|skill_hint|current_time|client_environment|mandatory_skills|mandatory_skills_directive|untrusted_agent_rationale|research_ledger|active_plan|proceedings_main_program|negative_findings_warning|composition_rule|script|iframe|style)\b[^>]*>/gi;

const NEGATION_RE =
  /(不要|禁止|切勿|不得|别用|禁用|关闭|取消|不再|避免|never|don't|do not|must not|avoid|disable|forbid|no longer|not allowed)/i;
const AFFIRMATION_RE =
  /(必须|务必|始终|启用|开启|坚持|强制|总是|默认使用|always|must|enable|require|enforce|prefer|use\s+)/i;

interface ExtractedMemoryAtom {
  title: string;
  content: string;
  tier: MemoryTier;
  tags: string[];
  confidence: number;
  pinned: boolean;
}

export function escapeAndSanitizeMemoryText(raw: string): {
  text: string;
  escapedTagsCount: number;
  secretsRedacted: number;
  injectionDetected: boolean;
  injectionSignals: string[];
} {
  // 1. Strip non-printable ASCII control chars except \n and \t
  const cleanedCtrl = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // 2. Escape XML / prompt-boundary spoof tags so ingested memory cannot break prompt fences
  let escapedTagsCount = 0;
  const escaped = cleanedCtrl.replace(BOUNDARY_TAG_RE, (match) => {
    escapedTagsCount += 1;
    return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  });

  // 3. OWASP LLM01 injection & secret scan
  const scan = scanUntrustedText(escaped);
  return {
    text: scan.sanitizedText.trim(),
    escapedTagsCount,
    secretsRedacted: scan.secretsRedacted,
    injectionDetected: scan.injectionDetected,
    injectionSignals: scan.injectionSignals,
  };
}

function jaccardSimilarity(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractDistinctValues(text: string): Set<string> {
  const vals = new Set<string>();
  const matches = text.match(/\b\d+(?:\.\d+)?(?:ms|s|m|h|d|%|gb|mb|kb|k|px)?\b/gi) ?? [];
  for (const m of matches) vals.add(m.toLowerCase());
  return vals;
}

function detectContradictionSignal(aText: string, bText: string): string | null {
  const aNeg = NEGATION_RE.test(aText);
  const bNeg = NEGATION_RE.test(bText);
  const aAff = AFFIRMATION_RE.test(aText);
  const bAff = AFFIRMATION_RE.test(bText);
  if ((aNeg && bAff && !bNeg) || (bNeg && aAff && !aNeg)) {
    return '规则极性相反（肯定要求与禁止/禁用约束冲突）';
  }
  const numsA = extractDistinctValues(aText);
  const numsB = extractDistinctValues(bText);
  if (numsA.size > 0 && numsB.size > 0) {
    let shared = false;
    for (const v of numsA) {
      if (numsB.has(v)) shared = true;
    }
    if (!shared) {
      return `同主题数值参数存在差异（${Array.from(numsA).slice(0, 2).join(', ')} vs ${Array.from(numsB).slice(0, 2).join(', ')}）`;
    }
  }
  return null;
}

function inferTierHeuristic(text: string): MemoryTier {
  if (
    /(必须|不要|禁止|务必|优先|每次|规则|流程|步骤|规范|始终|切勿|默认|偏好|风格|always|never|must|should|avoid|prefer|workflow|checklist|rule|convention|playbook)/i.test(
      text
    )
  ) {
    return 'procedural';
  }
  if (
    /(昨天|上周|上次|刚刚|今天|去年|20\d{2}[-/年]|修复了|遇到了|事故|回滚|完成了|踩坑|报错|yesterday|incident|fixed|resolved|discovered|migrated|deployed|outage)/i.test(
      text
    )
  ) {
    return 'episodic';
  }
  return 'semantic';
}

function deriveTitle(sectionHeading: string, body: string): string {
  const kvMatch = /^([^:：\n]{2,26})[:：]\s*(.+)$/.exec(body);
  if (kvMatch && kvMatch[1]!.trim().length >= 2 && kvMatch[2]!.trim().length >= 4) {
    const k = kvMatch[1]!.trim();
    return sectionHeading ? `${sectionHeading} · ${k}`.slice(0, 42) : k.slice(0, 42);
  }
  const firstClause = body
    .split(/[。！？!?;；\n]/)[0]!
    .replace(/^[-*•\d.)、\s]+/, '')
    .trim();
  const base = firstClause.length > 34 ? `${firstClause.slice(0, 33)}…` : firstClause;
  return sectionHeading && !base.startsWith(sectionHeading)
    ? `${sectionHeading} · ${base}`.slice(0, 46)
    : base || '用户笔记记忆';
}

function splitFreeformDeterministic(rawText: string, defaultPinned = false): ExtractedMemoryAtom[] {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  let currentHeading = '';
  const rawChunks: Array<{ heading: string; text: string }> = [];
  let paraBuf: string[] = [];

  const flushPara = () => {
    const joined = paraBuf.join(' ').replace(/\s+/g, ' ').trim();
    paraBuf = [];
    if (!joined) return;
    if (joined.length <= 240) {
      rawChunks.push({ heading: currentHeading, text: joined });
      return;
    }
    // Split long paragraph cleanly along sentence terminators
    const sentences = joined
      .split(/(?<=[。！？!?]|\.\s+)/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6);
    if (sentences.length <= 1) {
      rawChunks.push({ heading: currentHeading, text: joined.slice(0, 460) });
      return;
    }
    let acc = '';
    for (const s of sentences) {
      if (acc && acc.length + s.length > 220) {
        rawChunks.push({ heading: currentHeading, text: acc.trim() });
        acc = s;
      } else {
        acc = acc ? `${acc} ${s}` : s;
      }
    }
    if (acc.trim()) rawChunks.push({ heading: currentHeading, text: acc.trim() });
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      continue;
    }
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushPara();
      currentHeading = headingMatch[1]!.replace(/[*`#]/g, '').trim().slice(0, 28);
      continue;
    }
    const bulletMatch = /^(?:[-*•+]|(?:\d{1,2}|[（(]\d{1,2}[）)])[.)、])\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      flushPara();
      const itemText = bulletMatch[1]!.trim();
      if (itemText.length >= 6) {
        rawChunks.push({ heading: currentHeading, text: itemText });
      }
      continue;
    }
    paraBuf.push(trimmed);
  }
  flushPara();

  // Handle single-line semicolon-separated lists when no bullets/paragraphs were used
  const expanded: Array<{ heading: string; text: string }> = [];
  for (const c of rawChunks) {
    if (rawChunks.length === 1 && c.text.length > 48 && /[；;]/.test(c.text)) {
      const parts = c.text
        .split(/[；;]/)
        .map((p) => p.trim())
        .filter((p) => p.length >= 6);
      if (parts.length >= 2) {
        for (const p of parts) expanded.push({ heading: c.heading, text: p });
        continue;
      }
    }
    expanded.push(c);
  }

  return expanded
    .filter((c) => c.text.trim().length >= 6)
    .slice(0, 24)
    .map((c) => {
      const content = c.text.slice(0, 480);
      const tier = inferTierHeuristic(content);
      const title = deriveTitle(c.heading, content);
      const tags = Array.from(new Set(tokenizeForSignals(`${c.heading} ${content}`)))
        .filter((t) => t.length >= 2 && t.length <= 24)
        .slice(0, 4);
      const pinned =
        defaultPinned ||
        /(务必|永远|严禁|核心原则|始终记住|must always|hard rule|critical constraint)/i.test(content);
      return {
        title,
        content,
        tier,
        tags: tags.length > 0 ? tags : ['user-note'],
        confidence: tier === 'procedural' ? 0.9 : 0.85,
        pinned,
      };
    });
}

function tryExtractJsonArray(raw: string): Array<Record<string, unknown>> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(raw);
  const candidate = (fenced ? fenced[1] : raw) ?? '';
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : null;
  } catch {
    return null;
  }
}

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
    conflictWithId?: string | null;
  }): Promise<MemoryEntry> {
    const cleanTitle = escapeAndSanitizeMemoryText(input.title).text || input.title.trim();
    const cleanBody = escapeAndSanitizeMemoryText(input.content);
    const now = new Date().toISOString();
    const emb = await this.embeddings.embed(
      `${cleanTitle}\n${cleanBody.text}\n${(input.tags ?? []).join(' ')}`
    );

    const entry: MemoryEntry = {
      id: `mem_${crypto.randomUUID().slice(0, 10)}`,
      tier: input.tier,
      title: cleanTitle,
      content: cleanBody.text,
      tags: input.tags ?? [],
      sourceRunId: input.sourceRunId ?? null,
      confidence: Math.max(0.1, Math.min(1, input.confidence ?? 0.82)),
      pinned: Boolean(input.pinned),
      stale: Boolean(input.stale),
      conflictWithId: input.conflictWithId ?? null,
      accessCount: 0,
      embedding: emb.vector,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertMemory(entry);
    return entry;
  }

  /**
   * Freeform Memory Ingestion & Auto-Atomization Pipeline:
   * 1) Pre-scans raw notes for prompt-injection payloads & leaked secrets
   * 2) Splits into atomic self-contained entries (LLM extractor when configured, deterministic splitter fallback)
   * 3) Escapes prompt-boundary XML/HTML spoof tags & normalizes whitespace on every atom
   * 4) Deduplicates near-identical entries (>= 84% hybrid similarity) & flags conflicting updates
   * 5) Embeds and commits atomic memories into the Verifier-Gated 3-tier Memory store
   */
  async ingestFreeformMemory(
    rawText: string,
    options: {
      cfg?: ProviderConfig;
      defaultPinned?: boolean;
      tags?: string[];
    } = {}
  ): Promise<FreeformMemoryIngestResult> {
    const trimmed = rawText.trim();
    if (!trimmed) {
      return {
        mode: 'heuristic',
        created: [],
        skippedDuplicates: [],
        blockedInjections: [],
        conflicts: [],
        escapedTagsCount: 0,
        secretsRedactedCount: 0,
      };
    }

    const extraTags = (options.tags ?? []).map((t) => t.trim()).filter(Boolean);
    let mode: 'llm' | 'heuristic' = 'heuristic';
    let atoms: ExtractedMemoryAtom[] = [];

    if (options.cfg && options.cfg.provider !== 'demo') {
      try {
        const preClean = escapeAndSanitizeMemoryText(trimmed);
        const llm = createLlmProvider(options.cfg);
        const res = await llm.generateTurn({
          prompt: 'Atomize user freeform memory notes',
          messages: [
            {
              role: 'system',
              content: [
                'You are a strict Memory Atomizer for a long-term AI agent memory store.',
                'Split the user notes into self-contained, atomic memory entries (1 to 16 items).',
                'NEVER invent facts, numbers, paths, or rules not explicitly present in the input.',
                'Preserve the user original language. Classify each item tier as:',
                '- "procedural": preferences, rules, workflows, dos/donts, coding or writing style constraints',
                '- "semantic": durable facts, architecture, people, tools, domains, long-term goals',
                '- "episodic": dated events, past incidents, completed milestones, specific bug fixes',
                'Return ONLY a JSON array: [{"title":"concise title <=36 chars","content":"atomic clean statement","tier":"procedural"|"semantic"|"episodic","tags":["tag1","tag2"],"confidence":0.88,"pinned":false}]',
              ].join('\n'),
            },
            {
              role: 'user',
              content: preClean.text.slice(0, 8000),
            },
          ],
          tools: [],
          ragCitations: [],
          quarantinedCount: 0,
          admittedMemories: [],
          rejectedMemories: [],
          stepNumber: 0,
        });
        const parsed = tryExtractJsonArray(res.content);
        if (parsed && parsed.length > 0) {
          atoms = parsed
            .map((item) => {
              const content = String(item.content ?? '').trim();
              const title = String(item.title ?? '').trim() || deriveTitle('', content);
              const rawTier = String(item.tier ?? '').toLowerCase();
              const tier: MemoryTier =
                rawTier === 'procedural' || rawTier === 'episodic' || rawTier === 'semantic'
                  ? rawTier
                  : inferTierHeuristic(content);
              const tags = Array.isArray(item.tags)
                ? item.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 5)
                : [];
              const confidence = Math.max(0.5, Math.min(0.98, Number(item.confidence) || 0.86));
              const pinned = Boolean(options.defaultPinned || item.pinned);
              return { title, content, tier, tags, confidence, pinned };
            })
            .filter((a) => a.content.length >= 6)
            .slice(0, 20);
          if (atoms.length > 0) {
            mode = 'llm';
          }
        }
      } catch {
        // Fallback to deterministic splitter
      }
    }

    if (atoms.length === 0) {
      atoms = splitFreeformDeterministic(trimmed, Boolean(options.defaultPinned));
      mode = 'heuristic';
    }

    const created: MemoryEntry[] = [];
    const skippedDuplicates: FreeformMemoryIngestResult['skippedDuplicates'] = [];
    const blockedInjections: FreeformMemoryIngestResult['blockedInjections'] = [];
    const conflicts: MemoryConflictPair[] = [];
    let escapedTagsCount = 0;
    let secretsRedactedCount = 0;

    const existingPool = this.db.listMemories().filter((m) => !m.stale);

    for (const atom of atoms) {
      const titleSan = escapeAndSanitizeMemoryText(atom.title);
      const bodySan = escapeAndSanitizeMemoryText(atom.content);
      escapedTagsCount += titleSan.escapedTagsCount + bodySan.escapedTagsCount;
      secretsRedactedCount += titleSan.secretsRedacted + bodySan.secretsRedacted;

      if (titleSan.injectionDetected || bodySan.injectionDetected) {
        blockedInjections.push({
          excerpt: atom.content.slice(0, 140),
          signals: Array.from(new Set([...titleSan.injectionSignals, ...bodySan.injectionSignals])),
        });
        continue;
      }

      if (bodySan.text.length < 4) continue;

      const mergedTags = Array.from(new Set([...atom.tags, ...extraTags])).slice(0, 6);
      const emb = await this.embeddings.embed(`${titleSan.text}\n${bodySan.text}\n${mergedTags.join(' ')}`);
      const atomTokens = tokenizeForSignals(`${titleSan.text} ${bodySan.text}`);
      const normContent = bodySan.text.toLowerCase().replace(/\s+/g, ' ');

      let bestDup: { mem: MemoryEntry; sim: number } | null = null;
      let bestConflict: { mem: MemoryEntry; sim: number; reason: string } | null = null;

      for (const existing of existingPool) {
        const existingNorm = existing.content.toLowerCase().replace(/\s+/g, ' ');
        const existingTokens = tokenizeForSignals(`${existing.title} ${existing.content}`);
        const dense = Math.max(0, cosineSimilarity(emb.vector, existing.embedding));
        const lex = jaccardSimilarity(atomTokens, existingTokens);
        const setA = new Set(atomTokens);
        const setB = new Set(existingTokens);
        let inter = 0;
        for (const t of setA) {
          if (setB.has(t)) inter += 1;
        }
        const minSize = Math.min(setA.size, setB.size);
        const overlapCoeff = minSize > 0 ? inter / minSize : 0;
        const contra = detectContradictionSignal(
          `${titleSan.text} ${bodySan.text}`,
          `${existing.title} ${existing.content}`
        );

        const isContained =
          !contra &&
          ((normContent.length >= 16 && existingNorm.includes(normContent)) ||
            (overlapCoeff >= 0.9 && dense >= 0.7));
        const sim =
          normContent === existingNorm
            ? 1.0
            : isContained
              ? Number(Math.max(0.88, dense * 0.55 + overlapCoeff * 0.45).toFixed(3))
              : Number((dense * 0.55 + lex * 0.45).toFixed(3));

        if (!contra && sim >= 0.84) {
          if (!bestDup || sim > bestDup.sim) {
            bestDup = { mem: existing, sim };
          }
        } else if (sim >= 0.36 && contra) {
          if (!bestConflict || sim > bestConflict.sim) {
            bestConflict = { mem: existing, sim, reason: contra };
          }
        }
      }

      if (bestDup) {
        skippedDuplicates.push({
          title: titleSan.text,
          existingId: bestDup.mem.id,
          existingTitle: bestDup.mem.title,
          similarity: bestDup.sim,
        });
        this.db.incrementMemoryAccess(bestDup.mem.id);
        continue;
      }

      const now = new Date().toISOString();
      const entry: MemoryEntry = {
        id: `mem_${crypto.randomUUID().slice(0, 10)}`,
        tier: atom.tier,
        title: titleSan.text.slice(0, 64),
        content: bodySan.text,
        tags: mergedTags,
        sourceRunId: null,
        confidence: atom.confidence,
        pinned: atom.pinned,
        stale: false,
        conflictWithId: bestConflict ? bestConflict.mem.id : null,
        accessCount: 0,
        embedding: emb.vector,
        createdAt: now,
        updatedAt: now,
      };

      this.db.upsertMemory(entry);
      existingPool.unshift(entry);
      created.push(entry);

      if (bestConflict) {
        conflicts.push({
          id: `${bestConflict.mem.id}__${entry.id}`,
          memoryA: bestConflict.mem,
          memoryB: entry,
          similarity: bestConflict.sim,
          reason: bestConflict.reason,
        });
      }
    }

    return {
      mode,
      created,
      skippedDuplicates,
      blockedInjections,
      conflicts,
      escapedTagsCount,
      secretsRedactedCount,
    };
  }

  private getDismissedConflictKeys(): Set<string> {
    const raw = this.db.getSetting<string[]>('dismissed_memory_conflicts') ?? [];
    return new Set(Array.isArray(raw) ? raw : []);
  }

  private pairKey(idA: string, idB: string): string {
    return idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`;
  }

  /**
   * Lists active memory conflicts (explicit conflict links + detected rule/parameter contradictions).
   */
  listMemoryConflicts(): MemoryConflictPair[] {
    const all = this.db.listMemories();
    const byId = new Map(all.map((m) => [m.id, m]));
    const dismissed = this.getDismissedConflictKeys();
    const seenPairs = new Set<string>();
    const pairs: MemoryConflictPair[] = [];

    // 1. Explicit conflict links where both memories exist and neither is stale (or newer conflicts with older)
    for (const mem of all) {
      if (!mem.conflictWithId) continue;
      const other = byId.get(mem.conflictWithId);
      if (!other || mem.stale || other.stale) continue;
      const key = this.pairKey(mem.id, other.id);
      if (dismissed.has(key) || seenPairs.has(key)) continue;
      seenPairs.add(key);

      const dense = Math.max(0, cosineSimilarity(mem.embedding, other.embedding));
      const lex = jaccardSimilarity(
        tokenizeForSignals(`${mem.title} ${mem.content}`),
        tokenizeForSignals(`${other.title} ${other.content}`)
      );
      const sim = Number((dense * 0.55 + lex * 0.45).toFixed(3));
      const contra =
        detectContradictionSignal(`${mem.title} ${mem.content}`, `${other.title} ${other.content}`) ??
        '已标记为同主题潜在冲突记忆';
      const [older, newer] = mem.createdAt >= other.createdAt ? [other, mem] : [mem, other];
      pairs.push({ id: key, memoryA: older, memoryB: newer, similarity: sim, reason: contra });
    }

    // 2. Scan active memories for unlinked rule/parameter contradictions
    const active = all.filter((m) => !m.stale).slice(0, 60);
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i]!;
        const b = active[j]!;
        const key = this.pairKey(a.id, b.id);
        if (dismissed.has(key) || seenPairs.has(key)) continue;

        const dense = Math.max(0, cosineSimilarity(a.embedding, b.embedding));
        const lex = jaccardSimilarity(
          tokenizeForSignals(`${a.title} ${a.content}`),
          tokenizeForSignals(`${b.title} ${b.content}`)
        );
        const sim = Number((dense * 0.55 + lex * 0.45).toFixed(3));
        if (sim < 0.42) continue;

        const contra = detectContradictionSignal(`${a.title} ${a.content}`, `${b.title} ${b.content}`);
        if (!contra) continue;
        seenPairs.add(key);
        const [older, newer] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
        pairs.push({ id: key, memoryA: older, memoryB: newer, similarity: sim, reason: contra });
      }
    }

    return pairs.sort((x, y) => y.similarity - x.similarity);
  }

  /**
   * Resolves a memory conflict pair via keep_a, keep_b, merge, or dismiss.
   */
  async resolveMemoryConflict(input: {
    memoryAId: string;
    memoryBId: string;
    action: 'keep_a' | 'keep_b' | 'merge' | 'dismiss';
    mergedTitle?: string;
    mergedContent?: string;
  }): Promise<{ ok: boolean; kept?: MemoryEntry; archivedId?: string }> {
    const a = this.db.getMemory(input.memoryAId);
    const b = this.db.getMemory(input.memoryBId);
    if (!a || !b) return { ok: false };

    const now = new Date().toISOString();
    const key = this.pairKey(a.id, b.id);

    if (input.action === 'dismiss') {
      const dismissed = this.getDismissedConflictKeys();
      dismissed.add(key);
      this.db.setSetting('dismissed_memory_conflicts', Array.from(dismissed).slice(-200));
      if (a.conflictWithId === b.id) this.db.upsertMemory({ ...a, conflictWithId: null, updatedAt: now });
      if (b.conflictWithId === a.id) this.db.upsertMemory({ ...b, conflictWithId: null, updatedAt: now });
      return { ok: true };
    }

    if (input.action === 'keep_a' || input.action === 'keep_b') {
      const winner = input.action === 'keep_a' ? a : b;
      const loser = input.action === 'keep_a' ? b : a;
      const nextWinner: MemoryEntry = {
        ...winner,
        stale: false,
        conflictWithId: null,
        confidence: Math.min(0.98, Math.max(winner.confidence, 0.88)),
        updatedAt: now,
      };
      const nextLoser: MemoryEntry = {
        ...loser,
        stale: true,
        pinned: false,
        conflictWithId: winner.id,
        updatedAt: now,
      };
      this.db.upsertMemory(nextWinner);
      this.db.upsertMemory(nextLoser);
      return { ok: true, kept: nextWinner, archivedId: loser.id };
    }

    // merge: combine into newer/winner record and archive the other
    const cleanTitle = escapeAndSanitizeMemoryText(input.mergedTitle?.trim() || b.title || a.title).text;
    const cleanContent = escapeAndSanitizeMemoryText(
      input.mergedContent?.trim() || `${b.content}\n（合并自原记录：${a.content}）`
    ).text;
    const mergedTags = Array.from(new Set([...a.tags, ...b.tags])).slice(0, 6);
    const emb = await this.embeddings.embed(`${cleanTitle}\n${cleanContent}\n${mergedTags.join(' ')}`);

    const mergedEntry: MemoryEntry = {
      ...b,
      title: cleanTitle,
      content: cleanContent,
      tags: mergedTags,
      stale: false,
      conflictWithId: null,
      pinned: a.pinned || b.pinned,
      confidence: Math.min(0.98, Math.max(a.confidence, b.confidence, 0.9)),
      embedding: emb.vector,
      updatedAt: now,
    };
    const archivedA: MemoryEntry = {
      ...a,
      stale: true,
      pinned: false,
      conflictWithId: b.id,
      updatedAt: now,
    };
    this.db.upsertMemory(mergedEntry);
    this.db.upsertMemory(archivedA);
    return { ok: true, kept: mergedEntry, archivedId: a.id };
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

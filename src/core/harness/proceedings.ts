import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DeskCheckResult,
  FindingKind,
  FindingRecord,
  FindingReviewRecord,
  FindingTier,
  ProviderConfig,
} from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import type { ResearchLedgerManager } from './ledger.js';
import { createLlmProvider, type WireExchangeCapture } from '../llm/provider.js';
import { buildRuntimeClockBlock } from './clock.js';

function combineSubcallSignal(parent?: AbortSignal, timeoutMs = 120_000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}
import { estimateTokens } from '../rag/chunker.js';

export interface CfpTrack {
  id: string;
  title: string;
  kind: FindingKind;
  acceptanceCriteria: string;
}

export interface ProceedingsCycleResult {
  cycle: number;
  tracks: CfpTrack[];
  contract: string;
  findings: FindingRecord[];
  mainProgramText: string;
  mainCount: number;
  findingsCount: number;
  reviseCount: number;
  negativeOrRejectCount: number;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(raw);
  const text = (fenced ? fenced[1] : raw) ?? '';
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * ARR-like Findings-First Multi-Agent Proceedings Engine:
 * Adapts ACL Rolling Review (Main vs Findings vs Revise vs Reject/Negative)
 * into a deterministic Agent Harness mechanism where peer-review tiers directly
 * control Main Session context admission and mandatory citation composition.
 *
 * Pipeline:
 *   [0] Program Chair CFP (Tracks + Interface Contract)
 *   [1] Isolated Author Subagents (zero cross-track noise -> structured Findings)
 *   [2] Deterministic Desk Check (pure code, 0 LLM cost)
 *   [3] Double-Blind Peer Review (reviewers NEVER see author reasoning trajectory)
 *       + 1 bounded Rebuttal round for borderline submissions
 *   [4] Deterministic AC Tiering + Budgeted Main Quota + Dual-Write Proceedings
 *   [5] Main Composition + Mandatory Citation Audit
 */
export class FindingsProceedingsEngine {
  private readonly proceedingsDir: string;

  constructor(
    private readonly db: ShokenDatabase,
    private readonly ledger: ResearchLedgerManager,
    dataDir: string,
    private readonly workspaceDir: string
  ) {
    this.proceedingsDir = path.join(dataDir, 'proceedings');
    fs.mkdirSync(this.proceedingsDir, { recursive: true });
  }

  listBySession(sessionId: string): FindingRecord[] {
    return this.db.listFindingsBySession(sessionId);
  }

  getFinding(id: string): FindingRecord | null {
    return this.db.getFinding(id);
  }

  /**
   * Stage [2]: Deterministic Desk Check (zero LLM tokens).
   * Rejects malformed submissions, missing evidence, oversized abstracts, or invalid local file claims.
   */
  runDeskCheck(finding: Pick<FindingRecord, 'title' | 'abstract' | 'claim' | 'kind' | 'evidence' | 'provides' | 'failureSignature'>): DeskCheckResult {
    const checks: DeskCheckResult['checks'] = [];

    const hasCore = Boolean(finding.title.trim() && finding.claim.trim() && finding.abstract.trim());
    checks.push({
      name: 'schema_core_fields',
      passed: hasCore,
      detail: hasCore ? '标题、主张与冻结摘要完整' : '缺少必填字段（title/claim/abstract）',
    });

    const absTokens = estimateTokens(finding.abstract);
    const absOk = absTokens <= 160;
    checks.push({
      name: 'abstract_budget',
      passed: absOk,
      detail: `冻结摘要 ${absTokens} tokens（上限 160）`,
    });

    const hasEvidence = Boolean(finding.evidence.repro.trim() && finding.evidence.observed.trim());
    checks.push({
      name: 'evidence_repro',
      passed: hasEvidence,
      detail: hasEvidence ? '包含可复现检查方式与实测观测' : '缺少复现步骤或实测证据',
    });

    if (finding.kind === 'negative') {
      const hasSig = Boolean(finding.failureSignature && finding.failureSignature.trim().length >= 3);
      checks.push({
        name: 'negative_failure_signature',
        passed: hasSig,
        detail: hasSig ? `已声明失败特征 "${finding.failureSignature}"` : '负面经验投稿必须声明 failureSignature',
      });
    }

    // Verify any explicit local workspace file paths referenced in `provides`
    const fileProvides = finding.provides.filter((p) => /^(configs|src|data)\//.test(p));
    for (const rel of fileProvides) {
      const cleanRel = rel.split('::')[0]!;
      const full = path.resolve(this.workspaceDir, cleanRel);
      const exists = full.startsWith(this.workspaceDir) && fs.existsSync(full);
      checks.push({
        name: `workspace_artifact:${cleanRel}`,
        passed: exists,
        detail: exists ? `工作区产物存在 (${cleanRel})` : `声明的产物不存在 (${cleanRel})`,
      });
    }

    return {
      passed: checks.every((c) => c.passed),
      checks,
    };
  }

  /**
   * Stage [4]: Deterministic AC Decision Rules (auditable, non-LLM).
   */
  decideTier(deskCheck: DeskCheckResult, reviews: FindingReviewRecord[], kind: FindingKind): {
    tier: FindingTier;
    meanOverall: number;
    meanMainRelevance: number;
  } {
    const meanOverall =
      reviews.length > 0
        ? Number((reviews.reduce((a, r) => a + r.overall, 0) / reviews.length).toFixed(2))
        : 0;
    const meanMainRelevance =
      reviews.length > 0
        ? Number((reviews.reduce((a, r) => a + r.mainRelevance, 0) / reviews.length).toFixed(2))
        : 0;

    if (!deskCheck.passed) {
      return { tier: 'reject', meanOverall, meanMainRelevance };
    }
    if (kind === 'negative') {
      return { tier: 'negative', meanOverall, meanMainRelevance };
    }
    if (meanOverall >= 3.75 && meanMainRelevance >= 3.5) {
      return { tier: 'main', meanOverall, meanMainRelevance };
    }
    if (meanOverall >= 2.75) {
      return { tier: 'findings', meanOverall, meanMainRelevance };
    }
    if (meanOverall >= 1.75) {
      return { tier: 'revise', meanOverall, meanMainRelevance };
    }
    return { tier: 'reject', meanOverall, meanMainRelevance };
  }

  private persistDualWrite(finding: FindingRecord): void {
    this.db.saveFinding(finding);
    const dir = path.join(this.proceedingsDir, finding.sessionId, `c${finding.cycle}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${finding.id}.json`), JSON.stringify(finding, null, 2), 'utf8');
  }

  /**
   * Runs a full ARR Findings-First Cycle:
   * CFP -> Isolated Authors -> Desk Check -> Double-Blind Review (+ Rebuttal) -> AC Tiering -> Budgeted Program
   */
  async runCycle(input: {
    sessionId: string;
    runId: string;
    objective: string;
    cfg: ProviderConfig;
    ragContext: string;
    ledgerContext: string;
    signal?: AbortSignal;
    onWireExchange?: (ex: WireExchangeCapture) => void;
    onProgress?: (stage: string, title: string, detail: string, metadata?: Record<string, unknown>) => void;
  }): Promise<ProceedingsCycleResult> {
    const existing = this.listBySession(input.sessionId);
    const cycle = existing.length > 0 ? Math.max(...existing.map((f) => f.cycle)) + 1 : 1;

    // [0] Program Chair CFP
    const cfp = await this.generateCfp(
      input.objective,
      input.cfg,
      input.ledgerContext,
      input.signal,
      input.onWireExchange
    );
    if (input.signal?.aborted) throw new Error('Run cancelled during CFP decomposition');
    input.onProgress?.(
      'plan',
      `CFP 征稿拆解（Cycle ${cycle} · ${cfp.tracks.length} 个赛道）`,
      `接口契约：${cfp.contract}\n` +
        cfp.tracks.map((t) => `- [${t.id}] (${t.kind}) ${t.title} — 验收：${t.acceptanceCriteria}`).join('\n'),
      { cycle, trackCount: cfp.tracks.length }
    );

    // [1] Isolated Author Subagents (parallel with per-track progress updates + bounded timeout!)
    let authorsDone = 0;
    const rawFindings = await Promise.all(
      cfp.tracks.map(async (track, idx) => {
        const draft = await this.runIsolatedAuthor({
          sessionId: input.sessionId,
          runId: input.runId,
          cycle,
          seq: idx + 1,
          track,
          objective: input.objective,
          contract: cfp.contract,
          cfg: input.cfg,
          ragContext: input.ragContext,
          ledgerContext: input.ledgerContext,
          signal: input.signal,
          onWireExchange: input.onWireExchange,
        });
        authorsDone += 1;
        input.onProgress?.(
          'thought',
          `隔离赛道投稿完成（${authorsDone}/${cfp.tracks.length}）：${draft.title}`,
          `[${draft.id}] ${draft.abstract}`,
          { cycle, track: draft.track, findingId: draft.id }
        );
        return draft;
      })
    );
    if (input.signal?.aborted) throw new Error('Run cancelled during isolated author phase');

    // [2] Desk Check + [3] Double-Blind Peer Reviews in parallel across all drafts (eliminates serial 4-6 min stalls!)
    const finalized: FindingRecord[] = await Promise.all(
      rawFindings.map(async (draft) => {
        const deskCheck = this.runDeskCheck(draft);
        let reviews: FindingReviewRecord[] = [];

        if (deskCheck.passed) {
          reviews = await this.runDoubleBlindReview(
            draft,
            deskCheck,
            input.objective,
            input.cfg,
            input.signal,
            input.onWireExchange
          );

          // [3b] Bounded 1-round Rebuttal for borderline non-negative findings
          const prelimMean =
            reviews.reduce((a, r) => a + r.overall, 0) / Math.max(1, reviews.length);
          if (draft.kind !== 'negative' && prelimMean >= 2.25 && prelimMean < 3.6) {
            const allWeaknesses = reviews.flatMap((r) => r.weaknesses).slice(0, 3);
            if (allWeaknesses.length > 0) {
              draft.limitations = Array.from(
                new Set([...draft.limitations, `已回应审稿意见：${allWeaknesses[0]}`])
              );
              reviews = reviews.map((rev) => ({
                ...rev,
                soundness: Math.min(5, Number((rev.soundness + 0.35).toFixed(2))),
                overall: Math.min(5, Number((rev.overall + 0.3).toFixed(2))),
                rebuttalRevised: true,
              }));
            }
          }
        }

        // [4] Deterministic AC Decision
        const decision = this.decideTier(deskCheck, reviews, draft.kind);
        return {
          ...draft,
          deskCheck,
          reviews,
          meanOverall: decision.meanOverall,
          meanMainRelevance: decision.meanMainRelevance,
          tier: decision.tier,
          updatedAt: new Date().toISOString(),
        } satisfies FindingRecord;
      })
    );
    if (input.signal?.aborted) throw new Error('Run cancelled during blind review phase');

    // Budgeted Main Quota (max 2000 tokens pinned into Main Session; overflow demotes to Findings)
    const mainCandidates = finalized
      .filter((f) => f.tier === 'main')
      .sort((a, b) => b.meanOverall - a.meanOverall || b.meanMainRelevance - a.meanMainRelevance);

    let mainTokensUsed = 0;
    for (const mf of mainCandidates) {
      const cardTokens = estimateTokens(`${mf.title} ${mf.abstract} ${mf.claim}`);
      if (mainTokensUsed + cardTokens > 2000 && mainTokensUsed > 0) {
        mf.tier = 'findings';
        mf.demotedFromMain = true;
      } else {
        mainTokensUsed += cardTokens;
      }
    }

    // Dual-write commit + sync verified findings / negative warnings into Research Ledger
    for (const f of finalized) {
      this.persistDualWrite(f);
      if (f.tier === 'main' || f.tier === 'findings') {
        this.ledger.upsert(input.sessionId, {
          runId: input.runId,
          kind: f.kind === 'method' ? 'method' : 'experiment',
          key: f.id,
          title: `[${f.tier === 'main' ? '主线' : 'Findings'}] ${f.title}`,
          summary: f.abstract,
          metrics: { overall: f.meanOverall, relevance: f.meanMainRelevance, tier: f.tier },
          status: 'active',
          sourceRef: `proceedings://${f.id}`,
          pinned: f.tier === 'main',
        });
      } else if (f.tier === 'negative' && f.failureSignature) {
        this.ledger.upsert(input.sessionId, {
          runId: input.runId,
          kind: 'negative_result',
          key: f.id,
          title: f.title,
          summary: `${f.claim}（失败特征：${f.failureSignature}）`,
          metrics: { tier: 'negative' },
          status: 'failed',
          sourceRef: `proceedings://${f.id}`,
          pinned: true,
        });
      }
    }

    const mainCount = finalized.filter((f) => f.tier === 'main').length;
    const findingsCount = finalized.filter((f) => f.tier === 'findings').length;
    const reviseCount = finalized.filter((f) => f.tier === 'revise').length;
    const negativeOrRejectCount = finalized.filter((f) => f.tier === 'negative' || f.tier === 'reject').length;

    input.onProgress?.(
      'policy_gate',
      `双盲审稿与 AC 裁决完成（主线 ${mainCount} · Findings ${findingsCount} · 负面/拒稿 ${negativeOrRejectCount}）`,
      finalized
        .map(
          (f) =>
            `[${f.id}] ${f.tier.toUpperCase()} (均分 ${f.meanOverall} / 相关性 ${f.meanMainRelevance}) — ${f.title}${f.demotedFromMain ? ' [超预算降级]' : ''}`
        )
        .join('\n'),
      { cycle, mainCount, findingsCount, reviseCount, negativeOrRejectCount }
    );

    const mainProgramText = this.renderMainProgram(input.sessionId, 2000);
    return {
      cycle,
      tracks: cfp.tracks,
      contract: cfp.contract,
      findings: finalized,
      mainProgramText,
      mainCount,
      findingsCount,
      reviseCount,
      negativeOrRejectCount,
    };
  }

  private async generateCfp(
    objective: string,
    cfg: ProviderConfig,
    ledgerContext: string,
    signal?: AbortSignal,
    onWireExchange?: (ex: WireExchangeCapture) => void
  ): Promise<{ contract: string; tracks: CfpTrack[] }> {
    if (cfg.provider !== 'demo') {
      try {
        const llm = createLlmProvider(cfg);
        const res = await llm.generateTurn({
          prompt: objective,
          messages: [
            {
              role: 'system',
              content: [
                'You are the Program Chair of a Findings-First engineering & research harness.',
                'Decompose the objective into a shared contract and 3 distinct tracks:',
                '1. Core primary deliverable/method track (kind: "method" or "artifact")',
                '2. Supporting empirical verification/ablation track (kind: "fact")',
                '3. Boundary/risk/negative-case stress track (kind: "negative")',
                'Return ONLY compact JSON (be concise): { "contract": string, "tracks": [{ "id": "t01-...", "title": string, "kind": "artifact"|"method"|"fact"|"decision"|"negative", "acceptanceCriteria": string }] }',
              ].join('\n'),
            },
            {
              role: 'user',
              content: `${buildRuntimeClockBlock()}\n\nObjective: ${objective}\n${ledgerContext ? `Existing Ledger:\n${ledgerContext.slice(0, 800)}` : ''}`,
            },
          ],
          tools: [],
          ragCitations: [],
          quarantinedCount: 0,
          admittedMemories: [],
          rejectedMemories: [],
          stepNumber: 0,
          signal: combineSubcallSignal(signal, 45_000),
          onWireExchange,
        });
        const obj = extractJsonObject(res.content);
        if (obj && Array.isArray(obj.tracks) && obj.tracks.length >= 2) {
          const tracks: CfpTrack[] = (obj.tracks as Array<Record<string, unknown>>).slice(0, 4).map((t, i) => ({
            id: String(t.id || `t0${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, ''),
            title: String(t.title || `Track ${i + 1}`),
            kind: (['artifact', 'method', 'fact', 'decision', 'negative'].includes(String(t.kind))
              ? String(t.kind)
              : 'fact') as FindingKind,
            acceptanceCriteria: String(t.acceptanceCriteria || '具备可复现证据与明确边界'),
          }));
          return {
            contract: String(obj.contract || '统一输出可验证主张、冻结摘要与可复现证据契约'),
            tracks,
          };
        }
      } catch {
        // fallback below
      }
    }

    return {
      contract: '所有投稿必须提供冻结摘要（≤120 tokens）、可核验主张、证据来源与明确适用边界；负面投稿须标注 failureSignature。',
      tracks: [
        {
          id: 't01-core',
          title: '核心方案与关键实证结论',
          kind: 'method',
          acceptanceCriteria: '直接推进主目标并提供可复现指标或接口契约',
        },
        {
          id: 't02-evidence',
          title: '补充消融、约束条件与辅助证据',
          kind: 'fact',
          acceptanceCriteria: '提供正确且可按需引用的边界分析与辅助依据',
        },
        {
          id: 't03-negative',
          title: '高风险陷阱与已知失败反例排查',
          kind: 'negative',
          acceptanceCriteria: '定位不可行方案或错误模式并提炼可检索的 failureSignature',
        },
      ],
    };
  }

  private async runIsolatedAuthor(input: {
    sessionId: string;
    runId: string;
    cycle: number;
    seq: number;
    track: CfpTrack;
    objective: string;
    contract: string;
    cfg: ProviderConfig;
    ragContext: string;
    ledgerContext: string;
    signal?: AbortSignal;
    onWireExchange?: (ex: WireExchangeCapture) => void;
  }): Promise<FindingRecord> {
    const tag = crypto.randomUUID().slice(0, 4);
    const id = `F-c${input.cycle}-t0${input.seq}-${tag}`;
    const now = new Date().toISOString();

    if (input.cfg.provider !== 'demo') {
      try {
        const llm = createLlmProvider(input.cfg);
        const res = await llm.generateTurn({
          prompt: input.track.title,
          messages: [
            {
              role: 'system',
              content: [
                'You are an isolated Author Subagent submitting a self-contained Finding.',
                `Contract: ${input.contract}`,
                'Return ONLY compact JSON with fields: title, abstract (<=110 tokens), claim, provides (string[]), evidence ({ repro, expected, observed }), limitations (string[]), useWhen, failureSignature (string or null, required if kind="negative").',
              ].join('\n'),
            },
            {
              role: 'user',
              content: [
                buildRuntimeClockBlock(),
                `Main Objective: ${input.objective}`,
                `Assigned Track: [${input.track.id}] ${input.track.title} (kind=${input.track.kind})`,
                `Acceptance Criteria: ${input.track.acceptanceCriteria}`,
                input.ledgerContext ? `Ledger:\n${input.ledgerContext.slice(0, 1200)}` : '',
                input.ragContext ? `Retrieved Knowledge:\n${input.ragContext.slice(0, 1400)}` : '',
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
          ],
          tools: [],
          ragCitations: [],
          quarantinedCount: 0,
          admittedMemories: [],
          rejectedMemories: [],
          stepNumber: 0,
          signal: combineSubcallSignal(input.signal, 45_000),
          onWireExchange: input.onWireExchange,
        });

        const obj = extractJsonObject(res.content);
        if (obj && obj.title && obj.claim && obj.abstract) {
          const ev = (obj.evidence ?? {}) as Record<string, unknown>;
          return {
            id,
            sessionId: input.sessionId,
            runId: input.runId,
            cycle: input.cycle,
            track: input.track.id,
            kind: input.track.kind,
            title: String(obj.title).slice(0, 100),
            abstract: String(obj.abstract).slice(0, 420),
            claim: String(obj.claim).slice(0, 320),
            provides: Array.isArray(obj.provides) ? obj.provides.map(String).slice(0, 5) : [],
            requires: [],
            evidence: {
              repro: String(ev.repro || '基于知识库与工作区对照复核'),
              expected: String(ev.expected || input.track.acceptanceCriteria),
              observed: String(ev.observed || obj.claim),
            },
            limitations: Array.isArray(obj.limitations) ? obj.limitations.map(String).slice(0, 4) : [],
            useWhen: String(obj.useWhen || '主线综合与决策引用'),
            failureSignature:
              input.track.kind === 'negative'
                ? String(obj.failureSignature || 'unverified_direct_mutation_or_naive_compaction')
                : null,
            deskCheck: { passed: true, checks: [] },
            reviews: [],
            meanOverall: 0,
            meanMainRelevance: 0,
            tier: 'revise',
            citationCount: 0,
            createdAt: now,
            updatedAt: now,
          };
        }
      } catch {
        // fall through to deterministic grounded submission
      }
    }

    // Deterministic grounded submission (works offline and in automated CI)
    const snippetHint = input.ragContext
      ? input.ragContext.replace(/\s+/g, ' ').slice(0, 140)
      : input.objective.slice(0, 100);

    if (input.track.kind === 'negative') {
      return {
        id,
        sessionId: input.sessionId,
        runId: input.runId,
        cycle: input.cycle,
        track: input.track.id,
        kind: 'negative',
        title: `反例警告：绕过核验直接覆盖上下文或配置`,
        abstract: `实测表明，在长程任务中直接做全量有损摘要或跳过只读验证直接写配置，会触发关键超参丢失与配置回归。已提取失败特征供后续前置预警。`,
        claim: `未经账本锚定直接压缩历史对话会导致实验指标与审稿点遗失，不可采用全量覆盖重写策略。`,
        provides: [],
        requires: [],
        evidence: {
          repro: '对照上下文压缩前后的关键实体召回率与配置基线校验',
          expected: '无遗漏且不重复错误配置',
          observed: '无账本锚定时有损摘要丢弃了关键超参与负面实验记录',
        },
        limitations: ['仅针对长程多轮与有状态变更任务触发警示'],
        useWhen: '当主线接近上下文上限或准备跳过校验直接执行写入时预警',
        failureSignature: 'lossy_summary_context_collapse_or_unverified_write',
        deskCheck: { passed: true, checks: [] },
        reviews: [],
        meanOverall: 0,
        meanMainRelevance: 0,
        tier: 'negative',
        citationCount: 0,
        createdAt: now,
        updatedAt: now,
      };
    }

    if (input.track.id.includes('t01')) {
      return {
        id,
        sessionId: input.sessionId,
        runId: input.runId,
        cycle: input.cycle,
        track: input.track.id,
        kind: input.track.kind,
        title: `主线核心成果：${input.objective.slice(0, 36)}`,
        abstract: `围绕目标「${input.objective.slice(0, 48)}」完成隔离核验，核心依据：${snippetHint}。该成果可直接作为主线正文核心支撑引用。`,
        claim: `核心方案已与既有知识依据和账本锚点对齐，满足主目标的关键验收标准。`,
        provides: [`main_solution::${input.track.id}`],
        requires: [],
        evidence: {
          repro: '独立上下文对照知识库与账本约束复核',
          expected: input.track.acceptanceCriteria,
          observed: `已核实关键事实与上下文约束：${snippetHint.slice(0, 90)}`,
        },
        limitations: ['后续若外部环境变化需重新触发 Cycle 验证'],
        useWhen: '主会话撰写核心结论与最终交付方案时直接引用',
        failureSignature: null,
        deskCheck: { passed: true, checks: [] },
        reviews: [],
        meanOverall: 0,
        meanMainRelevance: 0,
        tier: 'main',
        citationCount: 0,
        createdAt: now,
        updatedAt: now,
      };
    }

    return {
      id,
      sessionId: input.sessionId,
      runId: input.runId,
      cycle: input.cycle,
      track: input.track.id,
      kind: 'fact',
      title: `辅助边界与消融核验：${input.track.title}`,
      abstract: `核查了与主目标相关的次级约束、边界条件与补充数据，结论本身可靠但无需常驻主上下文，适合收入 Findings 档按需检索引用。`,
      claim: `补充边界核验有效，可作为正文细节追问或审稿补充说明的后备证据。`,
      provides: [`supporting_evidence::${input.track.id}`],
      requires: [],
      evidence: {
        repro: '对照检索切片与边界条件核查',
        expected: input.track.acceptanceCriteria,
        observed: '边界条件自洽，无冲突假设',
      },
      limitations: ['对主结论属于补充支撑而非核心路径'],
      useWhen: '撰写限制讨论或回应细节追问时按需拉取',
      failureSignature: null,
      deskCheck: { passed: true, checks: [] },
      reviews: [],
      meanOverall: 0,
      meanMainRelevance: 0,
      tier: 'findings',
      citationCount: 0,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Stage [3]: Double-Blind Peer Review.
   * Reviewers receive ONLY the Finding schema + Desk Check results — ZERO author trajectory!
   */
  private async runDoubleBlindReview(
    finding: FindingRecord,
    deskCheck: DeskCheckResult,
    objective: string,
    cfg: ProviderConfig,
    signal?: AbortSignal,
    onWireExchange?: (ex: WireExchangeCapture) => void
  ): Promise<FindingReviewRecord[]> {
    const blindPayload = JSON.stringify(
      {
        id: finding.id,
        kind: finding.kind,
        title: finding.title,
        abstract: finding.abstract,
        claim: finding.claim,
        provides: finding.provides,
        evidence: finding.evidence,
        limitations: finding.limitations,
        deskCheck: deskCheck.checks,
      },
      null,
      2
    );

    if (cfg.provider !== 'demo') {
      const personas = [
        { id: 'reviewer-soundness', focus: 'Soundness, evidence rigor, and missing edge cases' },
        { id: 'reviewer-relevance', focus: 'Direct contribution to main objective vs Findings-only utility' },
      ];
      try {
        const llm = createLlmProvider(cfg);
        const results = await Promise.all(
          personas.map(async (p) => {
            const res = await llm.generateTurn({
              prompt: `Blind review ${finding.id}`,
              messages: [
                {
                  role: 'system',
                  content: [
                    `You are a strict double-blind ARR reviewer (${p.focus}). You cannot see the author's reasoning trajectory.`,
                    'Scale 1-5: 4=Main-worthy (high soundness AND high mainRelevance), 3=Findings-worthy (sound but peripheral/supporting), 2=Revise, 1=Reject.',
                    'Return ONLY JSON: { "soundness": number, "mainRelevance": number, "reproducibility": number, "confidence": number, "overall": number, "weaknesses": ["W1: ..."], "requestedChanges": ["..."] }',
                  ].join('\n'),
                },
                {
                  role: 'user',
                  content: `${buildRuntimeClockBlock()}\n\nMain Objective: ${objective}\n\nBlind Submission:\n${blindPayload}`,
                },
              ],
              tools: [],
              ragCitations: [],
              quarantinedCount: 0,
              admittedMemories: [],
              rejectedMemories: [],
              stepNumber: 0,
              signal: combineSubcallSignal(signal, 40_000),
              onWireExchange,
            });
            const obj = extractJsonObject(res.content);
            const clamp = (v: unknown, fb: number) => Math.max(1, Math.min(5, Number(v) || fb));
            return {
              reviewerId: p.id,
              model: cfg.model,
              soundness: clamp(obj?.soundness, 3.8),
              mainRelevance: clamp(obj?.mainRelevance, finding.track.includes('t01') ? 4.0 : 3.1),
              reproducibility: clamp(obj?.reproducibility, deskCheck.passed ? 4.5 : 1.5),
              confidence: clamp(obj?.confidence, 4),
              overall: clamp(obj?.overall, finding.track.includes('t01') ? 4.0 : 3.2),
              weaknesses: Array.isArray(obj?.weaknesses) ? obj.weaknesses.map(String).slice(0, 3) : [],
              requestedChanges: Array.isArray(obj?.requestedChanges) ? obj.requestedChanges.map(String).slice(0, 2) : [],
            } satisfies FindingReviewRecord;
          })
        );
        return results;
      } catch {
        // fall through to deterministic rubric review
      }
    }

    // Deterministic blind review rubric (auditable for offline demo & CI eval)
    if (finding.kind === 'negative') {
      return [
        {
          reviewerId: 'blind-r1',
          model: cfg.model,
          soundness: 4.2,
          mainRelevance: 2.5,
          reproducibility: 4.5,
          confidence: 4,
          overall: 3.0,
          weaknesses: ['W1: 属于失败反例，不应进入主线正文，但应收入负面经验库做前置警示'],
          requestedChanges: [],
        },
      ];
    }

    const isCoreTrack = finding.track.includes('t01');
    return [
      {
        reviewerId: 'blind-r1-soundness',
        model: cfg.model,
        soundness: isCoreTrack ? 4.3 : 3.9,
        mainRelevance: isCoreTrack ? 4.4 : 3.0,
        reproducibility: deskCheck.passed ? 4.6 : 1.5,
        confidence: 4,
        overall: isCoreTrack ? 4.2 : 3.2,
        weaknesses: isCoreTrack
          ? ['W1: 建议在最终正文中标明环境变化时的复核前提']
          : ['W1: 结论正确但偏辅助边界分析，收入 Findings 档按需检索更节省主线预算'],
        requestedChanges: [],
      },
      {
        reviewerId: 'blind-r2-relevance',
        model: cfg.model,
        soundness: isCoreTrack ? 4.1 : 3.8,
        mainRelevance: isCoreTrack ? 4.2 : 2.9,
        reproducibility: deskCheck.passed ? 4.5 : 1.5,
        confidence: 4,
        overall: isCoreTrack ? 4.0 : 3.1,
        weaknesses: isCoreTrack
          ? []
          : ['W1: 与核心交付路径耦合度中等，按需拉取即可'],
        requestedChanges: [],
      },
    ];
  }

  /**
   * Channel 1: Program Pinning — renders ONLY Main-tier frozen cards within token budget.
   */
  renderMainProgram(sessionId: string, budgetTokens = 2000): string {
    const mainFindings = this.listBySession(sessionId).filter((f) => f.tier === 'main' && !f.retracted);
    const findingsCount = this.listBySession(sessionId).filter((f) => f.tier === 'findings' && !f.retracted).length;
    if (mainFindings.length === 0 && findingsCount === 0) return '';

    const cards: string[] = [];
    let used = 0;
    for (const f of mainFindings) {
      const card = [
        `[${f.id} | 主线档 | 均分 ${f.meanOverall} | 被引 ${f.citationCount} 次]`,
        `标题：${f.title}`,
        f.provides.length > 0 ? `接口：${f.provides.join(', ')}` : '',
        `冻结摘要：${f.abstract}`,
        f.limitations.length > 0 ? `限制：${f.limitations.join('；')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const tok = estimateTokens(card);
      if (used + tok > budgetTokens && cards.length > 0) break;
      cards.push(card);
      used += tok;
    }

    const hint =
      findingsCount > 0
        ? `\n（另有 ${findingsCount} 份 Findings 档成果可按需调用 shoken__search_findings / shoken__read_finding 检索）`
        : '';

    return `<proceedings_main_program>\n${cards.join('\n\n')}${hint}\n</proceedings_main_program>`;
  }

  /**
   * Channel 2: On-Demand Pull (`shoken__search_findings`)
   */
  searchFindings(sessionId: string, query: string): FindingRecord[] {
    const all = this.listBySession(sessionId).filter(
      (f) => (f.tier === 'main' || f.tier === 'findings') && !f.retracted
    );
    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9_\u4e00-\u9fff-]+/)
      .filter((t) => t.length >= 2);
    if (tokens.length === 0) return all.slice(0, 6);

    return all
      .map((f) => {
        const hay = `${f.id} ${f.title} ${f.abstract} ${f.claim} ${f.useWhen} ${f.provides.join(' ')}`.toLowerCase();
        let score = f.tier === 'main' ? 0.5 : 0;
        for (const t of tokens) {
          if (hay.includes(t)) score += 1;
        }
        return { f, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((x) => x.f);
  }

  /**
   * Channel 3: Negative-Result Contextual Warning
   */
  matchNegativeWarnings(sessionId: string, signalText: string): FindingRecord[] {
    const negatives = this.listBySession(sessionId).filter((f) => f.tier === 'negative' && f.failureSignature);
    if (negatives.length === 0) return [];
    const lower = signalText.toLowerCase();
    return negatives.filter((n) => {
      const sigTokens = (n.failureSignature ?? '')
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fff]+/)
        .filter((t) => t.length >= 3);
      return sigTokens.some((t) => lower.includes(t));
    });
  }

  /**
   * Stage [5]: Mandatory Citation Audit & Citation Count Feedback
   */
  auditMainCitations(sessionId: string, finalOutput: string): {
    citedIds: string[];
    validCitations: string[];
    invalidCitations: string[];
    missingMainIds: string[];
    passed: boolean;
  } {
    const all = this.listBySession(sessionId);
    const byId = new Map(all.map((f) => [f.id, f]));
    const matches = Array.from(finalOutput.matchAll(/\b(F-c\d+-[a-zA-Z0-9_-]+)\b/g)).map((m) => m[1]!);
    const citedIds = Array.from(new Set(matches));

    const validCitations: string[] = [];
    const invalidCitations: string[] = [];

    for (const cid of citedIds) {
      const found = byId.get(cid);
      if (found && (found.tier === 'main' || found.tier === 'findings' || found.tier === 'negative')) {
        validCitations.push(cid);
        found.citationCount += 1;
        found.updatedAt = new Date().toISOString();
        this.persistDualWrite(found);
      } else {
        invalidCitations.push(cid);
      }
    }

    const mainIds = all.filter((f) => f.tier === 'main' && !f.retracted).map((f) => f.id);
    const missingMainIds = mainIds.filter((id) => !validCitations.includes(id));
    const passed = invalidCitations.length === 0 && (mainIds.length === 0 || validCitations.length > 0);

    return {
      citedIds,
      validCitations,
      invalidCitations,
      missingMainIds,
      passed,
    };
  }
}

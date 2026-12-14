import type { ContextBudgetSnapshot, LlmWireExchange, TrajectoryStep, UiLanguage } from './types';
import { translateBi, translateFormat } from './i18n';

export interface SafetyJudgeBadge {
  verdict: 'APPROVE' | 'ESCALATE' | 'DENY';
  riskScore: number | null;
  reason: string;
}

export interface MergedToolItem {
  kind: 'tool';
  id: string;
  stepIndex: number;
  toolName: string;
  displayName: string;
  argsText: string;
  resultText: string | null;
  policyNote: string | null;
  safetyJudge: SafetyJudgeBadge | null;
  status: 'running' | 'ok' | 'error' | 'denied';
  latencyMs: number;
}

export interface MergedMetaItem {
  kind: 'meta';
  id: string;
  step: TrajectoryStep;
}

export type MergedTraceItem = MergedToolItem | MergedMetaItem;

export type TimelineBlock =
  | {
      kind: 'trace_wave';
      id: string;
      items: MergedTraceItem[];
      toolCount: number;
      totalLatencyMs: number;
      hasRunningTool: boolean;
      lastStepIndex: number;
    }
  | {
      kind: 'compaction_notice';
      id: string;
      title: string;
      summaryText: string;
      removedChars: number;
      compactedTurns: number;
      stepIndex: number;
    }
  | {
      kind: 'assistant_reply';
      id: string;
      content: string;
      isIntermediate: boolean;
      stepIndex: number;
    };

export interface CompactionSummaryEntry {
  id: string;
  title: string;
  summaryText: string;
  removedChars: number;
  source: 'step' | 'budget' | 'wire';
  createdAt?: string;
}

export interface WireContextSnapshot {
  exchangeId: string;
  turnIndex: number;
  messageCount: number;
  totalChars: number;
  maskedToolCount: number;
  compactedBlockCount: number;
  userPrompts: string[];
  injectedMemories: string[];
  messagesPreview: Array<{
    index: number;
    role: string;
    chars: number;
    masked: boolean;
    compacted: boolean;
    preview: string;
  }>;
}

export interface RunContextDiagnostics {
  compactionEntries: CompactionSummaryEntry[];
  latestWire: WireContextSnapshot | null;
}

const NATIVE_TOOL_PAIRS: Record<string, [string, string]> = {
  shoken__tool_search: ['检索按需工具', 'Search Deferred Tools'],
  shoken__skill_search: ['检索适配技能', 'Search Skills'],
  shoken__load_skill: ['加载技能指令', 'Load Skill'],
  shoken__read_skill_resource: ['读取技能参考资料', 'Read Skill Resource'],
  shoken__upsert_skill: ['创建/更新技能', 'Create / Update Skill'],
  shoken__delete_skill: ['删除技能', 'Delete Skill'],
  shoken__forge_tool: ['锻造/更新工具', 'Forge / Update Tool'],
  shoken__list_custom_tools: ['查看自定义工具', 'List Custom Tools'],
  shoken__delete_custom_tool: ['删除自定义工具', 'Delete Custom Tool'],
  shoken__spawn_subagent: ['启动隔离沙箱任务', 'Spawn Isolated Sandbox'],
  shoken__read_artifact: ['读取归档片段', 'Read Artifact Chunk'],
  shoken__search_artifact: ['检索归档内容', 'Search Artifact'],
  shoken__update_plan: ['更新任务清单', 'Update Task Plan'],
  shoken__ledger_upsert: ['写入进度板', 'Update Progress Board'],
  shoken__ledger_query: ['查询进度板', 'Query Progress Board'],
  shoken__search_findings: ['检索评审成果', 'Search Findings'],
  shoken__read_finding: ['读取成果详情', 'Read Finding'],
  terminal__shell_exec: ['执行终端命令', 'Run Shell Command'],
  terminal__python_exec: ['运行 Python 脚本', 'Run Python Script'],
  terminal__process_status: ['查看后台任务状态', 'Check Job Status'],
  terminal__process_stop: ['终止后台任务', 'Stop Background Job'],
  terminal__env_info: ['探测本地运行环境', 'Inspect Local Environment'],
  // Legacy aliases for historical sessions migrated from Stratum
  stratum__tool_search: ['检索按需工具', 'Search Deferred Tools'],
  stratum__read_artifact: ['读取归档片段', 'Read Artifact Chunk'],
  stratum__search_artifact: ['检索归档内容', 'Search Artifact'],
  stratum__update_plan: ['更新任务清单', 'Update Task Plan'],
  stratum__ledger_upsert: ['写入进度板', 'Update Progress Board'],
  stratum__ledger_query: ['查询进度板', 'Query Progress Board'],
  stratum__search_findings: ['检索评审成果', 'Search Findings'],
  stratum__read_finding: ['读取成果详情', 'Read Finding'],
};

function cleanToolDisplayName(
  toolName: string,
  fallbackTitle: string,
  toolDisplayNames: Record<string, string>,
  lang: UiLanguage
): string {
  if (toolName && NATIVE_TOOL_PAIRS[toolName]) {
    const [zh, en] = NATIVE_TOOL_PAIRS[toolName]!;
    return translateBi(lang, zh, en);
  }
  if (lang === 'zh-CN' && toolName && toolDisplayNames[toolName]) return toolDisplayNames[toolName]!;
  const stripped = fallbackTitle.replace(/^MCP Call:\s*/i, '').trim();
  if (lang === 'zh-CN' && stripped && toolDisplayNames[stripped]) return toolDisplayNames[stripped]!;
  return stripped || toolName || fallbackTitle;
}

/**
 * Extracts intermediate user-facing assistant text from raw wire exchanges when
 * a turn returned BOTH non-empty text AND tool_calls (enables zero-downtime recovery
 * even for runs executed on an earlier backend process).
 */
export function extractIntermediateRepliesFromWire(
  exchanges: LlmWireExchange[]
): Array<{ id: string; content: string; createdAt: string; turnIndex: number }> {
  const out: Array<{ id: string; content: string; createdAt: string; turnIndex: number }> = [];

  for (const ex of exchanges) {
    if (ex.purpose !== 'chat' || ex.responseStatus < 200 || ex.responseStatus >= 300) continue;
    const raw = (ex.responseBody || '').trim();
    if (!raw) continue;

    let content = '';
    let hasToolCalls = false;

    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw) as {
          content?: string | Array<{ type?: string; text?: string }>;
          toolCalls?: unknown[];
          choices?: Array<{ message?: { content?: string | null; tool_calls?: unknown[] } }>;
        };
        if (parsed.choices?.[0]?.message) {
          content = parsed.choices[0].message.content || '';
          hasToolCalls = Boolean(parsed.choices[0].message.tool_calls?.length);
        } else if (Array.isArray(parsed.content)) {
          content = parsed.content
            .filter((b) => b.type === 'text' && b.text)
            .map((b) => b.text)
            .join('');
          hasToolCalls = parsed.content.some((b) => b.type === 'tool_use');
        } else if (typeof parsed.content === 'string') {
          content = parsed.content;
          hasToolCalls = Boolean(parsed.toolCalls?.length);
        }
      } catch {
        // ignore unparseable JSON
      }
    } else if (raw.includes('data:')) {
      for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const ev = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string | null; tool_calls?: unknown[] } }>;
            type?: string;
            content_block?: { type?: string };
            delta?: { type?: string; text?: string };
          };
          const delta = ev.choices?.[0]?.delta;
          if (delta) {
            if (delta.content) content += delta.content;
            if (delta.tool_calls && delta.tool_calls.length > 0) hasToolCalls = true;
          }
          if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
            hasToolCalls = true;
          }
          if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
            content += ev.delta.text;
          }
        } catch {
          // ignore partial frames
        }
      }
    }

    const trimmed = content.trim();
    if (hasToolCalls && trimmed.length > 0) {
      out.push({
        id: `wire_mid_${ex.id}`,
        content: trimmed,
        createdAt: ex.createdAt,
        turnIndex: ex.turnIndex,
      });
    }
  }

  return out;
}

function parseSafetyJudgeStep(step: TrajectoryStep): SafetyJudgeBadge | null {
  const metaJudge = step.metadata?.judge as
    | { verdict?: string; riskScore?: number; reason?: string }
    | undefined;
  if (metaJudge?.verdict) {
    const v = metaJudge.verdict.toUpperCase();
    if (v === 'APPROVE' || v === 'ESCALATE' || v === 'DENY') {
      return {
        verdict: v,
        riskScore: typeof metaJudge.riskScore === 'number' ? metaJudge.riskScore : null,
        reason: metaJudge.reason || step.content || '',
      };
    }
  }
  const m = /AI\s*安全评估\s*\[(APPROVE|ESCALATE|DENY)\][^(]*(?:\(风险\s*(\d+)\/100\))?/i.exec(
    step.title
  );
  if (m) {
    return {
      verdict: m[1]!.toUpperCase() as SafetyJudgeBadge['verdict'],
      riskScore: m[2] ? Number(m[2]) : null,
      reason: step.content || '',
    };
  }
  return null;
}

/**
 * Extracts visible compaction summaries and active wire context diagnostics
 * (works zero-downtime for both new runs and historical runs captured in wire logs).
 */
export function extractRunContextDiagnostics(
  steps: TrajectoryStep[],
  budget?: ContextBudgetSnapshot | null,
  wireExchanges: LlmWireExchange[] = [],
  lang: UiLanguage = 'zh-CN'
): RunContextDiagnostics {
  const compactionEntries: CompactionSummaryEntry[] = [];
  const seenTexts = new Set<string>();

  for (const s of steps) {
    if (s.kind === 'compaction') {
      const text = (s.content || '').trim();
      const key = text.slice(0, 120);
      if (key) seenTexts.add(key);
      compactionEntries.push({
        id: s.id,
        title: s.title,
        summaryText: text,
        removedChars: Number(s.metadata?.removedChars ?? 0) || 0,
        source: 'step',
        createdAt: s.createdAt,
      });
    }
  }

  if (budget?.compactionSummary?.trim()) {
    const text = budget.compactionSummary.trim();
    if (!seenTexts.has(text.slice(0, 120))) {
      seenTexts.add(text.slice(0, 120));
      compactionEntries.push({
        id: 'budget_compaction_summary',
        title: translateFormat(
          lang,
          '上下文压缩摘要（已压缩 {count} 次）',
          'Context Compaction Summary ({count}x)',
          { count: budget.compactedCount }
        ),
        summaryText: text,
        removedChars: 0,
        source: 'budget',
      });
    }
  }

  let latestWire: WireContextSnapshot | null = null;
  const chatExchanges = wireExchanges.filter((x) => x.purpose === 'chat');
  const latestChat = chatExchanges[chatExchanges.length - 1];

  if (latestChat?.requestBody) {
    try {
      const req = JSON.parse(latestChat.requestBody) as {
        messages?: Array<{ role?: string; content?: unknown }>;
        system?: string;
      };
      const rawMsgs: Array<{ role: string; text: string }> = [];
      if (typeof req.system === 'string' && req.system.trim()) {
        rawMsgs.push({ role: 'system', text: req.system });
      }
      for (const m of req.messages ?? []) {
        const txt =
          typeof m.content === 'string'
            ? m.content
            : m.content == null
              ? ''
              : JSON.stringify(m.content);
        rawMsgs.push({ role: m.role || 'unknown', text: txt });
      }

      let totalChars = 0;
      let maskedToolCount = 0;
      let compactedBlockCount = 0;
      const userPrompts: string[] = [];
      const injectedMemories: string[] = [];
      const messagesPreview: WireContextSnapshot['messagesPreview'] = [];

      rawMsgs.forEach((m, index) => {
        totalChars += m.text.length;
        const masked = m.text.startsWith('[OBSERVATION MASKED');
        const compacted = m.text.includes('[COMPACTED WORKING MEMORY');
        if (masked) maskedToolCount += 1;
        if (compacted) {
          compactedBlockCount += 1;
          const trimmed = m.text.trim();
          if (!seenTexts.has(trimmed.slice(0, 120))) {
            seenTexts.add(trimmed.slice(0, 120));
            compactionEntries.push({
              id: `wire_compact_${latestChat.id}_${index}`,
              title: translateBi(
                lang,
                '工作记忆压缩摘要（来自请求上下文）',
                'Compacted Working Memory (from request context)'
              ),
              summaryText: trimmed,
              removedChars: 0,
              source: 'wire',
              createdAt: latestChat.createdAt,
            });
          }
        }
        if (m.role === 'user') {
          const memMatch = /<verified_memory>([\s\S]*?)<\/verified_memory>/i.exec(m.text);
          if (memMatch) {
            for (const line of memMatch[1]!.split(/\r?\n/)) {
              const clean = line.replace(/^\s*-\s*/, '').trim();
              if (clean) injectedMemories.push(clean.slice(0, 140));
            }
          }
          // Strip injected XML anchor blocks to show the clean user prompt text
          const cleanPrompt = m.text
            .replace(/<(?:verified_memory|retrieved_knowledge|research_ledger|execution_plan|proceedings_main_program|negative_findings_warning|composition_rule|available_skills|active_skill|skill_hint)[^>]*>[\s\S]*?<\/(?:verified_memory|retrieved_knowledge|research_ledger|execution_plan|proceedings_main_program|negative_findings_warning|composition_rule|available_skills|active_skill|skill_hint)>/gi, '')
            .trim();
          if (cleanPrompt) {
            userPrompts.push(cleanPrompt.slice(0, 160));
          }
        }

        messagesPreview.push({
          index,
          role: m.role,
          chars: m.text.length,
          masked,
          compacted,
          preview: m.text.replace(/\s+/g, ' ').trim().slice(0, 160),
        });
      });

      latestWire = {
        exchangeId: latestChat.id,
        turnIndex: latestChat.turnIndex,
        messageCount: rawMsgs.length,
        totalChars,
        maskedToolCount,
        compactedBlockCount,
        userPrompts,
        injectedMemories,
        messagesPreview,
      };
    } catch {
      // ignore unparseable wire request
    }
  }

  return { compactionEntries, latestWire };
}

function mergeWaveSteps(
  waveSteps: TrajectoryStep[],
  toolDisplayNames: Record<string, string>,
  lang: UiLanguage
): MergedTraceItem[] {
  const items: MergedTraceItem[] = [];
  let i = 0;

  while (i < waveSteps.length) {
    const step = waveSteps[i]!;
    if (step.kind === 'tool_call') {
      const toolName = String(step.metadata?.toolName || '');
      const merged: MergedToolItem = {
        kind: 'tool',
        id: step.id,
        stepIndex: step.stepIndex,
        toolName,
        displayName: cleanToolDisplayName(toolName, step.title, toolDisplayNames, lang),
        argsText: step.content,
        resultText: null,
        policyNote: null,
        safetyJudge: null,
        status: 'running',
        latencyMs: step.latencyMs || 0,
      };

      let j = i + 1;
      const notes: string[] = [];
      while (j < waveSteps.length) {
        const next = waveSteps[j]!;
        if (next.kind === 'policy_gate') {
          const nextTool = String(next.metadata?.toolName || '');
          const matchesThisTool =
            !nextTool || nextTool === toolName || next.title.includes(toolName);
          if (!matchesThisTool) break;
          const judge = parseSafetyJudgeStep(next);
          if (judge) {
            merged.safetyJudge = judge;
            notes.push(`${next.title}\n${next.content}`);
          } else if (!/^Policy \[ALLOW\]:/i.test(next.title)) {
            notes.push(`${next.title}\n${next.content}`);
          }
          j += 1;
          continue;
        }
        if (next.kind === 'approval') {
          if (next.metadata?.autoSafeApproved && !merged.safetyJudge) {
            merged.safetyJudge = {
              verdict: 'APPROVE',
              riskScore: null,
              reason: next.content || next.title,
            };
          }
          notes.push(`${next.title}${next.content ? `\n${next.content}` : ''}`);
          j += 1;
          continue;
        }
        if (next.kind === 'tool_result') {
          merged.resultText = next.content;
          merged.latencyMs = next.latencyMs || merged.latencyMs;
          merged.stepIndex = next.stepIndex;
          const denied = Boolean(next.metadata?.denied) || Boolean(next.metadata?.rejectedByOperator);
          const isError = Boolean(next.metadata?.isError);
          merged.status = denied ? 'denied' : isError ? 'error' : 'ok';
          j += 1;
          break;
        }
        break;
      }

      if (notes.length > 0) {
        merged.policyNote = notes.join('\n\n');
      }
      items.push(merged);
      i = j;
      continue;
    }

    // Drop orphan routine ALLOW policy gates if any
    if (step.kind === 'policy_gate' && /^Policy \[ALLOW\]:/i.test(step.title)) {
      i += 1;
      continue;
    }

    items.push({ kind: 'meta', id: step.id, step });
    i += 1;
  }

  return items;
}

export function buildRunTimeline(options: {
  runId: string;
  steps: TrajectoryStep[];
  finalOutput: string | null;
  wireExchanges?: LlmWireExchange[];
  ephemeralReplies?: Array<{ id: string; content: string; beforeStepIndex: number }>;
  toolDisplayNames?: Record<string, string>;
  lang?: UiLanguage;
}): TimelineBlock[] {
  const {
    runId,
    steps,
    finalOutput,
    wireExchanges = [],
    ephemeralReplies = [],
    toolDisplayNames = {},
    lang = 'zh-CN',
  } = options;

  const hasNativeIntermediate = steps.some((s) => s.kind === 'answer' && Boolean(s.metadata?.intermediate));
  const syntheticSteps: TrajectoryStep[] = [];

  if (!hasNativeIntermediate && wireExchanges.length > 0) {
    const recovered = extractIntermediateRepliesFromWire(wireExchanges);
    for (const rec of recovered) {
      syntheticSteps.push({
        id: rec.id,
        runId,
        stepIndex: -1,
        kind: 'answer',
        title: translateFormat(lang, '阶段进度汇报 #{turn}', 'Progress Update #{turn}', {
          turn: rec.turnIndex + 1,
        }),
        content: rec.content,
        metadata: { intermediate: true, recoveredFromWire: true, turn: rec.turnIndex },
        tokenDelta: 0,
        latencyMs: 0,
        createdAt: rec.createdAt,
      });
    }
  }

  // Merge native steps + wire-recovered intermediate steps in exact chronological order
  type TaggedStep = { step: TrajectoryStep; order: number; synthetic: boolean };
  const combined: TaggedStep[] = steps.map((step, idx) => ({ step, order: idx, synthetic: false }));

  for (const syn of syntheticSteps) {
    // Avoid duplicating content that already appears as an answer step
    const dup = combined.some(
      (c) => c.step.kind === 'answer' && c.step.content.trim() === syn.content.trim()
    );
    if (dup) continue;
    // Insert right before the first step whose createdAt >= syn.createdAt (typically the turn's thought or tool_call)
    let insertAt = combined.findIndex((c) => c.step.createdAt >= syn.createdAt && c.step.kind !== 'rag_retrieval' && c.step.kind !== 'memory_gate' && c.step.kind !== 'plan');
    if (insertAt === -1) insertAt = combined.length;
    // If right before a 'thought' of the same turn, place AFTER that thought so thought stays inside trace and reply appears cleanly before tool_call
    if (insertAt < combined.length && combined[insertAt]!.step.kind === 'thought') {
      insertAt += 1;
    }
    combined.splice(insertAt, 0, { step: syn, order: insertAt - 0.5, synthetic: true });
  }

  // Also splice any live ephemeral mid-run replies captured before the run's wire/step settled
  for (const eph of ephemeralReplies) {
    const dup = combined.some(
      (c) => c.step.kind === 'answer' && c.step.content.trim() === eph.content.trim()
    );
    if (dup) continue;
    let insertAt = combined.findIndex((c) => !c.synthetic && c.step.stepIndex >= eph.beforeStepIndex);
    if (insertAt === -1) insertAt = combined.length;
    combined.splice(insertAt, 0, {
      step: {
        id: eph.id,
        runId,
        stepIndex: eph.beforeStepIndex,
        kind: 'answer',
        title: translateBi(lang, '阶段进度汇报', 'Progress Update'),
        content: eph.content,
        metadata: { intermediate: true, ephemeral: true },
        tokenDelta: 0,
        latencyMs: 0,
        createdAt: new Date().toISOString(),
      },
      order: insertAt - 0.25,
      synthetic: true,
    });
  }

  // Partition into alternating trace_wave and assistant_reply blocks
  const blocks: TimelineBlock[] = [];
  let waveBuffer: TrajectoryStep[] = [];
  let waveSeq = 0;

  const flushWave = () => {
    if (waveBuffer.length === 0) return;
    const mergedItems = mergeWaveSteps(waveBuffer, toolDisplayNames, lang);
    if (mergedItems.length > 0) {
      const toolCount = mergedItems.filter((it) => it.kind === 'tool').length;
      const totalLatencyMs = mergedItems.reduce(
        (acc, it) => acc + (it.kind === 'tool' ? it.latencyMs : it.step.latencyMs || 0),
        0
      );
      const hasRunningTool = mergedItems.some((it) => it.kind === 'tool' && it.status === 'running');
      const lastStepIndex = waveBuffer[waveBuffer.length - 1]!.stepIndex;
      blocks.push({
        kind: 'trace_wave',
        id: `${runId}_wave_${waveSeq++}`,
        items: mergedItems,
        toolCount,
        totalLatencyMs,
        hasRunningTool,
        lastStepIndex,
      });
    }
    waveBuffer = [];
  };

  for (const entry of combined) {
    const s = entry.step;
    if (s.kind === 'answer') {
      flushWave();
      const isIntermediate = Boolean(s.metadata?.intermediate);
      if (s.content.trim()) {
        blocks.push({
          kind: 'assistant_reply',
          id: s.id,
          content: s.content,
          isIntermediate,
          stepIndex: s.stepIndex,
        });
      }
    } else if (s.kind === 'compaction') {
      flushWave();
      blocks.push({
        kind: 'compaction_notice',
        id: s.id,
        title: s.title,
        summaryText: s.content,
        removedChars: Number(s.metadata?.removedChars ?? 0) || 0,
        compactedTurns: Number(s.metadata?.compactedTurns ?? 0) || 0,
        stepIndex: s.stepIndex,
      });
    } else {
      waveBuffer.push(s);
    }
  }
  flushWave();

  // Ensure finalOutput is shown if no non-intermediate answer block exists yet
  const hasFinalAnswerBlock = blocks.some((b) => b.kind === 'assistant_reply' && !b.isIntermediate);
  if (!hasFinalAnswerBlock && finalOutput && finalOutput.trim()) {
    blocks.push({
      kind: 'assistant_reply',
      id: `${runId}_final`,
      content: finalOutput,
      isIntermediate: false,
      stepIndex: Math.max(0, steps.length - 1),
    });
  }

  return blocks;
}

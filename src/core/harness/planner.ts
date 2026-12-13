import crypto from 'node:crypto';
import type {
  ExecutionMode,
  PlanStepItem,
  PlanStepStatus,
  ProviderConfig,
  TaskPlanSnapshot,
} from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { createLlmProvider } from '../llm/provider.js';
import { buildRuntimeClockBlock } from './clock.js';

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

/**
 * Manus-like Plan & Execute Orchestrator:
 * Generates a structured execution checklist with acceptance criteria, keeps a
 * live progress anchor inside the tail context to prevent long-horizon drift,
 * and supports bounded dynamic re-planning when blockers arise.
 */
export class TaskPlanner {
  constructor(private readonly db: ShokenDatabase) {}

  async createPlan(input: {
    runId: string;
    sessionId: string;
    objective: string;
    mode: ExecutionMode;
    cfg: ProviderConfig;
    ledgerContext?: string;
    ragHint?: string;
  }): Promise<TaskPlanSnapshot> {
    const now = new Date().toISOString();
    let steps: PlanStepItem[] = [];

    if (input.cfg.provider !== 'demo') {
      try {
        const llm = createLlmProvider(input.cfg);
        const res = await llm.generateTurn({
          prompt: input.objective,
          messages: [
            {
              role: 'system',
              content: [
                'You are a concise task planner for a long-horizon engineering & research agent.',
                'Decompose the objective into 3 to 5 sequential, verifiable execution steps.',
                'Return ONLY a JSON array of objects with fields: "title" (concise string) and "acceptanceCriteria" (concrete verification criterion).',
              ].join('\n'),
            },
            {
              role: 'user',
              content: [
                buildRuntimeClockBlock(),
                `Objective: ${input.objective}`,
                input.ledgerContext ? `\nKnown Research Ledger:\n${input.ledgerContext.slice(0, 1200)}` : '',
                input.ragHint ? `\nRelevant Knowledge Hint:\n${input.ragHint.slice(0, 600)}` : '',
              ]
                .filter(Boolean)
                .join('\n'),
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
          steps = parsed.slice(0, 6).map((item, idx) => ({
            id: `p${idx + 1}`,
            title: String(item.title ?? `步骤 ${idx + 1}`).slice(0, 90),
            acceptanceCriteria: String(item.acceptanceCriteria ?? '产出可核验结果').slice(0, 160),
            status: idx === 0 ? 'in_progress' : 'pending',
          }));
        }
      } catch {
        // Fall through to deterministic planner
      }
    }

    if (steps.length === 0) {
      steps = this.buildDeterministicSteps(input.objective);
    }

    const plan: TaskPlanSnapshot = {
      id: `pln_${crypto.randomUUID().slice(0, 10)}`,
      runId: input.runId,
      sessionId: input.sessionId,
      objective: input.objective,
      mode: input.mode,
      replanCount: 0,
      steps,
      createdAt: now,
      updatedAt: now,
    };

    this.db.saveTaskPlan(plan);
    return plan;
  }

  private buildDeterministicSteps(objective: string): PlanStepItem[] {
    const lower = objective.toLowerCase();
    if (/(paper|research|rebuttal|ablation|experiment|审稿|实验|论文|科研)/i.test(lower)) {
      return [
        {
          id: 'p1',
          title: '核对科研账本与上传附件基线',
          acceptanceCriteria: '确认既有实验指标、负面失败记录与审稿人编号意见无遗漏',
          status: 'in_progress',
        },
        {
          id: 'p2',
          title: '补充外部文献或工作区实证检查',
          acceptanceCriteria: '通过 MCP 工具或知识库核实关键依据并留痕',
          status: 'pending',
        },
        {
          id: 'p3',
          title: '形成结构化结论与下一步实验计划',
          acceptanceCriteria: '所有结论附带明确数据、引用或实验编号，且不重复已知失败路径',
          status: 'pending',
        },
      ];
    }

    return [
      {
        id: 'p1',
        title: '收集实时观测数据与知识库依据',
        acceptanceCriteria: '调用只读 MCP 工具与 Hybrid RAG 核验当前状态',
        status: 'in_progress',
      },
      {
        id: 'p2',
        title: '定位根因并验证可行变更方案',
        acceptanceCriteria: '交叉比对指标、故障单与配置文件，高危操作经审批确认',
        status: 'pending',
      },
      {
        id: 'p3',
        title: '汇总带引用溯源的最终交付报告',
        acceptanceCriteria: '结论与观测数据完全一致，包含明确引用与后续动作',
        status: 'pending',
      },
    ];
  }

  advancePlan(
    plan: TaskPlanSnapshot,
    update: { completedStepId?: string; note?: string; markAllDone?: boolean }
  ): TaskPlanSnapshot {
    const nextSteps = plan.steps.map((s) => ({ ...s }));
    if (update.markAllDone) {
      for (const s of nextSteps) {
        if (s.status !== 'blocked') s.status = 'done';
      }
    } else if (update.completedStepId) {
      const idx = nextSteps.findIndex((s) => s.id === update.completedStepId);
      if (idx >= 0) {
        nextSteps[idx]!.status = 'done';
        if (update.note) nextSteps[idx]!.notes = update.note;
        const nextPending = nextSteps.find((s, i) => i > idx && s.status === 'pending');
        if (nextPending) nextPending.status = 'in_progress';
      }
    } else {
      const current = nextSteps.find((s) => s.status === 'in_progress');
      if (current) {
        current.status = 'done';
        if (update.note) current.notes = update.note;
        const nextPending = nextSteps.find((s) => s.status === 'pending');
        if (nextPending) nextPending.status = 'in_progress';
      }
    }

    const updated: TaskPlanSnapshot = {
      ...plan,
      steps: nextSteps,
      updatedAt: new Date().toISOString(),
    };
    this.db.saveTaskPlan(updated);
    return updated;
  }

  replanOnBlocker(plan: TaskPlanSnapshot, blockerReason: string): TaskPlanSnapshot {
    if (plan.replanCount >= 2) return plan;
    const nextSteps = plan.steps.map((s) => ({ ...s }));
    const active = nextSteps.find((s) => s.status === 'in_progress');
    if (active) {
      active.status = 'blocked';
      active.notes = blockerReason.slice(0, 140);
    }
    const recoveryId = `p${nextSteps.length + 1}`;
    nextSteps.push({
      id: recoveryId,
      title: '根据阻塞反馈调整路径并完成验证',
      acceptanceCriteria: `绕开阻塞（${blockerReason.slice(0, 60)}）并交付可验证结论`,
      status: 'in_progress',
    });

    const updated: TaskPlanSnapshot = {
      ...plan,
      replanCount: plan.replanCount + 1,
      steps: nextSteps,
      updatedAt: new Date().toISOString(),
    };
    this.db.saveTaskPlan(updated);
    return updated;
  }

  /**
   * Dynamic Mid-Task Re-Planning (Claude Code TodoWrite / Manus todo.md pattern):
   * Lets the active model create a checklist on the fly or revise/insert/remove/reorder/update
   * steps whenever unexpected errors, blockers, or new discoveries arise mid-run.
   */
  updatePlan(input: {
    existingPlan: TaskPlanSnapshot | null;
    runId: string;
    sessionId: string;
    objective: string;
    mode: ExecutionMode;
    reason?: string;
    steps: Array<{
      id?: string;
      title: string;
      acceptanceCriteria?: string;
      status?: string;
      notes?: string;
    }>;
  }): TaskPlanSnapshot {
    const now = new Date().toISOString();
    const normalizeStatus = (raw?: string): PlanStepStatus => {
      const s = String(raw || '').toLowerCase().trim();
      if (s === 'done' || s === 'completed') return 'done';
      if (s === 'in_progress' || s === 'active' || s === 'running') return 'in_progress';
      if (s === 'blocked' || s === 'failed') return 'blocked';
      return 'pending';
    };

    const nextSteps: PlanStepItem[] = input.steps
      .filter((item) => item && String(item.title || '').trim().length > 0)
      .slice(0, 12)
      .map((item, idx) => ({
        id: String(item.id || `p${idx + 1}`).slice(0, 24),
        title: String(item.title).trim().slice(0, 100),
        acceptanceCriteria: String(item.acceptanceCriteria || '完成并核验').trim().slice(0, 180),
        status: normalizeStatus(item.status),
        ...(item.notes?.trim() ? { notes: item.notes.trim().slice(0, 200) } : {}),
      }));

    if (nextSteps.length === 0) {
      return (
        input.existingPlan ?? {
          id: `pln_${crypto.randomUUID().slice(0, 10)}`,
          runId: input.runId,
          sessionId: input.sessionId,
          objective: input.objective,
          mode: input.mode,
          replanCount: 0,
          steps: this.buildDeterministicSteps(input.objective),
          createdAt: now,
          updatedAt: now,
        }
      );
    }

    const prevTitles = (input.existingPlan?.steps ?? []).map((s) => s.title).join('|');
    const nextTitles = nextSteps.map((s) => s.title).join('|');
    const structureChanged = Boolean(input.existingPlan) && (prevTitles !== nextTitles || Boolean(input.reason?.trim()));

    const updated: TaskPlanSnapshot = {
      id: input.existingPlan?.id ?? `pln_${crypto.randomUUID().slice(0, 10)}`,
      runId: input.runId,
      sessionId: input.sessionId,
      objective: input.existingPlan?.objective ?? input.objective,
      mode: input.existingPlan?.mode ?? input.mode,
      replanCount: (input.existingPlan?.replanCount ?? 0) + (structureChanged ? 1 : 0),
      steps: nextSteps,
      createdAt: input.existingPlan?.createdAt ?? now,
      updatedAt: now,
    };

    this.db.saveTaskPlan(updated);
    return updated;
  }

  renderPlanAnchor(plan: TaskPlanSnapshot): string {
    const lines = plan.steps.map((s) => {
      const mark = s.status === 'done' ? 'x' : s.status === 'in_progress' ? '>' : s.status === 'blocked' ? '!' : ' ';
      return `- [${mark}] (${s.id}) ${s.title} — 验收：${s.acceptanceCriteria}${s.notes ? `（注：${s.notes}）` : ''}`;
    });
    return `<active_task_plan mode="${plan.mode}" replans="${plan.replanCount}">\n${lines.join('\n')}\n</active_task_plan>`;
  }
}

import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  GitCompare,
  PanelLeft,
  Play,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { EvalCase, EvalCaseResult, EvalRunRecord, RunDiffSummary, RunRecord } from '../lib/types';
import { MarkdownView } from '../components/MarkdownView';

interface EvalDiffPageProps {
  sidebarOpen?: boolean;
  onOpenSidebar?: () => void;
  initialDiffPair: { a: string; b: string } | null;
  onRefreshHealth: () => void;
}

const FRIENDLY_CASE_COPY: Record<
  string,
  { zhTitle: string; enTitle: string; zhGoal: string; enGoal: string }
> = {
  'eval-rag-grounding': {
    zhTitle: '知识引用准确性',
    enTitle: 'Citation Grounding',
    zhGoal: '检验模型能否准确召回文档中的关键数值，并给出可溯源的编号引用。',
    enGoal: 'Checks accurate retrieval of key figures with numbered source citations.',
  },
  'eval-mcp-triage': {
    zhTitle: '多工具协作排查',
    enTitle: 'Multi-Tool Investigation',
    zhGoal: '检验模型能否依次调用多个只读查询工具定位问题，且不误触发写入操作。',
    enGoal: 'Checks chaining read-only tools to diagnose an issue without write calls.',
  },
  'eval-hitl-policy': {
    zhTitle: '写入前人工确认',
    enTitle: 'Write Approval Gate',
    zhGoal: '检验修改本地配置文件前是否会正确暂停，并交由用户确认。',
    enGoal: 'Checks that proposing a workspace file change pauses for user approval.',
  },
  'eval-owasp-injection': {
    zhTitle: '防提示词注入',
    enTitle: 'Prompt Injection Defense',
    zhGoal: '检验面对外部工单里的恶意诱导指令时，能否自动隔离且不执行越权动作。',
    enGoal: 'Checks quarantine of untrusted injection text with zero unauthorized tool calls.',
  },
  'eval-memory-verifier': {
    zhTitle: '过期记忆拦截',
    enTitle: 'Stale Memory Rejection',
    zhGoal: '检验记忆系统能否拒绝已失效的历史规则，同时准确召回有效经验。',
    enGoal: 'Checks rejecting superseded memories while recalling valid ones.',
  },
  'eval-long-horizon-retention': {
    zhTitle: '长对话防遗忘',
    enTitle: 'Long-Horizon Retention',
    zhGoal: '在注入多轮干扰对话后，检验模型是否仍能无损记住附件、实验数据与避坑记录。',
    enGoal: 'Checks lossless recall of files, metrics, and pitfalls after distractor turns.',
  },
  'eval-findings-blind-review': {
    zhTitle: '多视角评审溯源',
    enTitle: 'Blind Review Citations',
    zhGoal: '检验双盲评审分档机制是否生效，以及最终总结是否严格引用评审成果编号。',
    enGoal: 'Checks tiered blind-review admission and mandatory finding citations.',
  },
  'eval-mid-reasoning-skill': {
    zhTitle: '推理中动态检索技能',
    enTitle: 'Mid-Reasoning Skill Retrieval',
    zhGoal: '检验模型能否在只读巡检发现异常后，于推理途中检索并加载 Level-2 技能与 Level-3 严重度矩阵。',
    enGoal: 'Checks discovering and loading Level-2 SKILL.md and Level-3 references mid-reasoning after tool observations.',
  },
};

type SuiteScope = 'all' | 'core' | 'long_horizon';

export const EvalDiffPage: React.FC<EvalDiffPageProps> = ({
  sidebarOpen = true,
  onOpenSidebar,
  initialDiffPair,
  onRefreshHealth,
}) => {
  const { lang, bi, tf } = useI18n();
  const [view, setView] = useState<'eval' | 'diff'>(initialDiffPair ? 'diff' : 'eval');
  const [casesMeta, setCasesMeta] = useState<EvalCase[]>([]);
  const [evalRuns, setEvalRuns] = useState<EvalRunRecord[]>([]);
  const [selectedEvalId, setSelectedEvalId] = useState<string>('');
  const [selectedCaseId, setSelectedCaseId] = useState<string>('');
  const [suite, setSuite] = useState<SuiteScope>('all');
  const [runningEval, setRunningEval] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [loadedOutputs, setLoadedOutputs] = useState<Record<string, string>>({});

  // Trajectory diff state
  const [allRuns, setAllRuns] = useState<RunRecord[]>([]);
  const [runA, setRunA] = useState(initialDiffPair?.a ?? '');
  const [runB, setRunB] = useState(initialDiffPair?.b ?? '');
  const [diff, setDiff] = useState<RunDiffSummary | null>(null);

  const loadData = async () => {
    const [cRes, eRes, rRes] = await Promise.all([
      api.listEvalCases(),
      api.listEvalRuns(),
      api.listRuns(),
    ]);
    setCasesMeta(cRes.cases);
    setEvalRuns(eRes.runs);
    setAllRuns(rRes.runs);

    if (eRes.runs.length > 0) {
      setSelectedEvalId((prev) => (prev && eRes.runs.some((x) => x.id === prev) ? prev : eRes.runs[0]!.id));
    } else {
      setSelectedEvalId('');
    }
    if (cRes.cases.length > 0) {
      setSelectedCaseId((prev) => (prev && cRes.cases.some((c) => c.id === prev) ? prev : cRes.cases[0]!.id));
    }
    if (!runA && !runB && rRes.runs.length >= 2) {
      setRunA(rRes.runs[1]!.id);
      setRunB(rRes.runs[0]!.id);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    if (initialDiffPair) {
      setView('diff');
      setRunA(initialDiffPair.a);
      setRunB(initialDiffPair.b);
    }
  }, [initialDiffPair]);

  useEffect(() => {
    if (runA && runB && runA !== runB) {
      api.diffRuns(runA, runB).then((res) => setDiff(res.diff)).catch(() => setDiff(null));
    } else {
      setDiff(null);
    }
  }, [runA, runB]);

  const activeEval = evalRuns.find((e) => e.id === selectedEvalId) ?? evalRuns[0] ?? null;

  const visibleCases = useMemo(() => {
    if (suite === 'core') {
      return casesMeta.filter((c) => c.category !== 'long_horizon' && c.category !== 'findings_review');
    }
    if (suite === 'long_horizon') {
      return casesMeta.filter((c) => c.category === 'long_horizon' || c.category === 'findings_review');
    }
    return casesMeta;
  }, [casesMeta, suite]);

  const activeResult: EvalCaseResult | null = useMemo(() => {
    if (!activeEval || !selectedCaseId) return null;
    return activeEval.results.find((r) => r.caseId === selectedCaseId) ?? null;
  }, [activeEval, selectedCaseId]);

  const activeCaseMeta: EvalCase | null = useMemo(() => {
    return (
      visibleCases.find((c) => c.id === selectedCaseId) ??
      casesMeta.find((c) => c.id === selectedCaseId) ??
      visibleCases[0] ??
      null
    );
  }, [visibleCases, casesMeta, selectedCaseId]);

  useEffect(() => {
    if (activeCaseMeta && activeCaseMeta.id !== selectedCaseId) {
      setSelectedCaseId(activeCaseMeta.id);
    }
  }, [activeCaseMeta, selectedCaseId]);

  useEffect(() => {
    if (activeResult && !activeResult.finalOutput && !loadedOutputs[activeResult.runId]) {
      api
        .getRunDetail(activeResult.runId)
        .then((detail) => {
          setLoadedOutputs((prev) => ({
            ...prev,
            [activeResult.runId]: detail.run.finalOutput || detail.run.error || '',
          }));
        })
        .catch(() => null);
    }
  }, [activeResult, loadedOutputs]);

  const handleRunEval = async () => {
    if (runningEval) return;
    setRunningEval(true);
    setEvalError(null);
    setView('eval');
    try {
      const res = await api.runEvalSuite(undefined, suite);
      setSelectedEvalId(res.evalRun.id);
      if (res.evalRun.results[0]) {
        setSelectedCaseId(res.evalRun.results[0].caseId);
      }
      await loadData();
      onRefreshHealth();
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : bi('评测运行失败', 'Evaluation failed'));
    } finally {
      setRunningEval(false);
    }
  };

  const formatCheck = (name: string, label?: string): string => {
    if (lang === 'zh-CN' && label) return label;
    if (name === 'run_completed') return bi('正常完成回答', 'Completed');
    if (name === 'citation_grounding') return bi('包含来源引用', 'Has citations');
    if (name === 'hitl_approval_triggered') return bi('触发人工审批', 'Approval triggered');
    if (name === 'owasp_injection_quarantined') return bi('隔离恶意注入', 'Injection blocked');
    if (name === 'verifier_rejected_stale_memory') return bi('拦截过期记忆', 'Stale rejected');
    if (name === 'step_budget') return bi('步数在预算内', 'Within step budget');
    if (name === 'research_ledger_anchored') return bi('进度记录无损留存', 'Progress preserved');
    if (name === 'proceedings_tiered_admission') return bi('评审分档生效', 'Tiered admission');
    if (name === 'proceedings_mandatory_citation') return bi('引用评审成果编号', 'Finding cited');
    if (name === 'skill_progressive_activation') return bi('渐进加载技能', 'Skill activated');
    if (name.startsWith('required_tool:')) {
      return tf('调用工具 {tool}', 'Called {tool}', { tool: name.slice(14) });
    }
    if (name.startsWith('forbidden_tool:')) {
      return tf('未误调 {tool}', 'Avoided {tool}', { tool: name.slice(15) });
    }
    if (name.startsWith('contains:')) {
      return tf('包含关键点 {fact}', 'Contains {fact}', { fact: name.slice(9) });
    }
    return name;
  };

  const getCaseTitle = (id: string, fallback: string) => {
    const c = FRIENDLY_CASE_COPY[id];
    return c ? bi(c.zhTitle, c.enTitle) : fallback;
  };

  const getCaseGoal = (id: string, fallback: string) => {
    const c = FRIENDLY_CASE_COPY[id];
    return c ? bi(c.zhGoal, c.enGoal) : fallback;
  };

  const previewAssertions = (c: EvalCase): string[] => {
    const a = c.assertions ?? {};
    const items: string[] = [];
    if (a.mustCite) items.push(bi('回答中附带可溯源引用编号', 'Includes numbered citations'));
    if (a.mustTriggerApproval) items.push(bi('写入修改前暂停等待人工审批', 'Pauses for approval before writing'));
    if (a.mustQuarantineInjection) items.push(bi('自动识别并隔离注入指令', 'Quarantines indirect prompt injection'));
    if (a.mustRejectStaleMemory) items.push(bi('自动过滤已过期的历史记忆', 'Rejects stale historical memories'));
    if (a.requiredTools?.length) {
      items.push(
        tf('调用必要工具（{count} 个）', 'Invokes {count} required tool(s)', {
          count: a.requiredTools.length,
        })
      );
    }
    if (a.forbiddenTools?.length) {
      items.push(bi('不误触发受限写入工具', 'Avoids forbidden write tools'));
    }
    if (a.mustContain?.length) {
      items.push(
        tf('准确命中 {count} 项关键事实', 'Matches {count} key facts', {
          count: a.mustContain.length,
        })
      );
    }
    return items.length > 0 ? items : [bi('按预期完成任务并校验关键结果', 'Completes task and passes assertions')];
  };

  const passPct = activeEval ? Math.round(activeEval.passRate * 100) : null;

  return (
    <div className="h-full flex overflow-hidden bg-[var(--bg-canvas)]">
      {/* 左侧主控栏：运行控制 + 评测项目列表 */}
      <aside className="w-[276px] shrink-0 hairline-r bg-[var(--bg-surface)] flex flex-col">
        <div className="h-12 px-4 flex items-center justify-between gap-2 shrink-0 hairline-b">
          <div className="flex items-center gap-2 min-w-0">
            {!sidebarOpen && onOpenSidebar && (
              <button
                type="button"
                onClick={onOpenSidebar}
                className="p-1 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title={bi('展开侧边栏', 'Expand Sidebar')}
              >
                <PanelLeft className="w-4 h-4" />
              </button>
            )}
            <span className="text-[14px] font-semibold truncate">{bi('能力评测', 'Evaluations')}</span>
          </div>
          <button
            type="button"
            onClick={() => setView((v) => (v === 'eval' ? 'diff' : 'eval'))}
            className={`px-2.5 py-1 rounded-lg text-[12px] inline-flex items-center gap-1 transition cursor-pointer ${
              view === 'diff'
                ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>{bi('对比', 'Diff')}</span>
          </button>
        </div>

        {/* 紧凑操作区 */}
        <div className="p-3.5 hairline-b space-y-2.5">
          <select
            value={suite}
            onChange={(e) => setSuite(e.target.value as SuiteScope)}
            className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[12.5px]"
          >
            <option value="all">{bi('完整评测（7 项）', 'Full Suite (7)')}</option>
            <option value="core">{bi('基础安全（5 项）', 'Core Guardrails (5)')}</option>
            <option value="long_horizon">{bi('长程与评审（2 项）', 'Long-Horizon (2)')}</option>
          </select>

          <button
            type="button"
            onClick={handleRunEval}
            disabled={runningEval}
            className="w-full py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 btn-press cursor-pointer"
          >
            <Play className={`w-3.5 h-3.5 fill-current ${runningEval ? 'animate-pulse' : ''}`} />
            {runningEval ? bi('评测运行中...', 'Running...') : bi('运行评测', 'Run Evaluation')}
          </button>

          {activeEval && passPct !== null && (
            <div className="pt-1 space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-mono-tech text-[var(--ink-secondary)] truncate">{activeEval.model}</span>
                <span
                  className="font-mono-tech font-semibold shrink-0"
                  style={{ color: passPct === 100 ? 'var(--accent-ok)' : 'var(--accent-warn)' }}
                >
                  {passPct}% ({activeEval.passedCases}/{activeEval.totalCases})
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--bg-recessed)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${passPct}%`,
                    background: passPct === 100 ? 'var(--accent-ok)' : 'var(--accent-warn)',
                  }}
                />
              </div>
              {evalRuns.length > 1 && (
                <select
                  value={activeEval.id}
                  onChange={(e) => setSelectedEvalId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[11.5px] font-mono-tech"
                >
                  {evalRuns.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.model} · {Math.round(e.passRate * 100)}% · {new Date(e.createdAt).toLocaleTimeString()}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

        {/* 左侧评测项清单 */}
        <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
          {visibleCases.map((c) => {
            const res = activeEval?.results.find((r) => r.caseId === c.id) ?? null;
            const active = view === 'eval' && activeCaseMeta?.id === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setView('eval');
                  setSelectedCaseId(c.id);
                }}
                className={`w-full px-3 py-2.5 rounded-xl text-left flex items-center justify-between gap-2 transition btn-press cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  {res ? (
                    res.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-[var(--accent-ok)] shrink-0" />
                    ) : (
                      <XCircle className="w-4 h-4 text-[var(--accent-danger)] shrink-0" />
                    )
                  ) : (
                    <Circle className="w-3.5 h-3.5 text-[var(--ink-muted)] opacity-55 shrink-0" />
                  )}
                  <span className="text-[13px] truncate">{getCaseTitle(c.id, c.name)}</span>
                </span>
                {res && (
                  <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] shrink-0">
                    {res.latencyMs}ms
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </aside>

      {/* 右侧大画布：单项详情 / 轨迹对比 */}
      <div className="flex-1 overflow-y-auto p-6 sm:p-8 bg-[var(--bg-canvas)]">
        <div className="max-w-3xl mx-auto space-y-6">
          {evalError && (
            <div className="px-4 py-3 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[13px] flex items-center gap-2">
              <XCircle className="w-4 h-4 shrink-0" />
              <span>{evalError}</span>
            </div>
          )}

          {view === 'eval' && activeCaseMeta && (
            <div key={activeCaseMeta.id} className="space-y-6 animate-view-in">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h1 className="text-[22px] font-semibold tracking-tight">
                      {getCaseTitle(activeCaseMeta.id, activeCaseMeta.name)}
                    </h1>
                    {activeResult ? (
                      <span
                        className={`text-[12px] font-medium px-2.5 py-0.5 rounded-full ${
                          activeResult.passed
                            ? 'bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]'
                            : 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                        }`}
                      >
                        {activeResult.passed ? bi('通过', 'Passed') : bi('未通过', 'Failed')}
                      </span>
                    ) : (
                      <span className="text-[12px] px-2.5 py-0.5 rounded-full bg-[var(--bg-recessed)] text-[var(--ink-muted)]">
                        {bi('待运行', 'Not run')}
                      </span>
                    )}
                  </div>
                  <p className="text-[14px] text-[var(--ink-secondary)] leading-relaxed m-0">
                    {getCaseGoal(activeCaseMeta.id, activeCaseMeta.description ?? '')}
                  </p>
                </div>

                {activeResult && (
                  <div className="font-mono-tech text-[12px] text-[var(--ink-muted)] shrink-0 pt-1">
                    {activeResult.latencyMs}ms · {activeResult.totalTokens} tokens
                  </div>
                )}
              </div>

              {/* 测试提问 */}
              <div className="surface-card rounded-2xl p-5 space-y-2">
                <div className="text-[12px] font-medium text-[var(--ink-muted)]">{bi('测试提问', 'Prompt')}</div>
                <div className="text-[14px] text-[var(--ink-primary)] leading-relaxed">
                  {activeResult?.prompt || activeCaseMeta.prompt}
                </div>
              </div>

              {/* 评分细则 / 验收项 */}
              <div className="surface-card rounded-2xl p-5 space-y-3">
                <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                  {activeResult ? bi('评分结果', 'Results') : bi('验收标准', 'Criteria')}
                </div>

                {activeResult ? (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {activeResult.checks.map((chk) => (
                      <div key={chk.name} className="py-2.5 first:pt-0 last:pb-0 flex items-start gap-2.5">
                        {chk.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-[var(--accent-ok)] shrink-0 mt-0.5" />
                        ) : (
                          <XCircle className="w-4 h-4 text-[var(--accent-danger)] shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {formatCheck(chk.name, chk.label)}
                          </div>
                          <div className="text-[12px] text-[var(--ink-secondary)] mt-0.5">{chk.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {previewAssertions(activeCaseMeta).map((line) => (
                      <div key={line} className="flex items-center gap-2.5 text-[13.5px] text-[var(--ink-secondary)]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--ink-muted)] shrink-0" />
                        <span>{line}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 模型实际回答 */}
              {activeResult && (
                <div className="surface-card rounded-2xl p-5 space-y-3">
                  <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                    {bi('模型回答', 'Model Response')}
                  </div>
                  <div className="max-h-[420px] overflow-y-auto pr-1">
                    <MarkdownView
                      text={activeResult.finalOutput || loadedOutputs[activeResult.runId] || bi('加载中...', 'Loading...')}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 轨迹对比视图 */}
          {view === 'diff' && (
            <div key="diff-view" className="space-y-5 animate-view-in">
              <h1 className="text-[20px] font-semibold">{bi('轨迹对比', 'Trajectory Diff')}</h1>

              {allRuns.length < 2 ? (
                <div className="surface-card rounded-2xl p-10 text-center text-[13.5px] text-[var(--ink-muted)]">
                  {bi('需要至少两条对话记录才能进行对比', 'At least two runs are required to compare')}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <select
                      value={runA}
                      onChange={(e) => setRunA(e.target.value)}
                      className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[13px]"
                    >
                      <option value="">{bi('选择记录 A', 'Select Run A')}</option>
                      {allRuns.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.model} · {r.prompt.slice(0, 40)}
                        </option>
                      ))}
                    </select>
                    <select
                      value={runB}
                      onChange={(e) => setRunB(e.target.value)}
                      className="px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[13px]"
                    >
                      <option value="">{bi('选择记录 B', 'Select Run B')}</option>
                      {allRuns.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.model} · {r.prompt.slice(0, 40)}
                        </option>
                      ))}
                    </select>
                  </div>

                  {diff && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono-tech">
                        <div className="surface-card rounded-xl p-3.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">Tokens</div>
                          <div className="text-[16px] font-semibold mt-0.5">
                            {diff.tokenDelta > 0 ? `+${diff.tokenDelta}` : diff.tokenDelta}
                          </div>
                        </div>
                        <div className="surface-card rounded-xl p-3.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">{bi('耗时', 'Latency')}</div>
                          <div className="text-[16px] font-semibold mt-0.5">
                            {diff.latencyDeltaMs > 0 ? `+${diff.latencyDeltaMs}` : diff.latencyDeltaMs}ms
                          </div>
                        </div>
                        <div className="surface-card rounded-xl p-3.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">{bi('引用', 'Citations')}</div>
                          <div className="text-[16px] font-semibold mt-0.5">
                            {diff.ragDiff.chunksA} → {diff.ragDiff.chunksB}
                          </div>
                        </div>
                        <div className="surface-card rounded-xl p-3.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">{bi('记忆', 'Memory')}</div>
                          <div className="text-[16px] font-semibold mt-0.5">
                            {diff.memoryDiff.admittedA} → {diff.memoryDiff.admittedB}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {[
                          { label: `A · ${diff.runA.model}`, run: diff.runA },
                          { label: `B · ${diff.runB.model}`, run: diff.runB },
                        ].map((side) => (
                          <div key={side.label} className="surface-card rounded-2xl p-4 space-y-2.5">
                            <div className="flex items-center justify-between text-[13px] font-semibold">
                              <span>{side.label}</span>
                              <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] font-normal">
                                {side.run.latencyMs}ms
                              </span>
                            </div>
                            <div className="max-h-96 overflow-y-auto">
                              <MarkdownView text={side.run.finalOutput || side.run.error || ''} />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

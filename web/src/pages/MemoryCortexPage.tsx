import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  GitMerge,
  Pin,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { ToggleSwitch } from '../components/ToggleSwitch';
import type {
  FreeformMemoryIngestResult,
  MemoryConflictPair,
  MemoryEntry,
  MemoryGateEvaluation,
  MemoryTier,
} from '../lib/types';

export const MemoryCortexPage: React.FC<{ onRefreshHealth: () => void }> = ({ onRefreshHealth }) => {
  const { bi, tf } = useI18n();
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [conflicts, setConflicts] = useState<MemoryConflictPair[]>([]);
  const [tierFilter, setTierFilter] = useState<MemoryTier | 'all'>('all');

  const [simQuery, setSimQuery] = useState('checkout-api p99 latency mitigation playbook');
  const [threshold, setThreshold] = useState(0.58);
  const [simResults, setSimResults] = useState<MemoryGateEvaluation[]>([]);

  // Modal state (two modes: smart freeform atomization vs single structured entry)
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState<'freeform' | 'structured'>('freeform');
  const [rawNotes, setRawNotes] = useState('');
  const [freeformTags, setFreeformTags] = useState('');
  const [freeformPin, setFreeformPin] = useState(false);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tier, setTier] = useState<MemoryTier>('semantic');
  const [tagsText, setTagsText] = useState('');
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastIngestReport, setLastIngestReport] = useState<FreeformMemoryIngestResult | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const tierLabel = (t: MemoryTier | 'all'): string => {
    switch (t) {
      case 'all':
        return bi('全部', 'All');
      case 'working':
        return bi('工作', 'Working');
      case 'procedural':
        return bi('经验规则', 'Procedural');
      case 'semantic':
        return bi('长期事实', 'Semantic');
      case 'episodic':
        return bi('历史摘要', 'Episodic');
    }
  };

  const loadMemories = async () => {
    const [memRes, confRes] = await Promise.all([
      api.listMemories(tierFilter === 'all' ? undefined : tierFilter),
      api.listMemoryConflicts().catch(() => ({ conflicts: [] as MemoryConflictPair[] })),
    ]);
    setMemories(memRes.memories);
    setConflicts(confRes.conflicts);
  };

  const runSimulation = async (q = simQuery, th = threshold) => {
    if (!q.trim()) return;
    const res = await api.simulateMemoryGate(q, th);
    setSimResults(res.allEvaluations);
  };

  useEffect(() => {
    void loadMemories();
  }, [tierFilter]);

  useEffect(() => {
    void runSimulation();
  }, []);

  useEffect(() => {
    if (!showModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showModal]);

  const handleTogglePin = async (m: MemoryEntry) => {
    await api.updateMemory(m.id, { pinned: !m.pinned });
    await loadMemories();
    await runSimulation();
  };

  const handleToggleStale = async (m: MemoryEntry) => {
    await api.updateMemory(m.id, { stale: !m.stale });
    await loadMemories();
    await runSimulation();
  };

  const handleDelete = async (id: string) => {
    await api.deleteMemory(id);
    await loadMemories();
    await runSimulation();
    onRefreshHealth();
  };

  const handleFreeformIngest = async () => {
    if (!rawNotes.trim() || saving) return;
    setSaving(true);
    try {
      const report = await api.ingestFreeformMemory({
        rawText: rawNotes.trim(),
        defaultPinned: freeformPin,
        tags: freeformTags
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setLastIngestReport(report);
      setRawNotes('');
      setFreeformTags('');
      setFreeformPin(false);
      setShowModal(false);
      await loadMemories();
      await runSimulation();
      onRefreshHealth();
    } finally {
      setSaving(false);
    }
  };

  const handleCreateStructured = async () => {
    if (!title.trim() || !content.trim() || saving) return;
    setSaving(true);
    try {
      await api.createMemory({
        tier,
        title: title.trim(),
        content: content.trim(),
        tags: tagsText
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean),
        confidence: 0.88,
        pinned,
        stale: false,
      });
      setTitle('');
      setContent('');
      setTagsText('');
      setPinned(false);
      setShowModal(false);
      await loadMemories();
      await runSimulation();
      onRefreshHealth();
    } finally {
      setSaving(false);
    }
  };

  const handleResolveConflict = async (
    pair: MemoryConflictPair,
    action: 'keep_a' | 'keep_b' | 'merge' | 'dismiss'
  ) => {
    if (resolvingId) return;
    setResolvingId(pair.id);
    try {
      await api.resolveMemoryConflict({
        memoryAId: pair.memoryA.id,
        memoryBId: pair.memoryB.id,
        action,
      });
      await loadMemories();
      await runSimulation();
      onRefreshHealth();
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h1 className="text-[20px] font-semibold">{bi('长期记忆', 'Memory')}</h1>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setModalMode('freeform');
                setShowModal(true);
              }}
              className="px-3.5 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 hover:opacity-90 btn-press cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> {bi('录入记忆', 'Ingest Memory')}
            </button>
          </div>
        </div>

        {/* 最近一次自由文本切割与转义入库报告 */}
        {lastIngestReport && (
          <div className="surface-card rounded-2xl p-4 border-[var(--accent-ok)]/50 space-y-2 animate-popover-in">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--accent-ok)]">
                <Check className="w-4 h-4" />
                <span>
                  {tf(
                    '已自动切分并入库 {created} 条原子记忆',
                    'Atomized & stored {created} memory entry(ies)',
                    { created: lastIngestReport.created.length }
                  )}
                </span>
                <span className="font-mono-tech text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-recessed)] text-[var(--ink-muted)]">
                  {lastIngestReport.mode === 'llm' ? 'LLM' : bi('规则切分', 'Heuristic')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLastIngestReport(null)}
                className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-3 flex-wrap font-mono-tech text-[11.5px] text-[var(--ink-secondary)]">
              <span>
                {tf('去重跳过 {count}', 'Deduped {count}', {
                  count: lastIngestReport.skippedDuplicates.length,
                })}
              </span>
              <span>·</span>
              <span>
                {tf('转义危险标签 {count}', 'Escaped tags {count}', {
                  count: lastIngestReport.escapedTagsCount,
                })}
              </span>
              <span>·</span>
              <span>
                {tf('脱敏密钥 {count}', 'Redacted secrets {count}', {
                  count: lastIngestReport.secretsRedactedCount,
                })}
              </span>
              <span>·</span>
              <span
                className={
                  lastIngestReport.blockedInjections.length > 0 ? 'text-[var(--accent-danger)] font-medium' : ''
                }
              >
                {tf('拦截注入 {count}', 'Blocked injections {count}', {
                  count: lastIngestReport.blockedInjections.length,
                })}
              </span>
              {lastIngestReport.conflicts.length > 0 && (
                <>
                  <span>·</span>
                  <span className="text-[var(--accent-warn)] font-medium">
                    {tf('发现冲突 {count}', 'Conflicts {count}', {
                      count: lastIngestReport.conflicts.length,
                    })}
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        {/* 记忆冲突消解与溯源对比面板 */}
        {conflicts.length > 0 && (
          <div className="surface-card rounded-2xl p-5 border-[var(--accent-warn)]/60 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--accent-warn)]">
                <AlertTriangle className="w-4 h-4" />
                <span>
                  {tf('待消解记忆冲突 ({count})', 'Memory Conflicts to Resolve ({count})', {
                    count: conflicts.length,
                  })}
                </span>
              </div>
              <span className="text-[12px] text-[var(--ink-muted)]">
                {bi('对比同主题矛盾条目并保留权威版本', 'Compare contradicting entries and keep the authoritative version')}
              </span>
            </div>

            <div className="space-y-3">
              {conflicts.map((pair) => {
                const busy = resolvingId === pair.id;
                return (
                  <div
                    key={pair.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap text-[12px]">
                      <span className="text-[var(--accent-warn)] font-medium">{pair.reason}</span>
                      <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                        {tf('主题相似度 {pct}%', 'Topic overlap {pct}%', {
                          pct: Math.round(pair.similarity * 100),
                        })}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {[
                        { label: bi('较早记录 A', 'Earlier A'), entry: pair.memoryA },
                        { label: bi('较新记录 B', 'Newer B'), entry: pair.memoryB },
                      ].map(({ label, entry }) => (
                        <div
                          key={entry.id}
                          className="rounded-xl p-3 bg-[var(--bg-recessed)]/70 border border-[var(--border-subtle)] space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-medium text-[var(--ink-secondary)]">
                              {label} · {tierLabel(entry.tier)}
                            </span>
                            <span className="font-mono-tech text-[var(--ink-muted)]">
                              {Math.round(entry.confidence * 100)}% · {new Date(entry.updatedAt).toLocaleDateString()}
                            </span>
                          </div>
                          <div className="text-[13px] font-medium text-[var(--ink-primary)]">{entry.title}</div>
                          <p className="text-[12px] text-[var(--ink-secondary)] leading-relaxed m-0">
                            {entry.content}
                          </p>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-end gap-1.5 flex-wrap">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveConflict(pair, 'keep_a')}
                        className="px-2.5 py-1.5 rounded-lg text-[12px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] cursor-pointer disabled:opacity-50"
                      >
                        {bi('保留较早 A', 'Keep A')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveConflict(pair, 'keep_b')}
                        className="px-2.5 py-1.5 rounded-lg text-[12px] font-medium bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] hover:opacity-90 cursor-pointer disabled:opacity-50"
                      >
                        {bi('保留较新 B', 'Keep B')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveConflict(pair, 'merge')}
                        className="px-2.5 py-1.5 rounded-lg text-[12px] font-medium bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] inline-flex items-center gap-1 hover:opacity-90 cursor-pointer disabled:opacity-50"
                      >
                        <GitMerge className="w-3 h-3" />
                        {bi('合并保留', 'Merge')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveConflict(pair, 'dismiss')}
                        className="px-2.5 py-1.5 rounded-lg text-[12px] text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                      >
                        {bi('忽略', 'Dismiss')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 记忆召回准入模拟 */}
        <div className="surface-card rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-[14px] font-semibold">{bi('记忆召回准入模拟', 'Memory Gate Simulator')}</span>
            <label className="text-[12.5px] text-[var(--ink-secondary)] inline-flex items-center gap-2">
              {bi('阈值', 'Threshold')}{' '}
              <span className="font-mono-tech font-medium">{Math.round(threshold * 100)}%</span>
              <input
                type="range"
                min={0.3}
                max={0.85}
                step={0.01}
                value={threshold}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setThreshold(v);
                  void runSimulation(simQuery, v);
                }}
              />
            </label>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={simQuery}
              onChange={(e) => setSimQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void runSimulation()}
              className="flex-1 px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
              placeholder={bi('输入查询词测试记忆准入结果...', 'Simulate query to inspect gate verdicts...')}
            />
            <button
              type="button"
              onClick={() => void runSimulation()}
              className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-ok)] text-white cursor-pointer"
            >
              {bi('评估', 'Evaluate')}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {simResults.slice(0, 6).map((ev) => {
              const color =
                ev.verdict === 'ADMIT'
                  ? 'var(--accent-ok)'
                  : ev.verdict === 'ABSTAIN'
                    ? 'var(--accent-warn)'
                    : 'var(--accent-danger)';
              const bg =
                ev.verdict === 'ADMIT'
                  ? 'var(--accent-ok-soft)'
                  : ev.verdict === 'ABSTAIN'
                    ? 'var(--accent-warn-soft)'
                    : 'var(--accent-danger-soft)';
              return (
                <div
                  key={ev.memoryId}
                  className="rounded-xl p-3.5 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="font-mono-tech text-[11px] px-2 py-0.5 rounded-md font-medium"
                      style={{ background: bg, color }}
                    >
                      {ev.verdict} · {Math.round(ev.compositeScore * 100)}%
                    </span>
                    <span className="text-[11px] text-[var(--ink-muted)]">{tierLabel(ev.tier)}</span>
                  </div>
                  <div className="text-[13.5px] font-medium truncate">{ev.title}</div>
                  <div className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                    {bi('相关', 'Rel')} {Math.round(ev.breakdown.relevance * 100)}% · {bi('新鲜', 'Fresh')}{' '}
                    {Math.round(ev.breakdown.freshness * 100)}% · {bi('信任', 'Trust')}{' '}
                    {Math.round(ev.breakdown.trust * 100)}%
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 全部记忆列表 */}
        <div className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-[13px] font-medium text-[var(--ink-secondary)]">
              {tf('全部记忆 ({count})', 'Stored Memories ({count})', { count: memories.length })}
            </span>
            <div className="inline-flex rounded-xl p-1 bg-[var(--bg-recessed)] text-[12px]">
              {(['all', 'procedural', 'semantic', 'episodic'] as const).map((t) => (
                <button
                  type="button"
                  key={t}
                  onClick={() => setTierFilter(t)}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                    tierFilter === t
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  {tierLabel(t)}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {memories.map((m) => (
              <div
                key={m.id}
                className={`surface-card rounded-2xl p-4 space-y-2 ${m.stale ? 'border-[var(--accent-danger)]/60 opacity-80' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-recessed)] text-[var(--ink-secondary)]">
                        {tierLabel(m.tier)}
                      </span>
                      {m.pinned && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]">
                          {bi('置顶', 'Pinned')}
                        </span>
                      )}
                      {m.stale && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]">
                          {bi('已过期', 'Stale')}
                        </span>
                      )}
                      {m.conflictWithId && !m.stale && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--accent-warn-soft)] text-[var(--accent-warn)]">
                          {bi('存在冲突', 'Conflict')}
                        </span>
                      )}
                    </div>
                    <h3 className="text-[14.5px] font-medium mt-1.5 truncate">{m.title}</h3>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleTogglePin(m)}
                      className={`p-1.5 rounded-lg hover:bg-[var(--bg-recessed)] cursor-pointer ${
                        m.pinned ? 'text-[var(--accent-ok)]' : 'text-[var(--ink-muted)]'
                      }`}
                      title={bi('置顶', 'Toggle pin')}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleStale(m)}
                      className={`p-1.5 rounded-lg hover:bg-[var(--bg-recessed)] cursor-pointer ${
                        m.stale ? 'text-[var(--accent-danger)]' : 'text-[var(--ink-muted)]'
                      }`}
                      title={bi('切换过期状态', 'Toggle stale flag')}
                    >
                      {m.stale ? <AlertCircle className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(m.id)}
                      className="p-1.5 rounded-lg hover:bg-[var(--bg-recessed)] text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer"
                      title={bi('删除', 'Delete')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <p className="text-[13px] text-[var(--ink-secondary)] leading-relaxed m-0">{m.content}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 挂载到 document.body 的新增/自由切分记忆弹窗 */}
      {showModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-backdrop-in"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowModal(false);
            }}
          >
            <div className="popover-surface rounded-2xl w-full max-w-xl p-6 space-y-4 shadow-xl animate-modal-in max-h-[88vh] overflow-y-auto">
              <div className="flex items-center justify-between">
                <h2 className="text-[16px] font-semibold m-0">{bi('录入持久记忆', 'Ingest Durable Memory')}</h2>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="p-1 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-recessed)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="inline-flex rounded-xl p-1 bg-[var(--bg-recessed)] text-[12.5px]">
                <button
                  type="button"
                  onClick={() => setModalMode('freeform')}
                  className={`px-3 py-1 rounded-lg cursor-pointer transition inline-flex items-center gap-1.5 ${
                    modalMode === 'freeform'
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  {bi('自由文本智能切分', 'Smart Freeform Ingest')}
                </button>
                <button
                  type="button"
                  onClick={() => setModalMode('structured')}
                  className={`px-3 py-1 rounded-lg cursor-pointer transition inline-flex items-center gap-1.5 ${
                    modalMode === 'structured'
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  {bi('单条结构化录入', 'Single Structured Entry')}
                </button>
              </div>

              {modalMode === 'freeform' ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1.5">
                      {bi('随意输入或粘贴一段偏好、规则、项目背景或会议备忘', 'Paste freeform preferences, rules, project facts, or notes')}
                    </label>
                    <textarea
                      rows={7}
                      placeholder={bi(
                        '例如：生产配置修改前务必先校验指标与回滚预案；回复偏好简洁要点；昨天修复了连接池泄漏，熔断冷却时间调整为 45s',
                        'e.g. Always verify live metrics before config patches; prefer concise bullet summaries; cooldown updated to 45s.'
                      )}
                      value={rawNotes}
                      onChange={(e) => setRawNotes(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px] leading-relaxed focus:outline-none focus:border-[var(--border-strong)]"
                    />
                  </div>

                  <div className="rounded-xl p-3 bg-[var(--bg-recessed)]/70 text-[12px] text-[var(--ink-secondary)] leading-relaxed">
                    {bi(
                      '后台流水线将自动完成：原子切分 → 危险标签转义与密钥脱敏 → OWASP 注入拦截 → 语义去重与冲突检测 → 分层向量化入库。',
                      'Background pipeline automatically performs: atomic splitting → tag escaping & secret redaction → OWASP injection guard → deduplication & conflict detection → 3-tier vector storage.'
                    )}
                  </div>

                  <div>
                    <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                      {bi('附加统一标签（可选，逗号分隔）', 'Optional Shared Tags (comma-separated)')}
                    </label>
                    <input
                      type="text"
                      placeholder="paper, workflow, personal"
                      value={freeformTags}
                      onChange={(e) => setFreeformTags(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    <span className="text-[13px] text-[var(--ink-primary)]">
                      {bi('将切分出的条目默认置顶', 'Pin all extracted entries by default')}
                    </span>
                    <ToggleSwitch
                      checked={freeformPin}
                      onChange={setFreeformPin}
                      size="sm"
                      label={bi('将切分出的条目默认置顶', 'Pin all extracted entries by default')}
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1">
                        {bi('标题', 'Title')}
                      </label>
                      <input
                        type="text"
                        placeholder={bi('例如：生产发布窗口约束', 'e.g. Production deploy freeze window')}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                      />
                    </div>
                    <div>
                      <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1">
                        {bi('记忆层级', 'Tier')}
                      </label>
                      <select
                        value={tier}
                        onChange={(e) => setTier(e.target.value as MemoryTier)}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                      >
                        <option value="procedural">{bi('经验规则', 'Procedural')}</option>
                        <option value="semantic">{bi('长期事实', 'Semantic')}</option>
                        <option value="episodic">{bi('历史摘要', 'Episodic')}</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1">
                      {bi('记忆内容', 'Content')}
                    </label>
                    <textarea
                      rows={4}
                      placeholder={bi('写入业务规则、偏好或排障经验...', 'Store verified rule, preference, or playbook...')}
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                    />
                  </div>

                  <div>
                    <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1">
                      {bi('标签（逗号分隔）', 'Tags (comma-separated)')}
                    </label>
                    <input
                      type="text"
                      placeholder="checkout-api, deploy, slo"
                      value={tagsText}
                      onChange={(e) => setTagsText(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    <span className="text-[13px] text-[var(--ink-primary)]">{bi('置顶记忆', 'Pin memory')}</span>
                    <ToggleSwitch checked={pinned} onChange={setPinned} size="sm" label={bi('置顶记忆', 'Pin memory')} />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-xl text-[13px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] cursor-pointer"
                >
                  {bi('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void (modalMode === 'freeform' ? handleFreeformIngest() : handleCreateStructured())}
                  disabled={
                    saving ||
                    (modalMode === 'freeform' ? !rawNotes.trim() : !title.trim() || !content.trim())
                  }
                  className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-ok)] text-white disabled:opacity-40 btn-press cursor-pointer"
                >
                  {saving
                    ? bi('切分入库中...', 'Processing...')
                    : modalMode === 'freeform'
                      ? bi('自动切分并入库', 'Split & Ingest')
                      : bi('保存并向量化', 'Save & Embed')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

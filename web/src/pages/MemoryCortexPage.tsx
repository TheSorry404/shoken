import React, { useEffect, useState } from 'react';
import { AlertCircle, Pin, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { ToggleSwitch } from '../components/ToggleSwitch';
import type { MemoryEntry, MemoryGateEvaluation, MemoryTier } from '../lib/types';

export const MemoryCortexPage: React.FC<{ onRefreshHealth: () => void }> = ({ onRefreshHealth }) => {
  const { bi, tf } = useI18n();
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [tierFilter, setTierFilter] = useState<MemoryTier | 'all'>('all');

  const [simQuery, setSimQuery] = useState('checkout-api p99 latency mitigation playbook');
  const [threshold, setThreshold] = useState(0.58);
  const [simResults, setSimResults] = useState<MemoryGateEvaluation[]>([]);

  const [showModal, setShowModal] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tier, setTier] = useState<MemoryTier>('semantic');
  const [tagsText, setTagsText] = useState('');
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);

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
    const res = await api.listMemories(tierFilter === 'all' ? undefined : tierFilter);
    setMemories(res.memories);
  };

  const runSimulation = async (q = simQuery, th = threshold) => {
    if (!q.trim()) return;
    const res = await api.simulateMemoryGate(q, th);
    setSimResults(res.allEvaluations);
  };

  useEffect(() => {
    loadMemories();
  }, [tierFilter]);

  useEffect(() => {
    runSimulation();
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

  const handleCreate = async () => {
    if (!title.trim() || !content.trim() || saving) return;
    setSaving(true);
    try {
      await api.createMemory({
        tier,
        title: title.trim(),
        content: content.trim(),
        tags: tagsText
          .split(',')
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

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-[20px] font-semibold">{bi('长期记忆', 'Memory')}</h1>
          <button
            onClick={() => setShowModal(true)}
            className="px-3.5 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> {bi('新增记忆', 'Add Memory')}
          </button>
        </div>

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
                  runSimulation(simQuery, v);
                }}
              />
            </label>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={simQuery}
              onChange={(e) => setSimQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && runSimulation()}
              className="flex-1 px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
              placeholder={bi('输入查询词测试记忆准入结果...', 'Simulate query to inspect gate verdicts...')}
            />
            <button
              onClick={() => runSimulation()}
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

        <div className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-[13px] font-medium text-[var(--ink-secondary)]">
              {tf('全部记忆 ({count})', 'Stored Memories ({count})', { count: memories.length })}
            </span>
            <div className="inline-flex rounded-xl p-1 bg-[var(--bg-recessed)] text-[12px]">
              {(['all', 'procedural', 'semantic', 'episodic'] as const).map((t) => (
                <button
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
                    </div>
                    <h3 className="text-[14.5px] font-medium mt-1.5 truncate">{m.title}</h3>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => handleTogglePin(m)}
                      className={`p-1.5 rounded-lg hover:bg-[var(--bg-recessed)] cursor-pointer ${
                        m.pinned ? 'text-[var(--accent-ok)]' : 'text-[var(--ink-muted)]'
                      }`}
                      title={bi('置顶', 'Toggle pin')}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleToggleStale(m)}
                      className={`p-1.5 rounded-lg hover:bg-[var(--bg-recessed)] cursor-pointer ${
                        m.stale ? 'text-[var(--accent-danger)]' : 'text-[var(--ink-muted)]'
                      }`}
                      title={bi('切换过期状态', 'Toggle stale flag')}
                    >
                      {m.stale ? <AlertCircle className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      onClick={() => handleDelete(m.id)}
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

      {showModal && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowModal(false);
          }}
        >
          <div className="surface-card rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[16px] font-semibold">{bi('新增持久记忆', 'Add Durable Memory')}</h2>
              <button
                onClick={() => setShowModal(false)}
                className="p-1 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-recessed)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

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
                onClick={handleCreate}
                disabled={saving || !title.trim() || !content.trim()}
                className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-ok)] text-white disabled:opacity-40 cursor-pointer"
              >
                {saving ? bi('保存中...', 'Saving...') : bi('保存并向量化', 'Save & Embed')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

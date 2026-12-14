import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BookOpen,
  ChevronRight,
  FileCode2,
  FileUp,
  FolderOpen,
  Globe,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { ToggleSwitch } from './ToggleSwitch';
import type {
  SkillDirectoryStatus,
  SkillMatchResult,
  SkillRecord,
  SkillSource,
  SkillWatcherStatus,
} from '../lib/types';

interface SkillsPanelProps {
  onRefreshHealth: () => void;
  onNotify: (msg: string) => void;
}

const PAGE_STEP = 30;

export const SkillsPanel: React.FC<SkillsPanelProps> = ({ onRefreshHealth, onNotify }) => {
  const { lang, bi, tf } = useI18n();
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [directories, setDirectories] = useState<SkillDirectoryStatus[]>([]);
  const [watcher, setWatcher] = useState<SkillWatcherStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [showDirs, setShowDirs] = useState(false);

  // Instant search (matches both original slug & AI-translated name) + origin filter
  const [filterQuery, setFilterQuery] = useState('');
  const [originFilter, setOriginFilter] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);

  const [expandedName, setExpandedName] = useState<string | null>(null);
  const [resourcePreview, setResourcePreview] = useState<{
    skillName: string;
    path: string;
    content: string;
  } | null>(null);

  // Live Hybrid Skill Retrieval Simulator
  const [showSim, setShowSim] = useState(false);
  const [simQuery, setSimQuery] = useState('');
  const [simRunning, setSimRunning] = useState(false);
  const [simLatency, setSimLatency] = useState<number | null>(null);
  const [simResults, setSimResults] = useState<SkillMatchResult[]>([]);

  // New / Import SKILL.md Modal
  const [showModal, setShowModal] = useState(false);
  const [modalTab, setModalTab] = useState<'import' | 'git' | 'form'>('import');
  const [rawMarkdown, setRawMarkdown] = useState('');
  const [gitUrl, setGitUrl] = useState('');
  const [draggingFile, setDraggingFile] = useState(false);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formTriggers, setFormTriggers] = useState('');
  const [formTags, setFormTags] = useState('');
  const [formBody, setFormBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadSkills = async () => {
    setLoading(true);
    try {
      const res = await api.listSkills(lang);
      setSkills(res.skills);
      setDirectories(res.directories ?? []);
      setWatcher(res.watcher ?? null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSkills();
  }, [lang]);

  useEffect(() => {
    setVisibleLimit(PAGE_STEP);
  }, [filterQuery, originFilter]);

  const sourceLabel = (src: SkillSource, originLabel?: string): string => {
    if (originLabel && originLabel !== 'Built-in' && originLabel !== 'Custom') {
      return originLabel;
    }
    switch (src) {
      case 'builtin':
        return bi('内置', 'Built-in');
      case 'workspace':
        return bi('工作区', 'Workspace');
      case 'global':
        return bi('全局', 'Global');
      default:
        return bi('自定义', 'Custom');
    }
  };

  const originBuckets = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of skills) {
      const key = s.originLabel || (s.source === 'builtin' ? 'Built-in' : s.source === 'user' ? 'Custom' : s.source);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [skills]);

  const filteredSkills = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return skills.filter((s) => {
      if (originFilter !== 'all') {
        const key = s.originLabel || (s.source === 'builtin' ? 'Built-in' : s.source === 'user' ? 'Custom' : s.source);
        if (key !== originFilter) return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.displayName ?? '').toLowerCase().includes(q) ||
        (s.friendlySummary ?? '').toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.triggers.some((t) => t.toLowerCase().includes(q)) ||
        s.tags.some((t) => t.toLowerCase().includes(q)) ||
        (s.originLabel ?? '').toLowerCase().includes(q)
      );
    });
  }, [skills, filterQuery, originFilter]);

  const visibleSkills = useMemo(
    () => filteredSkills.slice(0, visibleLimit),
    [filteredSkills, visibleLimit]
  );

  const activeDirCount = useMemo(
    () => directories.filter((d) => d.exists && d.skillCount > 0).length,
    [directories]
  );

  const handleToggleEnabled = async (skill: SkillRecord, enabled: boolean) => {
    const res = await api.updateSkill(skill.name, { enabled });
    setSkills((prev) => prev.map((s) => (s.name === skill.name ? res.skill : s)));
    onRefreshHealth();
  };

  const handleTogglePin = async (skill: SkillRecord) => {
    const res = await api.updateSkill(skill.name, { pinned: !skill.pinned });
    setSkills((prev) => prev.map((s) => (s.name === skill.name ? res.skill : s)));
    onNotify(
      res.skill.pinned
        ? tf('已置顶技能 {name}', 'Pinned skill {name}', { name: skill.displayName || skill.name })
        : tf('已取消置顶 {name}', 'Unpinned skill {name}', { name: skill.displayName || skill.name })
    );
  };

  const handleDelete = async (skill: SkillRecord) => {
    await api.deleteSkill(skill.name);
    setSkills((prev) => prev.filter((s) => s.name !== skill.name));
    if (expandedName === skill.name) setExpandedName(null);
    onRefreshHealth();
    onNotify(bi('已删除技能', 'Skill deleted'));
  };

  const handleReload = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      const res = await api.reloadSkills();
      const fresh = await api.listSkills(lang);
      setSkills(fresh.skills);
      setDirectories(fresh.directories ?? res.directories ?? []);
      onRefreshHealth();
      onNotify(tf('已扫描 {count} 项技能', 'Scanned {count} skill(s)', { count: fresh.skills.length }));
    } finally {
      setReloading(false);
    }
  };

  const handleAiRename = async () => {
    if (renaming) return;
    setRenaming(true);
    try {
      const res = await api.renameSkills({ lang, force: false, limit: 72 });
      setSkills(res.skills);
      onNotify(
        res.updated > 0
          ? tf('已由模型翻译总结 {count} 项技能', 'Translated & summarized {count} skill(s)', {
              count: res.updated,
            })
          : bi('技能译名已是最新', 'Skill names are up to date')
      );
    } catch {
      onNotify(bi('翻译请求失败，请检查模型配置', 'Failed to translate skill names'));
    } finally {
      setRenaming(false);
    }
  };

  const handleReadResource = async (skillName: string, resourcePath: string) => {
    if (resourcePreview?.skillName === skillName && resourcePreview.path === resourcePath) {
      setResourcePreview(null);
      return;
    }
    try {
      const res = await api.readSkillResource(skillName, resourcePath);
      setResourcePreview({ skillName, path: resourcePath, content: res.content });
    } catch {
      onNotify(bi('读取参考资料失败', 'Failed to read skill resource'));
    }
  };

  const handleRunSim = async () => {
    if (!simQuery.trim() || simRunning) return;
    setSimRunning(true);
    try {
      const res = await api.searchSkills({ query: simQuery.trim(), topK: 5 });
      setSimResults(res.matches);
      setSimLatency(res.latencyMs);
    } finally {
      setSimRunning(false);
    }
  };

  const handleImportFile = async (files: FileList | File[]) => {
    const first = Array.from(files)[0];
    if (!first) return;
    const text = await first.text();
    setRawMarkdown(text);
    setModalTab('import');
    setShowModal(true);
  };

  const handleCreateSubmit = async () => {
    if (saving) return;
    setSaving(true);
    setModalError(null);
    try {
      if (modalTab === 'import') {
        if (!rawMarkdown.trim()) return;
        const res = await api.createOrImportSkill({ rawMarkdown });
        setRawMarkdown('');
        setShowModal(false);
        await loadSkills();
        onRefreshHealth();
        setExpandedName(res.skill.name);
        onNotify(tf('已导入技能 {name}', 'Imported skill {name}', { name: res.skill.name }));
      } else if (modalTab === 'git') {
        if (!gitUrl.trim()) return;
        const res = await api.importSkillFromGit(gitUrl.trim());
        setGitUrl('');
        setShowModal(false);
        await loadSkills();
        onRefreshHealth();
        setExpandedName(res.skill.name);
        onNotify(tf('已从远端导入技能 {name}', 'Imported skill {name} from remote URL', { name: res.skill.name }));
      } else {
        if (!formName.trim() || !formBody.trim()) return;
        const triggers = formTriggers
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean);
        const tags = formTags
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean);
        const res = await api.createOrImportSkill({
          name: formName.trim(),
          description: formDesc.trim(),
          triggers,
          tags,
          body: formBody.trim(),
        });
        setFormName('');
        setFormDesc('');
        setFormTriggers('');
        setFormTags('');
        setFormBody('');
        setShowModal(false);
        await loadSkills();
        onRefreshHealth();
        setExpandedName(res.skill.name);
        onNotify(tf('已创建技能 {name}', 'Created skill {name}', { name: res.skill.name }));
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : bi('保存技能失败', 'Failed to save skill'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 animate-view-in">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-[20px] font-semibold">{bi('技能库', 'Skill Library')}</h1>
            {watcher?.watching && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] font-medium"
                title={bi('文件变更自动热重载已开启', 'Live file watcher enabled for automatic hot-reload')}
              >
                <Radio className="w-3 h-3" />
                {tf('热监听 · {count} 目录', 'Live Watch · {count} dirs', { count: watcher.watchedDirCount })}
              </span>
            )}
          </div>
          <p className="text-[13px] text-[var(--ink-secondary)] m-0">
            {bi(
              '兼容开放 SKILL.md 规范；自动发现主流 Agent 技能目录，并在推理中按需渐进加载。',
              'Open SKILL.md standard with mainstream Agent directory discovery and mid-reasoning progressive loading.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => void handleAiRename()}
            disabled={renaming}
            className="px-3 py-1.5 rounded-xl text-[12.5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
          >
            <Sparkles className={`w-3.5 h-3.5 text-[var(--accent-primary)] ${renaming ? 'animate-pulse' : ''}`} />
            {renaming ? bi('翻译中...', 'Translating...') : bi('AI 翻译命名', 'AI Translate')}
          </button>
          <button
            type="button"
            onClick={() => setShowSim((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-[12.5px] border inline-flex items-center gap-1.5 btn-press cursor-pointer ${
              showSim
                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            {bi('检索测试', 'Test Retrieval')}
          </button>
          <button
            type="button"
            onClick={() => setShowDirs((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl text-[12.5px] border inline-flex items-center gap-1.5 btn-press cursor-pointer ${
              showDirs
                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
            }`}
            title={bi('查看已注册的主流技能目录', 'View registered skill directories')}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span className="font-mono-tech text-[11.5px]">{activeDirCount}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleReload()}
            disabled={reloading}
            className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[var(--ink-secondary)] cursor-pointer"
            title={bi('重新扫描本地技能目录', 'Rescan local skill folders')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setShowModal(true);
            }}
            className="px-3.5 py-1.5 rounded-xl text-[12.5px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {bi('添加技能', 'Add Skill')}
          </button>
        </div>
      </div>

      {/* 已注册的主流 Agent 技能目录 */}
      {showDirs && (
        <div className="surface-card rounded-2xl p-4 space-y-2.5 animate-popover-in">
          <div className="flex items-center justify-between text-[12.5px]">
            <span className="font-medium inline-flex items-center gap-1.5">
              <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
              {bi('已注册的主流技能存储目录', 'Registered Skill Directories')}
            </span>
            <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
              {tf('{active} / {total} 活跃', '{active} / {total} active', {
                active: activeDirCount,
                total: directories.length,
              })}
            </span>
          </div>
          <div className="space-y-1 max-h-52 overflow-y-auto">
            {directories
              .slice()
              .sort((a, b) => b.skillCount - a.skillCount || Number(b.exists) - Number(a.exists))
              .map((d) => (
                <div
                  key={d.path}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-recessed)] flex items-center justify-between gap-2 text-[11.5px]"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{
                        background: d.skillCount > 0 ? 'var(--accent-ok)' : d.exists ? 'var(--accent-warn)' : 'var(--border-strong)',
                      }}
                    />
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[10.5px] font-medium text-[var(--ink-secondary)] shrink-0">
                      {d.originLabel}
                    </span>
                    <span className="font-mono-tech text-[var(--ink-secondary)] truncate">{d.path}</span>
                  </div>
                  <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] shrink-0">
                    {d.skillCount}
                  </span>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* 混合技能检索模拟器（百分比展示） */}
      {showSim && (
        <div className="surface-card rounded-2xl p-4 space-y-3 animate-popover-in">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
              {bi('推理中技能检索模拟', 'Hybrid Skill Retrieval Simulator')}
            </span>
            {simLatency !== null && (
              <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{simLatency}ms</span>
            )}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={simQuery}
              onChange={(e) => setSimQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRunSim();
              }}
              placeholder={bi(
                '输入原名、译名、任务描述或报错堆栈以测试动态召回...',
                'Enter original slug, translated name, prompt, or stack trace to test recall...'
              )}
              className="flex-1 px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px] focus:outline-none focus:border-[var(--accent-primary)]"
            />
            <button
              type="button"
              onClick={() => void handleRunSim()}
              disabled={simRunning || !simQuery.trim()}
              className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-primary)] text-white disabled:opacity-40 btn-press cursor-pointer"
            >
              {bi('检索', 'Search')}
            </button>
          </div>
          {simResults.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {simResults.map((m) => (
                <div
                  key={m.skill.name}
                  className="px-3 py-2 rounded-xl bg-[var(--bg-recessed)] flex items-center justify-between gap-3 text-[12px]"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-[var(--ink-primary)]">
                        {m.skill.displayName || m.skill.name}
                      </span>
                      <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{m.skill.name}</span>
                      {m.matchedSignals.slice(0, 4).map((sig) => (
                        <span
                          key={sig}
                          className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]"
                        >
                          {sig}
                        </span>
                      ))}
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-muted)] truncate">
                      {m.skill.friendlySummary || m.skill.description}
                    </div>
                  </div>
                  <div className="font-mono-tech text-[11px] text-right shrink-0">
                    <div className="font-semibold text-[var(--ink-primary)]">
                      {Math.round(m.compositeScore * 100)}%
                    </div>
                    <div className="text-[10px] text-[var(--ink-muted)]">
                      L:{Math.round(m.lexicalScore * 100)}% · V:{Math.round(m.vectorScore * 100)}% · T:
                      {Math.round(m.triggerBoost * 100)}%
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 技能库即时过滤条（同时支持原名与 AI 译名搜索 + 来源筛选） */}
      {!loading && skills.length > 0 && (
        <div className="space-y-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={bi(
                '按译名、英文原名、简介或触发词搜索技能...',
                'Filter skills by name, original slug, summary, or triggers...'
              )}
              className="w-full pl-9 pr-9 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-[13px]"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {originBuckets.length > 1 && (
            <div className="flex items-center gap-1.5 flex-wrap text-[11.5px]">
              <button
                type="button"
                onClick={() => setOriginFilter('all')}
                className={`px-2.5 py-1 rounded-lg border transition cursor-pointer ${
                  originFilter === 'all'
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                }`}
              >
                {tf('全部 ({count})', 'All ({count})', { count: skills.length })}
              </button>
              {originBuckets.map(([origin, count]) => (
                <button
                  key={origin}
                  type="button"
                  onClick={() => setOriginFilter(origin)}
                  className={`px-2.5 py-1 rounded-lg border transition cursor-pointer ${
                    originFilter === origin
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {origin === 'Built-in'
                    ? bi('内置', 'Built-in')
                    : origin === 'Custom'
                      ? bi('自定义', 'Custom')
                      : origin}{' '}
                  ({count})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 技能列表 */}
      {loading ? (
        <div className="py-12 text-center text-[13px] text-[var(--ink-muted)]">
          {bi('加载技能中...', 'Loading skills...')}
        </div>
      ) : filteredSkills.length === 0 ? (
        <div className="surface-card rounded-2xl p-10 text-center space-y-2">
          <BookOpen className="w-6 h-6 mx-auto text-[var(--ink-muted)]" />
          <div className="text-[13.5px] text-[var(--ink-secondary)]">
            {filterQuery
              ? bi('未找到匹配的技能', 'No matching skills found')
              : bi('暂无已发现技能', 'No skills discovered yet')}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleSkills.map((skill) => {
            const open = expandedName === skill.name;
            const hasDistinctTitle = Boolean(
              skill.displayName && skill.displayName.toLowerCase() !== skill.name.toLowerCase()
            );
            return (
              <div
                key={skill.name}
                className={`surface-card rounded-2xl overflow-hidden transition ${
                  skill.securityStatus === 'quarantined' ? 'border-[var(--accent-danger)]' : ''
                }`}
              >
                <div className="px-4 py-3.5 flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setExpandedName(open ? null : skill.name)}
                    className="flex-1 min-w-0 text-left flex items-start gap-2.5 cursor-pointer"
                  >
                    <ChevronRight
                      className={`w-4 h-4 mt-0.5 text-[var(--ink-muted)] shrink-0 transition-transform duration-200 ${
                        open ? 'rotate-90' : ''
                      }`}
                    />
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] font-semibold text-[var(--ink-primary)]">
                          {skill.displayName || skill.name}
                        </span>
                        {hasDistinctTitle && (
                          <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                            {skill.name}
                          </span>
                        )}
                        <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[var(--bg-recessed)] text-[var(--ink-secondary)]">
                          {sourceLabel(skill.source, skill.originLabel)}
                        </span>
                        {skill.pinned && (
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium">
                            {bi('已置顶', 'Pinned')}
                          </span>
                        )}
                        {skill.resources.length > 0 && (
                          <span className="font-mono-tech text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-rag-soft)] text-[var(--accent-rag)]">
                            {tf('{count} 份参考', '{count} ref(s)', { count: skill.resources.length })}
                          </span>
                        )}
                        {skill.securityStatus === 'quarantined' && (
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] font-medium inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            {bi('已安全隔离', 'Quarantined')}
                          </span>
                        )}
                        <span className="font-mono-tech text-[10.5px] text-[var(--ink-muted)]">
                          ~{skill.tokenCount} tok
                        </span>
                      </div>
                      <p className="text-[12.5px] text-[var(--ink-secondary)] leading-relaxed m-0">
                        {skill.friendlySummary || skill.description}
                      </p>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void handleTogglePin(skill)}
                      className={`p-1.5 rounded-lg transition cursor-pointer ${
                        skill.pinned
                          ? 'text-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                      title={skill.pinned ? bi('取消置顶', 'Unpin') : bi('每轮自动激活', 'Pin for sessions')}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                    <ToggleSwitch
                      checked={skill.enabled}
                      onChange={(v) => void handleToggleEnabled(skill, v)}
                    />
                    {skill.source !== 'builtin' && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(skill)}
                        className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--accent-danger)] hover:bg-[var(--accent-danger-soft)] cursor-pointer"
                        title={bi('删除', 'Delete')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* 展开区：触发词、原路径、Level-2 指令正文与 Level-3 附属参考文件 */}
                <div className="accordion-grid" data-open={open ? 'true' : 'false'}>
                  <div>
                    <div className="px-4 pb-4 pt-3 hairline-t bg-[var(--bg-canvas)]/50 space-y-3">
                      {skill.sourcePath && (
                        <div className="font-mono-tech text-[11px] text-[var(--ink-muted)] truncate">
                          {skill.sourcePath}
                        </div>
                      )}
                      {skill.triggers.length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] text-[var(--ink-muted)] mr-1">
                            {bi('触发信号', 'Triggers')}:
                          </span>
                          {skill.triggers.map((t) => (
                            <span
                              key={t}
                              className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-recessed)] text-[var(--ink-secondary)]"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      )}

                      {skill.resources.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">
                            {bi('按需参考资源（Level 3）', 'Bundled Resources (Level 3)')}
                          </div>
                          <div className="flex items-center gap-2 flex-wrap">
                            {skill.resources.map((r) => (
                              <button
                                key={r.relativePath}
                                type="button"
                                onClick={() => void handleReadResource(skill.name, r.relativePath)}
                                className={`px-2.5 py-1 rounded-lg border font-mono-tech text-[11.5px] inline-flex items-center gap-1.5 cursor-pointer transition ${
                                  resourcePreview?.skillName === skill.name &&
                                  resourcePreview.path === r.relativePath
                                    ? 'border-[var(--accent-rag)] bg-[var(--accent-rag-soft)] text-[var(--accent-rag)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                                }`}
                              >
                                <FileCode2 className="w-3 h-3" />
                                {r.relativePath}
                              </button>
                            ))}
                          </div>
                          {resourcePreview && resourcePreview.skillName === skill.name && (
                            <pre className="font-mono-tech text-[11.5px] leading-relaxed p-3 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] whitespace-pre-wrap max-h-60 overflow-auto m-0">
                              {resourcePreview.content}
                            </pre>
                          )}
                        </div>
                      )}

                      <pre className="font-mono-tech text-[11.5px] leading-relaxed p-3 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] whitespace-pre-wrap max-h-64 overflow-auto m-0 text-[var(--ink-primary)]">
                        {skill.body}
                      </pre>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {filteredSkills.length > visibleLimit && (
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
                className="px-4 py-2 rounded-xl text-[12.5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] btn-press cursor-pointer"
              >
                {tf('显示更多技能（剩余 {count} 项）', 'Show more ({count} remaining)', {
                  count: filteredSkills.length - visibleLimit,
                })}
              </button>
            </div>
          )}
        </div>
      )}

      {/* 添加 / 导入 SKILL.md 弹窗（挂载至 document.body 避免被父级 transform 动画截断 fixed 定位） */}
      {showModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-backdrop-in"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowModal(false);
            }}
          >
            <div className="popover-surface rounded-2xl w-full max-w-xl p-6 space-y-4 animate-modal-in max-h-[88vh] overflow-y-auto">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold m-0">{bi('添加或导入技能', 'Add or Import Skill')}</h3>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="inline-flex rounded-xl p-1 bg-[var(--bg-recessed)] text-[12.5px]">
                <button
                  type="button"
                  onClick={() => setModalTab('import')}
                  className={`px-3 py-1 rounded-lg cursor-pointer transition ${
                    modalTab === 'import'
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  {bi('导入 SKILL.md', 'Import SKILL.md')}
                </button>
                <button
                  type="button"
                  onClick={() => setModalTab('git')}
                  className={`px-3 py-1 rounded-lg cursor-pointer transition inline-flex items-center gap-1 ${
                    modalTab === 'git'
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  <Globe className="w-3 h-3" />
                  {bi('Git / URL 导入', 'Git / URL')}
                </button>
                <button
                  type="button"
                  onClick={() => setModalTab('form')}
                  className={`px-3 py-1 rounded-lg cursor-pointer transition ${
                    modalTab === 'form'
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  {bi('表单创建', 'Create Form')}
                </button>
              </div>

              {modalError && (
                <div className="px-3 py-2 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[12.5px]">
                  {modalError}
                </div>
              )}

              {modalTab === 'import' ? (
                <div className="space-y-3">
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDraggingFile(true);
                    }}
                    onDragLeave={() => setDraggingFile(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDraggingFile(false);
                      if (e.dataTransfer.files?.length) void handleImportFile(e.dataTransfer.files);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className={`border border-dashed rounded-2xl p-5 text-center cursor-pointer transition ${
                      draggingFile
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                        : 'border-[var(--border-strong)] bg-[var(--bg-recessed)]/50 hover:border-[var(--ink-muted)]'
                    }`}
                  >
                    <FileUp className="w-5 h-5 mx-auto text-[var(--ink-muted)] mb-1.5" />
                    <div className="text-[13px] font-medium text-[var(--ink-primary)]">
                      {bi('拖入或选择 SKILL.md 文件', 'Drop or select a SKILL.md file')}
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".md,.markdown,.txt"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) void handleImportFile(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </div>
                  <textarea
                    rows={10}
                    value={rawMarkdown}
                    onChange={(e) => setRawMarkdown(e.target.value)}
                    placeholder={'---\nname: my-workflow\ndescription: Brief workflow summary. Use when ...\ntriggers: keyword1, keyword2\n---\n\n# My Workflow\n1. ...'}
                    className="w-full p-3 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12px] leading-relaxed focus:outline-none"
                  />
                </div>
              ) : modalTab === 'git' ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1.5">
                      {bi('GitHub 仓库 / SKILL.md 链接（仅 HTTPS）', 'GitHub Repo or Raw SKILL.md URL (HTTPS)')}
                    </label>
                    <input
                      type="url"
                      value={gitUrl}
                      onChange={(e) => setGitUrl(e.target.value)}
                      placeholder="https://github.com/owner/repo/blob/main/skills/my-skill/SKILL.md"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px] focus:outline-none focus:border-[var(--border-strong)]"
                    />
                  </div>
                  <div className="rounded-xl p-3 bg-[var(--bg-recessed)]/70 text-[12px] text-[var(--ink-secondary)] leading-relaxed space-y-1">
                    <div>
                      {bi(
                        '支持直接粘贴 GitHub 仓库首页、目录树（/tree/...）或文件链接（/blob/.../SKILL.md）。',
                        'Supports GitHub repo roots, tree directories (/tree/...), blob paths (/blob/.../SKILL.md), or raw HTTPS URLs.'
                      )}
                    </div>
                    <div className="text-[var(--ink-muted)]">
                      {bi(
                        '下载后自动执行 OWASP LLM01 注入扫描与 SSRF 校验，并写入本地技能目录。',
                        'Automatically validates against SSRF and scans via OWASP LLM01 guard before installing locally.'
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                        {bi('技能标识（英文短横线）', 'Skill Slug')}
                      </label>
                      <input
                        type="text"
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        placeholder="api-migration-guide"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                        {bi('触发关键词（逗号分隔）', 'Trigger Keywords (CSV)')}
                      </label>
                      <input
                        type="text"
                        value={formTriggers}
                        onChange={(e) => setFormTriggers(e.target.value)}
                        placeholder="migration, schema, breaking change"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[12.5px]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                      {bi('能力简介与触发时机', 'Description & Trigger Conditions')}
                    </label>
                    <input
                      type="text"
                      value={formDesc}
                      onChange={(e) => setFormDesc(e.target.value)}
                      placeholder={bi('简述做什么，以及何时触发...', 'What it does and when to trigger it...')}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                      {bi('标签（可选）', 'Tags (optional)')}
                    </label>
                    <input
                      type="text"
                      value={formTags}
                      onChange={(e) => setFormTags(e.target.value)}
                      placeholder="engineering, backend"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[12.5px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                      {bi('技能指令正文（Markdown）', 'Skill Instructions (Markdown)')}
                    </label>
                    <textarea
                      rows={7}
                      value={formBody}
                      onChange={(e) => setFormBody(e.target.value)}
                      className="w-full p-3 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12px] leading-relaxed"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-xl text-[13px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] cursor-pointer"
                >
                  {bi('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCreateSubmit()}
                  disabled={
                    saving ||
                    (modalTab === 'import'
                      ? !rawMarkdown.trim()
                      : modalTab === 'git'
                        ? !gitUrl.trim()
                        : !formName.trim() || !formBody.trim())
                  }
                  className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] disabled:opacity-40 btn-press cursor-pointer"
                >
                  {saving
                    ? bi('处理中...', 'Saving...')
                    : modalTab === 'git'
                      ? bi('拉取并导入', 'Fetch & Import')
                      : bi('保存技能', 'Save Skill')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

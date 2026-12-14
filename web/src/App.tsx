import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronRight,
  Copy,
  Globe,
  Layers,
  Loader2,
  MessageSquarePlus,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Plug,
  RefreshCw,
  Settings,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from './lib/api';
import { installClientDiagnosticListeners } from './lib/client-context';
import { deleteCachedSession, getCachedSession } from './lib/session-cache';
import {
  getDaemonPort,
  getPairingToken,
  initDaemonPairingFromHash,
  isRemoteShell,
  saveDaemonConnection,
} from './lib/connection';
import {
  I18nProvider,
  SUPPORTED_LANGUAGES,
  detectBrowserLanguage,
  isSupportedLanguage,
  normalizeUiLanguage,
  translateBi,
  translateFormat,
} from './lib/i18n';
import type { HealthResponse, SavedProviderProfile, SessionRecord, SettingsPayload, UiLanguage } from './lib/types';
import { OnboardingWizard } from './components/OnboardingWizard';
import { GITHUB_REPO_SLUG, GITHUB_REPO_URL, GitHubIcon } from './components/GitHubLink';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { McpPolicyPage } from './pages/McpPolicyPage';
import { SettingsPage, type SettingsNavShortcut } from './pages/SettingsPage';

type TabId = 'workbench' | 'mcp' | 'settings';

const LOCAL_ARCHIVE_KEY = 'shoken-archived-sessions-local';
const LOCAL_SESSIONS_LIST_KEY = 'shoken-sessions-list-cache-v1';

function readCachedSessionsList(): SessionRecord[] {
  try {
    const raw = localStorage.getItem(LOCAL_SESSIONS_LIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SessionRecord[]) : [];
  } catch {
    return [];
  }
}

function writeCachedSessionsList(list: SessionRecord[]): void {
  try {
    localStorage.setItem(LOCAL_SESSIONS_LIST_KEY, JSON.stringify(list.slice(0, 120)));
  } catch {
    // ignore storage quota errors
  }
}

function readLocalArchivedIds(): Set<string> {
  try {
    const raw =
      localStorage.getItem(LOCAL_ARCHIVE_KEY) ||
      localStorage.getItem('stratum-archived-sessions-local');
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeLocalArchivedIds(ids: Set<string>): void {
  try {
    localStorage.setItem(LOCAL_ARCHIVE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore
  }
}

function groupSessionsByDate(sessions: SessionRecord[], lang: UiLanguage) {
  const now = Date.now();
  const oneDay = 86_400_000;
  const sevenDays = 7 * oneDay;

  const today: SessionRecord[] = [];
  const week: SessionRecord[] = [];
  const earlier: SessionRecord[] = [];

  for (const s of sessions) {
    const t = new Date(s.updatedAt).getTime();
    const age = now - t;
    if (age < oneDay) today.push(s);
    else if (age < sevenDays) week.push(s);
    else earlier.push(s);
  }

  return [
    { label: translateBi(lang, '今天', 'Today'), items: today },
    { label: translateBi(lang, '近 7 天', 'Previous 7 Days'), items: week },
    { label: translateBi(lang, '更早', 'Earlier'), items: earlier },
  ].filter((g) => g.items.length > 0);
}

export const App: React.FC = () => {
  // Capture `#token=...&port=...` synchronously on first mount before any API calls fire
  useMemo(() => {
    initDaemonPairingFromHash();
    installClientDiagnosticListeners();
  }, []);

  const remoteShell = useMemo(() => isRemoteShell(), []);
  const [daemonState, setDaemonState] = useState<'checking' | 'connected' | 'offline' | 'unauthorized'>(
    () => (remoteShell ? 'checking' : 'connected')
  );
  const [connectPort, setConnectPort] = useState<string>(() => String(getDaemonPort()));
  const [connectToken, setConnectToken] = useState<string>(() => getPairingToken());
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [activeTab, setActiveTab] = useState<TabId>('workbench');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 960 : true
  );
  const [sessions, setSessions] = useState<SessionRecord[]>(() => readCachedSessionsList());
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [localArchivedIds, setLocalArchivedIds] = useState<Set<string>>(() => readLocalArchivedIds());

  // Session three-dot menu & inline rename state
  const [sessionMenu, setSessionMenu] = useState<{
    session: SessionRecord;
    top: number;
    left: number;
  } | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [settingsShortcut, setSettingsShortcut] = useState<SettingsNavShortcut | null>(null);
  const [theme, setTheme] = useState<'paper' | 'obsidian'>(() => {
    return (
      ((localStorage.getItem('shoken-theme') || localStorage.getItem('stratum-theme')) as
        | 'paper'
        | 'obsidian') || 'paper'
    );
  });
  const [uiLanguage, setUiLanguage] = useState<UiLanguage>(() => {
    const stored = localStorage.getItem('shoken-lang') || localStorage.getItem('stratum-lang');
    if (stored) return normalizeUiLanguage(stored);
    return detectBrowserLanguage();
  });
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [diffPair, setDiffPair] = useState<{ a: string; b: string } | null>(null);
  const [onboardingData, setOnboardingData] = useState<{
    settings: SettingsPayload;
    profiles: SavedProviderProfile[];
  } | null>(null);
  const [profileVersion, setProfileVersion] = useState(0);

  const refreshHealth = useCallback(async () => {
    try {
      const h = await api.health();
      setHealth(h);
      if (remoteShell) setDaemonState('connected');
      return true;
    } catch (err) {
      if (remoteShell) {
        const status = (err as { status?: number })?.status;
        setDaemonState(status === 401 || status === 403 ? 'unauthorized' : 'offline');
      }
      return false;
    }
  }, [remoteShell]);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await api.listSessions();
      let list = res.sessions;
      // Zero-downtime fallback when running against an older backend process without activeStatus
      const missingStatus = list.length > 0 && list.every((s) => s.activeStatus === undefined);
      if (missingStatus) {
        try {
          const runsRes = await api.listRuns();
          const statusMap = new Map<string, 'running' | 'awaiting_approval'>();
          for (const r of runsRes.runs) {
            if (r.status === 'running') {
              statusMap.set(r.sessionId, 'running');
            } else if (r.status === 'awaiting_approval' && !statusMap.has(r.sessionId)) {
              statusMap.set(r.sessionId, 'awaiting_approval');
            }
          }
          list = list.map((s) => ({
            ...s,
            activeStatus: statusMap.get(s.id) ?? null,
          }));
        } catch {
          // ignore fallback error
        }
      }
      setSessions(list);
      writeCachedSessionsList(list);
    } catch {
      // ignore
    }
  }, []);

  const bootstrapConnectedApp = useCallback(async () => {
    const ok = await refreshHealth();
    if (!ok && remoteShell) return;
    await refreshSessions();
    api
      .getSettings()
      .then((res) => {
        const hasStoredLang = Boolean(
          localStorage.getItem('shoken-lang') || localStorage.getItem('stratum-lang')
        );
        if (res.settings.onboardingCompleted === false) {
          if (!hasStoredLang) {
            setUiLanguage(detectBrowserLanguage());
          }
          setOnboardingData({ settings: res.settings, profiles: res.profiles });
        } else if (isSupportedLanguage(res.settings.uiLanguage)) {
          setUiLanguage(res.settings.uiLanguage);
        }
      })
      .catch(() => null);
  }, [refreshHealth, refreshSessions, remoteShell]);

  const handleManualConnect = async () => {
    const portNum = Number(connectPort) || 4390;
    saveDaemonConnection({ port: portNum, token: connectToken });
    setDaemonState('checking');
    await bootstrapConnectedApp();
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('shoken-theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = uiLanguage;
    document.title = 'Shoken';
    localStorage.setItem('shoken-lang', uiLanguage);
  }, [uiLanguage]);

  useEffect(() => {
    void bootstrapConnectedApp();
    const timer = setInterval(() => void refreshHealth(), 15000);
    return () => clearInterval(timer);
  }, [bootstrapConnectedApp, refreshHealth]);

  const hasAnyActiveRun = useMemo(
    () => sessions.some((s) => s.activeStatus === 'running' || s.activeStatus === 'awaiting_approval'),
    [sessions]
  );

  // Keep sidebar live running status fresh across background sessions
  useEffect(() => {
    const intervalMs = hasAnyActiveRun ? 3000 : 10000;
    const timer = setInterval(() => {
      void refreshSessions();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [hasAnyActiveRun, refreshSessions]);

  // Close session popover on outside click / Escape
  useEffect(() => {
    if (!sessionMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setSessionMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSessionMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [sessionMenu]);

  useEffect(() => {
    if (editingSessionId) {
      setTimeout(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      }, 20);
    }
  }, [editingSessionId]);

  const bi = useCallback((zh: string, en: string) => translateBi(uiLanguage, zh, en), [uiLanguage]);
  const tf = useCallback(
    (zhTpl: string, enTpl: string, vars: Record<string, string | number>) =>
      translateFormat(uiLanguage, zhTpl, enTpl, vars),
    [uiLanguage]
  );
  const effectiveSessions = useMemo(
    () =>
      sessions.map((s) => ({
        ...s,
        archived: s.archived !== undefined ? s.archived : localArchivedIds.has(s.id),
      })),
    [sessions, localArchivedIds]
  );
  const activeSessions = useMemo(
    () => effectiveSessions.filter((s) => !s.archived),
    [effectiveSessions]
  );
  const archivedSessions = useMemo(
    () => effectiveSessions.filter((s) => Boolean(s.archived)),
    [effectiveSessions]
  );
  const sessionGroups = useMemo(
    () => groupSessionsByDate(activeSessions, uiLanguage),
    [activeSessions, uiLanguage]
  );
  const selectedSessionTitle = useMemo(
    () => effectiveSessions.find((s) => s.id === selectedSessionId)?.title,
    [effectiveSessions, selectedSessionId]
  );

  // Idempotent New Chat: never calls POST /api/sessions eagerly!
  const handleNewChat = () => {
    setActiveTab('workbench');
    setSelectedSessionId(null);
  };

  const handleSelectSession = (id: string) => {
    if (editingSessionId === id) return;
    setSelectedSessionId(id);
    setActiveTab('workbench');
  };

  const openSessionMenu = (session: SessionRecord, e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (sessionMenu?.session.id === session.id) {
      setSessionMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 152;
    const menuHeight = 128;
    const left = Math.min(window.innerWidth - menuWidth - 12, Math.max(12, rect.right - menuWidth));
    const top =
      rect.bottom + menuHeight + 12 > window.innerHeight
        ? Math.max(12, rect.top - menuHeight - 6)
        : rect.bottom + 6;
    setSessionMenu({ session, top, left });
  };

  const handleStartRename = (session: SessionRecord) => {
    setSessionMenu(null);
    setEditingSessionId(session.id);
    setEditingTitle(session.title);
  };

  const handleCommitRename = async () => {
    const id = editingSessionId;
    if (!id) return;
    const trimmed = editingTitle.trim();
    const existing = effectiveSessions.find((s) => s.id === id);
    setEditingSessionId(null);
    if (!trimmed || (existing && trimmed === existing.title)) return;
    try {
      await api.renameSession(id, trimmed);
      await refreshSessions();
    } catch {
      // ignore
    }
  };

  const handleToggleArchive = async (session: SessionRecord) => {
    const nextArchived = !session.archived;
    setSessionMenu(null);
    try {
      await api.updateSession(session.id, { archived: nextArchived });
      setLocalArchivedIds((prev) => {
        const next = new Set(prev);
        if (nextArchived) next.add(session.id);
        else next.delete(session.id);
        writeLocalArchivedIds(next);
        return next;
      });
      if (nextArchived && selectedSessionId === session.id) {
        setSelectedSessionId(null);
      }
      await refreshSessions();
    } catch {
      // Zero-downtime fallback before backend restart
      setLocalArchivedIds((prev) => {
        const next = new Set(prev);
        if (nextArchived) next.add(session.id);
        else next.delete(session.id);
        writeLocalArchivedIds(next);
        return next;
      });
      if (nextArchived && selectedSessionId === session.id) {
        setSelectedSessionId(null);
      }
    }
  };

  const handleDeleteSession = async (id: string) => {
    setSessionMenu(null);
    await api.deleteSession(id);
    void deleteCachedSession(id);
    setLocalArchivedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      writeLocalArchivedIds(next);
      return next;
    });
    if (selectedSessionId === id) {
      setSelectedSessionId(null);
    }
    await refreshSessions();
    refreshHealth();
  };

  const handleOpenDiff = (runA: string, runB: string) => {
    setDiffPair({ a: runA, b: runB });
    setSettingsShortcut({ kind: 'eval' });
    setActiveTab('settings');
  };

  const handleOpenSettingsSection = (shortcut: SettingsNavShortcut) => {
    setSettingsShortcut({ ...shortcut });
    setActiveTab('settings');
  };

  const handleRestartOnboarding = async () => {
    try {
      const res = await api.getSettings();
      setOnboardingData({ settings: res.settings, profiles: res.profiles });
    } catch {
      // ignore
    }
  };

  const renderSessionRow = (s: SessionRecord) => {
    const active = activeTab === 'workbench' && s.id === selectedSessionId;
    const isEditing = editingSessionId === s.id;
    const isMenuOpen = sessionMenu?.session.id === s.id;
    const isRunning = s.activeStatus === 'running';
    const isAwaiting = s.activeStatus === 'awaiting_approval';

    return (
      <div
        key={s.id}
        onClick={() => handleSelectSession(s.id)}
        onMouseEnter={() => void getCachedSession(s.id)}
        className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl cursor-pointer transition min-w-0 ${
          active
            ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        {isEditing ? (
          <div
            className="flex items-center gap-1 flex-1 min-w-0"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={renameInputRef}
              type="text"
              value={editingTitle}
              maxLength={80}
              onChange={(e) => setEditingTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleCommitRename();
                } else if (e.key === 'Escape') {
                  setEditingSessionId(null);
                }
              }}
              onBlur={() => void handleCommitRename()}
              className="flex-1 min-w-0 px-2 py-0.5 text-[12.5px] rounded-lg bg-[var(--bg-surface)] border border-[var(--accent-primary)] text-[var(--ink-primary)] focus:outline-none"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleCommitRename()}
              className="p-1 rounded-md text-[var(--accent-ok)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              title={bi('保存', 'Save')}
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setEditingSessionId(null)}
              className="p-1 rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              title={bi('取消', 'Cancel')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <>
            <span className="text-[13px] truncate flex-1 min-w-0">{s.title}</span>
            <div className="flex items-center gap-1 shrink-0">
              {isRunning && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] text-[10.5px] font-medium shrink-0"
                  title={bi('后端任务运行中', 'Task running in background')}
                >
                  <Loader2 className="w-3 h-3 animate-spin" />
                </span>
              )}
              {!isRunning && isAwaiting && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--accent-warn-soft)] text-[var(--accent-warn)] text-[10.5px] font-medium shrink-0"
                  title={bi('等待人工审批', 'Awaiting approval')}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse-dot" />
                </span>
              )}
              <button
                type="button"
                onClick={(e) => openSessionMenu(s, e)}
                className={`p-1 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)]/80 transition cursor-pointer shrink-0 ${
                  isMenuOpen
                    ? 'inline-flex bg-[var(--bg-surface)] text-[var(--ink-primary)]'
                    : 'hidden group-hover:inline-flex'
                }`}
                title={bi('更多操作', 'More actions')}
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <I18nProvider lang={uiLanguage} setLang={setUiLanguage}>
      {remoteShell && daemonState !== 'connected' ? (
        <div className="min-h-screen w-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] flex items-start justify-center px-6 pt-[12vh] pb-12 overflow-y-auto">
          <div className="w-full max-w-[460px] space-y-6 animate-view-in">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg bg-[var(--ink-primary)] text-[var(--bg-surface)] flex items-center justify-center shrink-0">
                  <Layers className="w-4 h-4" />
                </span>
                <span className="text-[18px] font-semibold tracking-tight">Shoken</span>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={GITHUB_REPO_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-strong)] transition btn-press"
                  title={bi('访问 GitHub 开源仓库', 'View GitHub repository')}
                >
                  <GitHubIcon className="w-3.5 h-3.5" />
                  <span>GitHub</span>
                </a>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12px] text-[var(--ink-secondary)]">
                  <Globe className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                  <select
                    value={uiLanguage}
                    onChange={(e) => setUiLanguage(e.target.value as UiLanguage)}
                    aria-label={bi('界面语言', 'Interface Language')}
                    className="bg-transparent text-[12px] text-[var(--ink-primary)] focus:outline-none cursor-pointer"
                  >
                    {SUPPORTED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.nativeName}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div className="space-y-1.5">
              <h1 className="text-[22px] font-semibold tracking-tight m-0">
                {daemonState === 'checking'
                  ? bi('正在连接本地 Shoken 引擎...', 'Connecting to Local Engine...')
                  : daemonState === 'unauthorized'
                    ? bi('需要本地配对密钥', 'Pairing Token Required')
                    : bi('连接本地 Shoken 引擎', 'Connect Local Shoken Engine')}
              </h1>
              <p className="text-[13.5px] text-[var(--ink-secondary)] leading-relaxed m-0">
                {bi(
                  '在本机终端启动 Shoken 后即可无缝连接；所有 API Key、数据库与 MCP 工具均仅运行于本机 127.0.0.1。',
                  'Start Shoken on your computer. All API keys, SQLite memory, and MCP tools stay 100% local on 127.0.0.1.'
                )}
              </p>
            </div>

            <div className="surface-card rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-[12px] text-[var(--ink-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5" />
                  {bi('本机执行以下命令自动配对打开', 'Run locally to auto-pair')}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText('npx shoken --cloud').catch(() => {});
                    setCopiedCmd(true);
                    setTimeout(() => setCopiedCmd(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  {copiedCmd ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedCmd ? bi('已复制', 'Copied') : bi('复制', 'Copy')}
                </button>
              </div>
              <pre className="font-mono-tech text-[13px] px-3 py-2.5 rounded-xl bg-[var(--bg-recessed)] text-[var(--ink-primary)] m-0 overflow-x-auto">
                npx shoken --cloud
              </pre>
            </div>

            <div className="surface-card rounded-2xl p-4 space-y-3">
              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-1 space-y-1">
                  <label className="block text-[12px] text-[var(--ink-secondary)]">
                    {bi('本地端口', 'Port')}
                  </label>
                  <input
                    type="text"
                    value={connectPort}
                    onChange={(e) => setConnectPort(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px] focus:outline-none focus:border-[var(--accent-primary)]"
                  />
                </div>
                <div className="col-span-2 space-y-1">
                  <label className="block text-[12px] text-[var(--ink-secondary)]">
                    {bi('配对 Token（来自终端输出）', 'Pairing Token')}
                  </label>
                  <input
                    type="password"
                    placeholder="shk_..."
                    value={connectToken}
                    onChange={(e) => setConnectToken(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleManualConnect();
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px] focus:outline-none focus:border-[var(--accent-primary)]"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleManualConnect()}
                disabled={daemonState === 'checking'}
                className="w-full py-2.5 rounded-xl bg-[var(--ink-primary)] text-[var(--bg-surface)] text-[13.5px] font-medium inline-flex items-center justify-center gap-2 btn-press cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${daemonState === 'checking' ? 'animate-spin' : ''}`} />
                {bi('检测并连接本地引擎', 'Connect Local Engine')}
              </button>
            </div>

            <div className="pt-1 flex items-center justify-center gap-2 text-[12px] text-[var(--ink-muted)]">
              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 hover:text-[var(--ink-primary)] transition"
              >
                <GitHubIcon className="w-3.5 h-3.5" />
                <span className="font-mono-tech">{GITHUB_REPO_SLUG}</span>
              </a>
              <span>·</span>
              <span>MIT</span>
            </div>
          </div>
        </div>
      ) : onboardingData ? (
        <OnboardingWizard
          initialSettings={onboardingData.settings}
          initialProfiles={onboardingData.profiles}
          onUiLanguageChange={setUiLanguage}
          onComplete={() => {
            setOnboardingData(null);
            setProfileVersion((v) => v + 1);
            refreshHealth();
            setActiveTab('workbench');
            setSelectedSessionId(null);
          }}
          onSkip={() => {
            setOnboardingData(null);
          }}
        />
      ) : (
      <div className="h-screen w-screen flex overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
        {/* 统一可折叠单侧栏（桌面端 Claude / ChatGPT 级排版） */}
        <aside
          className={`shrink-0 flex flex-col overflow-hidden bg-[var(--bg-sidebar)] sidebar-motion ${
            sidebarOpen ? 'w-[256px] hairline-r opacity-100' : 'w-0 border-r-0 opacity-0 pointer-events-none'
          }`}
        >
          <div className="w-[256px] h-full flex flex-col">
            {/* 品牌与收起开关 */}
            <div className="h-12 shrink-0 px-3.5 flex items-center justify-between">
              <button
                type="button"
                onClick={handleNewChat}
                className="flex items-center gap-2 text-[14.5px] font-semibold tracking-tight text-[var(--ink-primary)] cursor-pointer hover:opacity-80 transition"
              >
                <span className="w-6 h-6 rounded-md bg-[var(--ink-primary)] text-[var(--bg-surface)] flex items-center justify-center shrink-0">
                  <Layers className="w-3.5 h-3.5" />
                </span>
                <span>Shoken</span>
              </button>

              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] btn-press cursor-pointer"
                title={bi('收起侧边栏', 'Collapse sidebar')}
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>

            {/* 幂等新建对话按钮 */}
            <div className="px-3 pb-2">
              <button
                type="button"
                onClick={handleNewChat}
                className={`w-full py-2 px-3 rounded-xl text-[13px] font-medium flex items-center gap-2 border btn-press cursor-pointer ${
                  activeTab === 'workbench' && selectedSessionId === null
                    ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--ink-primary)] shadow-xs'
                    : 'bg-transparent border-[var(--border-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-surface)]/70'
                }`}
              >
                <MessageSquarePlus className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>{bi('新对话', 'New Chat')}</span>
              </button>
            </div>

            {/* 对话列表 + 可折叠已存档区 */}
            <div
              className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-1 space-y-4"
              onScroll={() => {
                if (sessionMenu) setSessionMenu(null);
              }}
            >
              {sessionGroups.length === 0 && archivedSessions.length === 0 ? (
                <div className="px-3 py-10 text-center text-[12px] text-[var(--ink-muted)]">
                  {bi('暂无历史对话', 'No conversations yet')}
                </div>
              ) : (
                <>
                  {sessionGroups.map((group) => (
                    <div key={group.label} className="space-y-0.5">
                      <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)]">
                        {group.label}
                      </div>
                      {group.items.map(renderSessionRow)}
                    </div>
                  ))}

                  {archivedSessions.length > 0 && (
                    <div className="pt-2 hairline-t space-y-0.5">
                      <button
                        type="button"
                        onClick={() => setShowArchived((v) => !v)}
                        className="w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between text-[11.5px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Archive className="w-3.5 h-3.5 opacity-75" />
                          <span>
                            {tf('已存档 ({count})', 'Archived ({count})', {
                              count: archivedSessions.length,
                            })}
                          </span>
                        </span>
                        <ChevronRight
                          className={`w-3.5 h-3.5 transition-transform duration-200 ${
                            showArchived ? 'rotate-90' : ''
                          }`}
                        />
                      </button>
                      <div className="accordion-grid" data-open={showArchived ? 'true' : 'false'}>
                        <div>
                          <div className="space-y-0.5 pt-0.5">
                            {archivedSessions.map(renderSessionRow)}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 底部克制工具栏：工具 / 设置 / 主题 */}
            <div className="p-2 hairline-t space-y-0.5">
              {(
                [
                  { id: 'mcp', zh: '工具、技能和权限', en: 'Tools, Skills & Policy', icon: Plug },
                  { id: 'settings', zh: '设置', en: 'Settings', icon: Settings },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`w-full px-2.5 py-2 rounded-xl text-[13px] flex items-center justify-between btn-press cursor-pointer ${
                      active
                        ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Icon className="w-4 h-4 opacity-80" />
                      <span>{bi(item.zh, item.en)}</span>
                    </span>
                  </button>
                );
              })}

              <div className="pt-1 mt-1 hairline-t flex items-center justify-between px-2 py-1">
                <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] truncate pr-2">
                  {health?.model || 'Shoken'}
                </span>
                <div className="flex items-center gap-0.5 shrink-0">
                  <a
                    href={GITHUB_REPO_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] btn-press cursor-pointer"
                    title={`GitHub · ${GITHUB_REPO_SLUG}`}
                    aria-label="GitHub"
                  >
                    <GitHubIcon className="w-3.5 h-3.5" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setTheme((t) => (t === 'paper' ? 'obsidian' : 'paper'))}
                    className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] btn-press cursor-pointer"
                    title={
                      theme === 'paper'
                        ? bi('深色外观', 'Dark Mode')
                        : bi('浅色外观', 'Light Mode')
                    }
                  >
                    {theme === 'paper' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </aside>

        {/* 主视图区（切换标签带平滑非线性淡入） */}
        <main className="flex-1 min-w-0 overflow-hidden bg-[var(--bg-canvas)] flex flex-col">
          {activeTab === 'workbench' && (
            <div key="tab-workbench" className="flex-1 min-h-0 flex flex-col animate-view-in">
              <WorkbenchPage
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                selectedSessionId={selectedSessionId}
                selectedSessionTitle={selectedSessionTitle}
                onSelectSession={handleSelectSession}
                onSessionsMutated={refreshSessions}
                onOpenDiff={handleOpenDiff}
                onRefreshHealth={refreshHealth}
                onOpenSettingsSection={handleOpenSettingsSection}
                profileVersion={profileVersion}
                theme={theme}
                activeView={activeTab}
              />
            </div>
          )}
          {activeTab === 'mcp' && (
            <div key="tab-mcp" className="flex-1 min-h-0 flex flex-col animate-view-in">
              <McpPolicyPage
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                onRefreshHealth={refreshHealth}
              />
            </div>
          )}
          {activeTab === 'settings' && (
            <div key="tab-settings" className="flex-1 min-h-0 flex flex-col animate-view-in">
              <SettingsPage
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                theme={theme}
                onThemeChange={setTheme}
                onRefreshHealth={refreshHealth}
                onUiLanguageChange={setUiLanguage}
                shortcut={settingsShortcut}
                onConsumeShortcut={() => setSettingsShortcut(null)}
                onRestartOnboarding={handleRestartOnboarding}
                onProfileChanged={() => setProfileVersion((v) => v + 1)}
                initialDiffPair={diffPair}
              />
            </div>
          )}
        </main>

        {/* 悬浮会话更多操作菜单（fixed 定位避免被侧边栏裁剪） */}
        {sessionMenu && (
          <div
            ref={menuRef}
            style={{ top: sessionMenu.top, left: sessionMenu.left }}
            className="fixed z-50 w-[152px] popover-surface rounded-xl p-1.5 space-y-0.5 animate-popover-in"
          >
            <button
              type="button"
              onClick={() => handleStartRename(sessionMenu.session)}
              className="w-full px-2.5 py-1.5 rounded-lg text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
              <span>{bi('重命名', 'Rename')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleToggleArchive(sessionMenu.session)}
              className="w-full px-2.5 py-1.5 rounded-lg text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
            >
              {sessionMenu.session.archived ? (
                <>
                  <ArchiveRestore className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
                  <span>{bi('取消存档', 'Unarchive')}</span>
                </>
              ) : (
                <>
                  <Archive className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
                  <span>{bi('存档', 'Archive')}</span>
                </>
              )}
            </button>
            <div className="hairline-t my-1" />
            <button
              type="button"
              onClick={() => void handleDeleteSession(sessionMenu.session.id)}
              className="w-full px-2.5 py-1.5 rounded-lg text-left text-[12.5px] text-[var(--accent-danger)] hover:bg-[var(--accent-danger-soft)] flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{bi('删除', 'Delete')}</span>
            </button>
          </div>
        )}
      </div>
      )}
    </I18nProvider>
  );
};

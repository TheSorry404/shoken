import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  AtSign,
  Award,
  BookOpen,
  Box,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  FileDiff,
  FileText,
  GitBranch,
  GitCompare,
  Layers,
  LayoutList,
  ListChecks,
  Lock,
  PanelLeft,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { captureClientContext } from '../lib/client-context';
import { buildEventStreamUrl } from '../lib/connection';
import { useI18n } from '../lib/i18n';
import { pickTimeGreeting } from '../lib/greetings';
import { buildRunTimeline, extractRunContextDiagnostics, type TimelineBlock } from '../lib/timeline';
import {
  computeSessionFingerprint,
  getCachedSession,
  getCachedSessionSync,
  putCachedSession,
  type CachedSessionSnapshot,
} from '../lib/session-cache';
import type {
  ApprovalRecord,
  ExecutionMode,
  FindingRecord,
  LedgerKind,
  LlmWireExchange,
  PermissionMode,
  ResearchLedgerEntry,
  RunOptions,
  RunRecord,
  SavedProviderProfile,
  SettingsPayload,
  SkillRecord,
  SubagentRunRecord,
  TaskPlanSnapshot,
  TrajectoryStep,
} from '../lib/types';
import type { SettingsNavShortcut } from './SettingsPage';
import { LiveThoughtCard } from '../components/LiveThoughtCard';
import { MarkdownView } from '../components/MarkdownView';
import { ProviderLogo } from '../components/ProviderLogo';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { WireInspectorModal } from '../components/WireInspectorModal';

interface ThreadItem {
  run: RunRecord;
  steps: TrajectoryStep[];
  checkpoints: Array<{ stepIndex: number; createdAt: string }>;
  approvals: ApprovalRecord[];
  plan: TaskPlanSnapshot | null;
}

interface DraftFile {
  filename: string;
  file: File;
  sizeBytes: number;
  mimeType: string;
  previewUrl?: string;
}

function formatFileSizeShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function fileExtBadge(filename: string, mimeType?: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf' || mimeType === 'application/pdf') return 'PDF';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'].includes(ext) || mimeType?.startsWith('image/')) {
    return 'IMG';
  }
  if (['docx', 'pptx', 'xlsx', 'odt', 'epub'].includes(ext)) return ext.toUpperCase();
  if (['zip', 'gz', 'tar', 'jar', 'whl'].includes(ext)) return 'ZIP';
  if (ext && ext.length <= 5 && ext !== filename.toLowerCase()) return ext.toUpperCase();
  return 'FILE';
}

interface WorkbenchPageProps {
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  selectedSessionId: string | null;
  selectedSessionTitle?: string;
  onSelectSession: (id: string) => void;
  onSessionsMutated: () => void | Promise<void>;
  onOpenDiff: (runA: string, runB: string) => void;
  onRefreshHealth: () => void;
  onOpenSettingsSection: (shortcut: SettingsNavShortcut) => void;
  profileVersion?: number;
  theme?: 'paper' | 'obsidian';
  activeView?: string;
}

const PERMISSION_STORAGE_KEY = 'shoken-permission-mode';

function readSavedPermissionMode(): PermissionMode | null {
  try {
    const raw =
      localStorage.getItem(PERMISSION_STORAGE_KEY) ||
      localStorage.getItem('stratum-permission-mode');
    if (raw === 'read_only' || raw === 'ask' || raw === 'auto_safe' || raw === 'full_access') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeSavedPermissionMode(mode: PermissionMode): void {
  try {
    localStorage.setItem(PERMISSION_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export const WorkbenchPage: React.FC<WorkbenchPageProps> = ({
  sidebarOpen,
  onOpenSidebar,
  selectedSessionId,
  selectedSessionTitle,
  onSelectSession,
  onSessionsMutated,
  onOpenDiff,
  onRefreshHealth,
  onOpenSettingsSection,
  profileVersion = 0,
  theme = 'paper',
  activeView = 'workbench',
}) => {
  const { lang, bi, tf } = useI18n();
  const [greetingSeed, setGreetingSeed] = useState<number>(() => Math.floor(Math.random() * 10000));
  const [sessionTitle, setSessionTitle] = useState('');
  const [threadItems, setThreadItems] = useState<ThreadItem[]>([]);
  const [sessionLedger, setSessionLedger] = useState<ResearchLedgerEntry[]>([]);
  const [sessionFindings, setSessionFindings] = useState<FindingRecord[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  // Settings & profiles for composer quick switch
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [profiles, setProfiles] = useState<SavedProviderProfile[]>([]);

  // Composer state (draft-safe for idempotent New Chat!)
  const [prompt, setPrompt] = useState('');
  const [draftFiles, setDraftFiles] = useState<DraftFile[]>([]);
  const [enableRag, setEnableRag] = useState(true);
  const [enableMemory, setEnableMemory] = useState(true);
  const [enableSkills, setEnableSkills] = useState(true);
  const [availableSkills, setAvailableSkills] = useState<SkillRecord[]>([]);
  const [pinnedSkills, setPinnedSkills] = useState<SkillRecord[]>([]);
  const [skillMenuSearch, setSkillMenuSearch] = useState('');
  const [skillPickerHighlight, setSkillPickerHighlight] = useState(0);
  const [sessionSubagents, setSessionSubagents] = useState<SubagentRunRecord[]>([]);
  const [showSpawnSubagent, setShowSpawnSubagent] = useState(false);
  const [subagentPrompt, setSubagentPrompt] = useState('');
  const [spawningSubagent, setSpawningSubagent] = useState(false);
  const [expandedSubagentDiff, setExpandedSubagentDiff] = useState<Record<string, boolean>>({});
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('auto');
  const [permissionMode, setPermissionModeState] = useState<PermissionMode>(
    () => readSavedPermissionMode() ?? 'ask'
  );
  const setPermissionMode = (next: PermissionMode) => {
    writeSavedPermissionMode(next);
    setPermissionModeState(next);
  };
  const [showFullAccessWarn, setShowFullAccessWarn] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [handoffing, setHandoffing] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [draggingOverComposer, setDraggingOverComposer] = useState(false);
  const [copiedRunId, setCopiedRunId] = useState<string | null>(null);

  // Real-time token, reasoning & tool-call streaming state
  const [liveStreamByRun, setLiveStreamByRun] = useState<
    Record<
      string,
      {
        content: string;
        thought: string;
        turn: number;
        seq?: number;
        toolCalls?: Array<{ index: number; id: string; name: string; argBytes: number }>;
      }
    >
  >({});
  const [ephemeralRepliesByRun, setEphemeralRepliesByRun] = useState<
    Record<string, Array<{ id: string; content: string; beforeStepIndex: number }>>
  >({});
  const [wireByRun, setWireByRun] = useState<Record<string, LlmWireExchange[]>>({});
  const [toolDisplayNames, setToolDisplayNames] = useState<Record<string, string>>({});
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [liveThoughtOpen, setLiveThoughtOpen] = useState<Record<string, boolean>>({});

  // Popovers
  const [openMenu, setOpenMenu] = useState<'plus' | 'skills' | 'model' | 'perm' | null>(null);

  // Slide-over right utility drawer (closed by default)
  const [showRightPane, setShowRightPane] = useState<boolean>(false);
  const [rightTab, setRightTab] = useState<'board' | 'findings' | 'telemetry'>('board');
  const [telemetrySub, setTelemetrySub] = useState<'context' | 'rag' | 'memory' | 'checkpoints'>('context');
  const [highlightedCitation, setHighlightedCitation] = useState<number | null>(null);
  const [showWireMessages, setShowWireMessages] = useState<boolean>(false);

  // Trace expansion
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});

  // HITL approval drafts
  const [approvalJsonDraft, setApprovalJsonDraft] = useState<Record<string, string>>({});
  const [approvalNote, setApprovalNote] = useState<Record<string, string>>({});

  // Progress board quick add form
  const [showAddLedger, setShowAddLedger] = useState(false);
  const [ledgerKind, setLedgerKind] = useState<LedgerKind>('experiment');
  const [ledgerKey, setLedgerKey] = useState('');
  const [ledgerTitle, setLedgerTitle] = useState('');
  const [ledgerSummary, setLedgerSummary] = useState('');

  // Checkpoint fork modal
  const [forkTarget, setForkTarget] = useState<{ run: RunRecord; stepIndex: number } | null>(null);
  const [wireModalRunId, setWireModalRunId] = useState<string | null | undefined>(undefined);
  const [forkNote, setForkNote] = useState('');
  const [forkObservation, setForkObservation] = useState('');
  const [forkEnableRag, setForkEnableRag] = useState(true);
  const [forkEnableMemory, setForkEnableMemory] = useState(true);
  const [forkStrictPolicy, setForkStrictPolicy] = useState(true);

  const eventSourceRef = useRef<EventSource | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const lastMainScrollTopRef = useRef<number>(0);
  const loadSeqRef = useRef<number>(0);
  const renderedFingerprintRef = useRef<Record<string, string>>({});
  const wireLoadedKeyRef = useRef<string | null>(null);
  const pendingScrollSessionRef = useRef<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Auto-grow composer textarea smoothly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [prompt]);

  const stepBadge = (kind: TrajectoryStep['kind']): { color: string; label: string } => {
    switch (kind) {
      case 'rag_retrieval':
        return { color: 'var(--accent-rag)', label: bi('检索', 'RAG') };
      case 'memory_gate':
        return { color: 'var(--accent-ok)', label: bi('记忆', 'Memory') };
      case 'skill_activation':
        return { color: 'var(--accent-primary)', label: bi('技能', 'Skill') };
      case 'tool_call':
        return { color: 'var(--accent-signal)', label: bi('调用', 'Call') };
      case 'tool_result':
        return { color: 'var(--ink-secondary)', label: bi('返回', 'Output') };
      case 'policy_gate':
        return { color: 'var(--accent-warn)', label: bi('策略', 'Policy') };
      case 'approval':
        return { color: 'var(--accent-warn)', label: bi('审批', 'Approval') };
      case 'compaction':
        return { color: 'var(--accent-rag)', label: bi('压缩', 'Compact') };
      case 'thought':
        return { color: 'var(--ink-muted)', label: bi('思考', 'Think') };
      case 'plan':
        return { color: 'var(--accent-primary)', label: bi('计划', 'Plan') };
      case 'error':
        return { color: 'var(--accent-danger)', label: bi('错误', 'Error') };
      default:
        return { color: 'var(--ink-muted)', label: kind };
    }
  };

  const loadSettings = async () => {
    try {
      const [res, mcpRes, skillRes] = await Promise.all([
        api.getSettings(),
        api.listMcpServers().catch(() => ({ servers: [] })),
        api.listSkills(lang).catch(() => ({ skills: [] as SkillRecord[] })),
      ]);
      setSettings(res.settings);
      setProfiles(res.profiles);
      setAvailableSkills(skillRes.skills.filter((s) => s.enabled && s.securityStatus !== 'quarantined'));
      const nameMap: Record<string, string> = {};
      for (const s of mcpRes.servers) {
        for (const t of s.tools) {
          nameMap[t.qualifiedName] = t.displayName || t.name;
          nameMap[t.name] = t.displayName || t.name;
        }
      }
      setToolDisplayNames(nameMap);
      // Only initialize permission mode from server default when user has not explicitly persisted a mode
      if (readSavedPermissionMode() === null) {
        setPermissionModeState(res.settings.strictPolicy ? 'ask' : 'auto_safe');
      }
    } catch {
      // ignore
    }
  };

  const applySessionSnapshot = (snap: CachedSessionSnapshot) => {
    setSessionTitle(snap.sessionTitle);
    setThreadItems(snap.items);
    setSessionLedger(snap.ledger);
    setSessionFindings(snap.findings);
    setSessionSubagents(snap.subagents);
    if (snap.items.length > 0) {
      const last = snap.items[snap.items.length - 1]!;
      setActiveRunId((prev) =>
        prev && snap.items.some((i) => i.run.id === prev) ? prev : last.run.id
      );
      for (const item of snap.items) {
        for (const apr of item.approvals) {
          if (apr.status === 'pending') {
            setApprovalJsonDraft((prev) =>
              prev[apr.id] ? prev : { ...prev, [apr.id]: JSON.stringify(apr.args, null, 2) }
            );
          }
        }
      }
    } else {
      setActiveRunId(null);
    }
  };

  const loadThread = async (sessionId: string | null, opts?: { revalidateOnly?: boolean }) => {
    const reqSeq = ++loadSeqRef.current;
    if (!sessionId) {
      setSessionTitle('');
      setThreadItems([]);
      setSessionLedger([]);
      setSessionFindings([]);
      setSessionSubagents([]);
      setWireByRun({});
      wireLoadedKeyRef.current = null;
      setActiveRunId(null);
      return;
    }

    let paintedFromCache = false;
    if (!opts?.revalidateOnly) {
      // Clear stale wire cache from previous session (wire payloads are now lazy-loaded on demand)
      setWireByRun({});
      wireLoadedKeyRef.current = null;

      // L1: 0ms synchronous in-memory hit for instant switching between sessions
      const memSnap = getCachedSessionSync(sessionId);
      if (memSnap) {
        applySessionSnapshot(memSnap);
        renderedFingerprintRef.current[sessionId] = memSnap.fingerprint;
        paintedFromCache = true;
      } else {
        // L2: Fast IndexedDB hit (~5-15ms even for multi-MB long conversations)
        const idbSnap = await getCachedSession(sessionId);
        if (reqSeq !== loadSeqRef.current) return;
        if (idbSnap) {
          applySessionSnapshot(idbSnap);
          renderedFingerprintRef.current[sessionId] = idbSnap.fingerprint;
          paintedFromCache = true;
        }
      }
    }

    // Background Stale-While-Revalidate fetch (decoupled from heavy 50MB /wire payloads!)
    try {
      const [res, subRes] = await Promise.all([
        api.getSessionThread(sessionId),
        api.listSubagents(sessionId).catch(() => ({ subagents: [] as SubagentRunRecord[] })),
      ]);
      if (reqSeq !== loadSeqRef.current) return;

      const ledger = res.ledger ?? [];
      const findings = res.findings ?? [];
      const subagents = subRes.subagents ?? [];
      const fingerprint = computeSessionFingerprint({
        sessionTitle: res.session.title,
        sessionUpdatedAt: res.session.updatedAt,
        items: res.items,
        ledger,
        findings,
        subagents,
      });

      const freshSnap: CachedSessionSnapshot = {
        sessionId,
        sessionTitle: res.session.title,
        sessionUpdatedAt: res.session.updatedAt,
        items: res.items,
        ledger,
        findings,
        subagents,
        fingerprint,
        cachedAt: Date.now(),
      };
      void putCachedSession(freshSnap);

      // Only mutate React state if server data actually changed vs painted cache
      if (!paintedFromCache || renderedFingerprintRef.current[sessionId] !== fingerprint) {
        applySessionSnapshot(freshSnap);
        renderedFingerprintRef.current[sessionId] = fingerprint;
      }
    } catch {
      if (reqSeq !== loadSeqRef.current) return;
      if (!paintedFromCache && !opts?.revalidateOnly) {
        setThreadItems([]);
        setSessionLedger([]);
        setSessionFindings([]);
      }
    }
  };

  useEffect(() => {
    loadSettings();
  }, [profileVersion, lang]);

  useEffect(() => {
    if (selectedSessionId) {
      pendingScrollSessionRef.current = selectedSessionId;
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
    } else {
      pendingScrollSessionRef.current = null;
    }
    loadThread(selectedSessionId);
    if (selectedSessionId === null) {
      setGreetingSeed(Math.floor(Math.random() * 10000));
    }
  }, [selectedSessionId]);

  const streamingRunId = useMemo(() => {
    const live = [...threadItems]
      .reverse()
      .find((i) => i.run.status === 'running' || i.run.status === 'awaiting_approval');
    return live?.run.id ?? null;
  }, [threadItems]);

  useEffect(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (!streamingRunId || !selectedSessionId) return;

    const es = new EventSource(buildEventStreamUrl(`/api/runs/${encodeURIComponent(streamingRunId)}/stream`));
    eventSourceRef.current = es;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshNow = () => {
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      void loadThread(selectedSessionId, { revalidateOnly: true });
      onRefreshHealth();
    };
    // Coalesce bursty step/budget/plan SSE events to avoid redundant thread fetches
    const refresh = () => {
      if (refreshTimer !== null) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void loadThread(selectedSessionId, { revalidateOnly: true });
        onRefreshHealth();
      }, 160);
    };

    const clearLive = () => {
      setLiveStreamByRun((prev) => {
        if (!(streamingRunId in prev)) return prev;
        const next = { ...prev };
        delete next[streamingRunId];
        return next;
      });
    };

    let snapshotCount = 0;
    es.addEventListener('snapshot', (ev) => {
      try {
        const snap = JSON.parse((ev as MessageEvent).data) as {
          liveStream?: {
            content: string;
            thought: string;
            turn: number;
            seq?: number;
            toolCalls?: Array<{ index: number; id: string; name: string; argBytes: number }>;
          } | null;
        };
        snapshotCount += 1;
        if (
          snap.liveStream &&
          (snap.liveStream.content ||
            snap.liveStream.thought ||
            (snap.liveStream.toolCalls && snap.liveStream.toolCalls.length > 0))
        ) {
          setLiveStreamByRun((prev) => ({ ...prev, [streamingRunId]: snap.liveStream! }));
        } else if (snapshotCount > 1) {
          clearLive();
        }
        // On SSE auto-reconnect, reconcile any steps/status missed while disconnected
        if (snapshotCount > 1) {
          refresh();
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener('token.delta', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          payload?: { turn?: number; delta?: string; accumulated?: string; seq?: number };
        };
        const p = parsed.payload;
        if (!p) return;
        setLiveStreamByRun((prev) => {
          const prevCur = prev[streamingRunId];
          const nextTurn = p.turn ?? prevCur?.turn ?? 0;
          const sameTurn = prevCur !== undefined && prevCur.turn === nextTurn;
          const cur = sameTurn
            ? prevCur
            : { content: '', thought: '', turn: nextTurn, seq: undefined, toolCalls: [] };
          if (sameTurn && typeof p.seq === 'number' && typeof cur.seq === 'number' && p.seq <= cur.seq) {
            return prev;
          }
          return {
            ...prev,
            [streamingRunId]: {
              ...cur,
              content: typeof p.accumulated === 'string' ? p.accumulated : cur.content + (p.delta ?? ''),
              turn: nextTurn,
              seq: typeof p.seq === 'number' ? p.seq : cur.seq,
            },
          };
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener('thought.delta', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          payload?: { turn?: number; delta?: string; accumulated?: string; seq?: number };
        };
        const p = parsed.payload;
        if (!p) return;
        setLiveStreamByRun((prev) => {
          const prevCur = prev[streamingRunId];
          const nextTurn = p.turn ?? prevCur?.turn ?? 0;
          const sameTurn = prevCur !== undefined && prevCur.turn === nextTurn;
          const cur = sameTurn
            ? prevCur
            : { content: '', thought: '', turn: nextTurn, seq: undefined, toolCalls: [] };
          if (sameTurn && typeof p.seq === 'number' && typeof cur.seq === 'number' && p.seq <= cur.seq) {
            return prev;
          }
          return {
            ...prev,
            [streamingRunId]: {
              ...cur,
              thought: typeof p.accumulated === 'string' ? p.accumulated : cur.thought + (p.delta ?? ''),
              turn: nextTurn,
              seq: typeof p.seq === 'number' ? p.seq : cur.seq,
            },
          };
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener('tool.delta', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          payload?: {
            turn?: number;
            seq?: number;
            toolCalls?: Array<{ index: number; id: string; name: string; argBytes: number }>;
          };
        };
        const p = parsed.payload;
        if (!p || !Array.isArray(p.toolCalls)) return;
        setLiveStreamByRun((prev) => {
          const prevCur = prev[streamingRunId];
          const nextTurn = p.turn ?? prevCur?.turn ?? 0;
          const sameTurn = prevCur !== undefined && prevCur.turn === nextTurn;
          const cur = sameTurn
            ? prevCur
            : { content: '', thought: '', turn: nextTurn, seq: undefined, toolCalls: [] };
          if (sameTurn && typeof p.seq === 'number' && typeof cur.seq === 'number' && p.seq <= cur.seq) {
            return prev;
          }
          return {
            ...prev,
            [streamingRunId]: {
              ...cur,
              turn: nextTurn,
              seq: typeof p.seq === 'number' ? p.seq : cur.seq,
              toolCalls: p.toolCalls,
            },
          };
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener('step.added', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as {
          payload?: { kind?: string; stepIndex?: number };
        };
        if (parsed.payload?.kind === 'tool_call') {
          // Preserve any streamed mid-turn assistant update before transitioning to tool execution
          setLiveStreamByRun((prev) => {
            const cur = prev[streamingRunId];
            if (cur?.content?.trim()) {
              const savedContent = cur.content.trim();
              const beforeIdx = parsed.payload?.stepIndex ?? 999999;
              setEphemeralRepliesByRun((ePrev) => {
                const list = ePrev[streamingRunId] ?? [];
                if (list.some((x) => x.content === savedContent)) return ePrev;
                return {
                  ...ePrev,
                  [streamingRunId]: [
                    ...list,
                    { id: `eph_${Date.now()}_${list.length}`, content: savedContent, beforeStepIndex: beforeIdx },
                  ],
                };
              });
            }
            if (!(streamingRunId in prev)) return prev;
            const next = { ...prev };
            delete next[streamingRunId];
            return next;
          });
        } else if (parsed.payload?.kind === 'answer') {
          clearLive();
        }
      } catch {
        // ignore
      }
      refresh();
    });
    es.addEventListener('rag.retrieved', refresh);
    es.addEventListener('memory.gated', refresh);
    es.addEventListener('approval.requested', () => {
      clearLive();
      refreshNow();
    });
    es.addEventListener('approval.resolved', refreshNow);
    es.addEventListener('budget.updated', refresh);
    es.addEventListener('plan.updated', refresh);
    es.addEventListener('ledger.updated', refresh);
    es.addEventListener('proceedings.updated', refresh);
    es.addEventListener('session.titled', () => {
      refresh();
      onSessionsMutated();
    });
    es.addEventListener('run.completed', () => {
      clearLive();
      setEphemeralRepliesByRun((prev) => {
        if (!(streamingRunId in prev)) return prev;
        const next = { ...prev };
        delete next[streamingRunId];
        return next;
      });
      refreshNow();
      onSessionsMutated();
      setTimeout(() => {
        void loadThread(selectedSessionId, { revalidateOnly: true });
        onSessionsMutated();
      }, 900);
      es.close();
    });
    es.addEventListener('run.failed', () => {
      clearLive();
      refreshNow();
      es.close();
    });
    es.addEventListener('run.cancelled', () => {
      clearLive();
      refreshNow();
      es.close();
    });

    return () => {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      es.close();
    };
  }, [streamingRunId, selectedSessionId]);

  // Jump cleanly to the very bottom whenever opening any session (completed, failed, or running)
  useLayoutEffect(() => {
    if (!selectedSessionId || pendingScrollSessionRef.current !== selectedSessionId) return;
    if (threadItems.length === 0) return;
    if (threadItems[0]?.run.sessionId !== selectedSessionId) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    const snapBottom = () => {
      container.scrollTop = container.scrollHeight;
      lastMainScrollTopRef.current = container.scrollTop;
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
    };
    snapBottom();
    pendingScrollSessionRef.current = null;
    // Follow-up frame snap handles KaTeX / Mermaid / image height settlement cleanly
    const rafId = requestAnimationFrame(snapBottom);
    return () => cancelAnimationFrame(rafId);
  }, [selectedSessionId, threadItems]);

  // Smart burst-proof sticky auto-scroll during token streaming
  useLayoutEffect(() => {
    if (!streamingRunId || !isNearBottomRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
    lastMainScrollTopRef.current = container.scrollTop;
  }, [liveStreamByRun, threadItems.length, streamingRunId]);

  const handleThreadScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (el.scrollTop < lastMainScrollTopRef.current - 6 && distFromBottom > 96) {
      isNearBottomRef.current = false;
      setShowScrollBottom(distFromBottom > 180);
    } else if (distFromBottom < 96) {
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
    } else if (!isNearBottomRef.current) {
      setShowScrollBottom(distFromBottom > 180);
    }
    lastMainScrollTopRef.current = el.scrollTop;
  };

  const scrollToBottomSmooth = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const activeItem = useMemo(() => {
    if (threadItems.length === 0) return null;
    return threadItems.find((i) => i.run.id === activeRunId) ?? threadItems[threadItems.length - 1]!;
  }, [threadItems, activeRunId]);

  // Lazy-load heavy /wire payloads ONLY when user opens the Telemetry Context inspector
  useEffect(() => {
    if (!selectedSessionId || !showRightPane || rightTab !== 'telemetry' || telemetrySub !== 'context') {
      return;
    }
    const loadKey = `${selectedSessionId}:${activeItem?.run.id ?? ''}:${activeItem?.run.stepCount ?? 0}`;
    if (wireLoadedKeyRef.current === loadKey) return;
    let cancelled = false;
    api
      .listSessionWire(selectedSessionId)
      .then((wireRes) => {
        if (cancelled) return;
        const groupedWire: Record<string, LlmWireExchange[]> = {};
        for (const ex of wireRes.exchanges) {
          if (!groupedWire[ex.runId]) groupedWire[ex.runId] = [];
          groupedWire[ex.runId]!.push(ex);
        }
        setWireByRun(groupedWire);
        wireLoadedKeyRef.current = loadKey;
      })
      .catch(() => {
        // ignore lazy wire errors
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, showRightPane, rightTab, telemetrySub, activeItem?.run.id, activeItem?.run.stepCount]);

  // Memoize timeline construction per run so live token streaming never re-merges 1000+ steps
  const timelinesByRun = useMemo(() => {
    const map: Record<string, TimelineBlock[]> = {};
    for (const item of threadItems) {
      map[item.run.id] = buildRunTimeline({
        runId: item.run.id,
        steps: item.steps,
        finalOutput: item.run.finalOutput,
        wireExchanges: wireByRun[item.run.id],
        ephemeralReplies: ephemeralRepliesByRun[item.run.id],
        toolDisplayNames,
        lang,
      });
    }
    return map;
  }, [threadItems, wireByRun, ephemeralRepliesByRun, toolDisplayNames, lang]);

  const activeContextDiag = useMemo(() => {
    if (!activeItem) return null;
    return extractRunContextDiagnostics(
      activeItem.steps,
      activeItem.run.contextBudget,
      wireByRun[activeItem.run.id] ?? [],
      lang
    );
  }, [activeItem, wireByRun, lang]);

  const latestPlan = useMemo(() => {
    for (let i = threadItems.length - 1; i >= 0; i--) {
      if (threadItems[i]!.plan) return threadItems[i]!.plan;
    }
    return null;
  }, [threadItems]);

  const attachedFiles = useMemo(
    () => sessionLedger.filter((e) => e.kind === 'uploaded_file'),
    [sessionLedger]
  );

  // Support ALL file types via binary multipart upload (PDF, Office, images, notebooks, archives, code, binaries up to 25MB)
  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0 || uploadingFiles) return;
    setUploadingFiles(true);
    setUploadError(null);
    const MAX_BYTES = 25 * 1024 * 1024;
    try {
      const validFiles: DraftFile[] = [];
      const rejected: string[] = [];
      for (const f of files) {
        if (f.size === 0) continue;
        if (f.size > MAX_BYTES) {
          rejected.push(`${f.name} (>25MB)`);
          continue;
        }
        const mimeType = f.type || 'application/octet-stream';
        const previewUrl =
          mimeType.startsWith('image/') && f.size <= 4 * 1024 * 1024
            ? URL.createObjectURL(f)
            : undefined;
        validFiles.push({
          filename: f.name,
          file: f,
          sizeBytes: f.size,
          mimeType,
          previewUrl,
        });
      }
      if (rejected.length > 0) {
        setUploadError(
          tf('部分文件超过 25 MB 上限已跳过：{files}', 'Skipped files over 25 MB limit: {files}', {
            files: rejected.join(', '),
          })
        );
      }
      if (validFiles.length === 0) return;

      if (!selectedSessionId) {
        setDraftFiles((prev) => {
          const seen = new Set(prev.map((p) => p.filename));
          return [...prev, ...validFiles.filter((x) => !seen.has(x.filename))];
        });
      } else {
        await api.uploadSessionFiles(
          selectedSessionId,
          validFiles.map((v) => v.file)
        );
        for (const v of validFiles) {
          if (v.previewUrl) URL.revokeObjectURL(v.previewUrl);
        }
        await loadThread(selectedSessionId);
        onRefreshHealth();
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : bi('文件上传解析失败', 'File upload failed'));
    } finally {
      setUploadingFiles(false);
      setOpenMenu(null);
    }
  };

  const handleSend = async (customPrompt?: string) => {
    const text = (customPrompt ?? prompt).trim();
    if (!text || submitting) return;
    setSubmitting(true);
    setUploadError(null);
    setOpenMenu(null);
    try {
      let targetSession = selectedSessionId;
      if (!targetSession && draftFiles.length > 0) {
        const created = await api.createSession(text.slice(0, 48));
        targetSession = created.session.id;
        await api.uploadSessionFiles(
          targetSession,
          draftFiles.map((d) => d.file)
        );
        for (const d of draftFiles) {
          if (d.previewUrl) URL.revokeObjectURL(d.previewUrl);
        }
        setDraftFiles([]);
      }

      const options: Partial<RunOptions> = {
        enableRag,
        enableMemory,
        enableSkills,
        forcedSkills: pinnedSkills.length > 0 ? pinnedSkills.map((s) => s.name) : undefined,
        strictPolicy: permissionMode !== 'full_access',
        executionMode,
        permissionMode,
      };
      const clientContext =
        settings?.shareBrowserContext !== false
          ? captureClientContext({
              theme,
              activeView,
              activeSessionId: targetSession,
              permissionMode,
              executionMode,
            })
          : undefined;
      const res = await api.createRun({
        sessionId: targetSession ?? undefined,
        prompt: text,
        options,
        clientContext,
      });
      setPrompt('');
      setPinnedSkills([]);
      const createdSid = res.run.sessionId;
      onSelectSession(createdSid);
      setActiveRunId(res.run.id);
      if (executionMode === 'findings_first') {
        setShowRightPane(true);
        setRightTab('findings');
      }
      await onSessionsMutated();
      await loadThread(createdSid);
      onRefreshHealth();
      setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 80);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSwitchProfile = async (p: SavedProviderProfile) => {
    setOpenMenu(null);
    const res = await api.saveProviderProfile(p.id, {
      name: p.name,
      protocol: p.protocol,
      apiBase: p.apiBase,
      apiKey: p.apiKey,
      model: p.model,
      temperature: p.temperature ?? undefined,
      maxContextTokens: p.maxContextTokens ?? undefined,
      defaultMaxSteps: p.defaultMaxSteps ?? undefined,
      custom: p.custom,
      activate: true,
    });
    setSettings(res.settings);
    setProfiles(res.profiles);
    onRefreshHealth();
  };

  const handleContextHandoff = async () => {
    if (!selectedSessionId || handoffing || threadItems.length === 0) return;
    setHandoffing(true);
    try {
      const res = await api.handoffSession(selectedSessionId);
      await onSessionsMutated();
      onSelectSession(res.newSession.id);
      await loadThread(res.newSession.id);
      onRefreshHealth();
    } finally {
      setHandoffing(false);
    }
  };

  const handleCancelActiveRun = async () => {
    if (!streamingRunId) return;
    try {
      await api.cancelRun(streamingRunId);
      setLiveStreamByRun((prev) => {
        if (!(streamingRunId in prev)) return prev;
        const next = { ...prev };
        delete next[streamingRunId];
        return next;
      });
      await loadThread(selectedSessionId);
      onRefreshHealth();
    } catch {
      // ignore
    }
  };

  const handleResolveApproval = async (apr: ApprovalRecord, approved: boolean) => {
    let editedArgs: Record<string, unknown> | undefined;
    if (approved && approvalJsonDraft[apr.id]) {
      try {
        editedArgs = JSON.parse(approvalJsonDraft[apr.id]!);
      } catch {
        alert(bi('参数必须为合法 JSON', 'Arguments must be valid JSON'));
        return;
      }
    }
    await api.resolveApproval(apr.id, {
      approved,
      editedArgs,
      note: approvalNote[apr.id] || undefined,
    });
    await loadThread(selectedSessionId);
    onRefreshHealth();
  };

  const handleAddLedgerItem = async () => {
    if (!selectedSessionId || !ledgerKey.trim() || !ledgerTitle.trim() || !ledgerSummary.trim()) return;
    await api.upsertSessionLedger(selectedSessionId, {
      kind: ledgerKind,
      key: ledgerKey.trim(),
      title: ledgerTitle.trim(),
      summary: ledgerSummary.trim(),
      status: ledgerKind === 'negative_result' ? 'failed' : 'active',
      pinned: true,
    });
    setLedgerKey('');
    setLedgerTitle('');
    setLedgerSummary('');
    setShowAddLedger(false);
    await loadThread(selectedSessionId);
  };

  const handleDeleteLedger = async (entryId: string) => {
    if (!selectedSessionId) return;
    await api.deleteSessionLedger(selectedSessionId, entryId);
    await loadThread(selectedSessionId);
  };

  const handleSpawnSubagent = async () => {
    if (!selectedSessionId || !subagentPrompt.trim() || spawningSubagent) return;
    setSpawningSubagent(true);
    try {
      const res = await api.spawnSubagent({
        sessionId: selectedSessionId,
        parentRunId: activeRunId,
        prompt: subagentPrompt.trim(),
      });
      setSubagentPrompt('');
      setShowSpawnSubagent(false);
      setExpandedSubagentDiff((prev) => ({ ...prev, [res.subagent.id]: true }));
      await loadThread(selectedSessionId);
    } finally {
      setSpawningSubagent(false);
    }
  };

  const handleApplySubagent = async (id: string) => {
    await api.applySubagent(id);
    if (selectedSessionId) await loadThread(selectedSessionId);
  };

  const handleDiscardSubagent = async (id: string) => {
    await api.discardSubagent(id);
    if (selectedSessionId) await loadThread(selectedSessionId);
  };

  const openForkModal = (run: RunRecord, stepIndex: number) => {
    setForkTarget({ run, stepIndex });
    setForkNote(tf('从第 {step} 步分叉', 'Fork @ step {step}', { step: stepIndex }));
    setForkObservation('');
    setForkEnableRag(run.options.enableRag);
    setForkEnableMemory(run.options.enableMemory);
    setForkStrictPolicy(run.options.strictPolicy);
  };

  const handleExecuteFork = async () => {
    if (!forkTarget) return;
    const res = await api.forkRun(forkTarget.run.id, {
      stepIndex: forkTarget.stepIndex,
      forkNote: forkNote.trim() || undefined,
      injectedObservation: forkObservation.trim() || undefined,
      optionsOverride: {
        enableRag: forkEnableRag,
        enableMemory: forkEnableMemory,
        strictPolicy: forkStrictPolicy,
      },
    });
    setForkTarget(null);
    setActiveRunId(res.run.id);
    await loadThread(res.run.sessionId);
    await onSessionsMutated();
    onRefreshHealth();
    setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 80);
  };

  const handleCopyMarkdown = async (runId: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => null);
    setCopiedRunId(runId);
    setTimeout(() => setCopiedRunId(null), 1500);
  };

  const selectPermissionMode = (mode: PermissionMode) => {
    setOpenMenu(null);
    if (mode === 'full_access' && permissionMode !== 'full_access') {
      setShowFullAccessWarn(true);
      return;
    }
    setPermissionMode(mode);
  };

  const permUi = (() => {
    switch (permissionMode) {
      case 'read_only':
        return { label: bi('仅只读', 'Read-Only'), Icon: Lock, danger: false };
      case 'auto_safe':
        return { label: bi('智能自动', 'Auto Safe'), Icon: Sparkles, danger: false };
      case 'full_access':
        return { label: bi('完全权限', 'Full Access'), Icon: AlertTriangle, danger: true };
      default:
        return { label: bi('人工审批', 'Ask'), Icon: ShieldCheck, danger: false };
    }
  })();

  const modeLabel = (m: ExecutionMode) => {
    switch (m) {
      case 'plan_execute':
        return bi('规划执行', 'Plan & Execute');
      case 'findings_first':
        return bi('双盲审稿', 'Findings-First');
      case 'react':
        return bi('快速响应', 'Fast');
      default:
        return bi('自动调度', 'Auto');
    }
  };

  const tierStyle = (tier: FindingRecord['tier']) => {
    switch (tier) {
      case 'main':
        return { label: bi('主线档', 'Main'), bg: 'var(--accent-ok-soft)', color: 'var(--accent-ok)' };
      case 'findings':
        return { label: 'Findings', bg: 'var(--accent-primary-soft)', color: 'var(--accent-primary)' };
      case 'revise':
        return { label: bi('返修', 'Revise'), bg: 'var(--accent-warn-soft)', color: 'var(--accent-warn)' };
      case 'negative':
        return { label: bi('负面经验', 'Negative'), bg: 'var(--accent-danger-soft)', color: 'var(--accent-danger)' };
      default:
        return { label: bi('拒稿', 'Reject'), bg: 'var(--bg-recessed)', color: 'var(--ink-muted)' };
    }
  };

  const ledgerKindLabel = (k: LedgerKind) => {
    switch (k) {
      case 'uploaded_file':
        return bi('附件', 'File');
      case 'experiment':
        return bi('实验', 'Metric');
      case 'method':
        return bi('决策', 'Decision');
      case 'reviewer_point':
        return bi('待办', 'Action');
      case 'negative_result':
        return bi('避坑', 'Avoid');
    }
  };

  const homeGreeting = useMemo(
    () =>
      pickTimeGreeting({
        lang,
        userName: settings?.userName,
        seed: greetingSeed,
      }),
    [lang, settings?.userName, greetingSeed]
  );

  const isEmptyDraft = selectedSessionId === null || threadItems.length === 0;
  const activeSandboxCount = sessionSubagents.filter((s) => s.status === 'completed').length;
  const boardBadgeCount = sessionLedger.length + sessionFindings.length + (latestPlan ? 1 : 0) + activeSandboxCount;

  const pinnedSkillSet = useMemo(() => new Set(pinnedSkills.map((s) => s.name)), [pinnedSkills]);

  const inlineSkillTrigger = useMemo(() => {
    const m = /(?:^|\s)([/@])([^\s/@]*)$/.exec(prompt);
    if (!m) return null;
    return {
      symbol: m[1] as '/' | '@',
      query: (m[2] ?? '').toLowerCase(),
      tokenLength: (m[1]?.length ?? 0) + (m[2]?.length ?? 0),
    };
  }, [prompt]);

  const slashSkillMatches = useMemo(() => {
    if (!inlineSkillTrigger) return [];
    const q = inlineSkillTrigger.query;
    return availableSkills
      .filter(
        (s) =>
          !q ||
          s.name.toLowerCase().includes(q) ||
          (s.displayName ?? '').toLowerCase().includes(q) ||
          (s.friendlySummary ?? '').toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [inlineSkillTrigger, availableSkills]);

  const popoverSkillMatches = useMemo(() => {
    const q = skillMenuSearch.trim().toLowerCase();
    return availableSkills
      .filter(
        (s) =>
          !q ||
          s.name.toLowerCase().includes(q) ||
          (s.displayName ?? '').toLowerCase().includes(q) ||
          (s.friendlySummary ?? '').toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [availableSkills, skillMenuSearch]);

  useEffect(() => {
    setSkillPickerHighlight(0);
  }, [inlineSkillTrigger?.query, inlineSkillTrigger?.symbol]);

  const togglePinnedSkill = (sk: SkillRecord) => {
    setPinnedSkills((prev) => {
      if (prev.some((x) => x.name === sk.name)) {
        return prev.filter((x) => x.name !== sk.name);
      }
      if (prev.length >= 6) return prev;
      return [...prev, sk];
    });
  };

  const pinSkillFromInlineTrigger = (sk: SkillRecord) => {
    setPinnedSkills((prev) => {
      if (prev.some((x) => x.name === sk.name) || prev.length >= 6) return prev;
      return [...prev, sk];
    });
    if (inlineSkillTrigger) {
      const stripped = prompt.slice(0, prompt.length - inlineSkillTrigger.tokenLength);
      setPrompt(stripped);
    }
    textareaRef.current?.focus();
  };

  const composerElement = (
    <div
      ref={composerRef}
      onDragOver={(e) => {
        e.preventDefault();
        setDraggingOverComposer(true);
      }}
      onDragLeave={() => setDraggingOverComposer(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDraggingOverComposer(false);
        if (e.dataTransfer.files?.length) handleUploadFiles(e.dataTransfer.files);
      }}
      className={`w-full max-w-[760px] mx-auto composer-shell rounded-2xl p-3 space-y-2.5 relative ${
        draggingOverComposer ? 'border-[var(--accent-primary)] ring-2 ring-[var(--accent-primary-soft)]' : ''
      }`}
    >
      <input
        ref={attachInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void handleUploadFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {uploadError && (
        <div className="px-2.5 py-1.5 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[12px] flex items-center justify-between gap-2">
          <span className="truncate">{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="shrink-0 opacity-75 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 附件芯片（支持 PDF / Office / 图片 / 压缩包 / 代码 / 任意文件） */}
      {(draftFiles.length > 0 || attachedFiles.length > 0) && (
        <div className="flex flex-wrap gap-1.5 px-1">
          {draftFiles.map((df) => (
            <span
              key={df.filename}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-recessed)] text-[12px] text-[var(--ink-secondary)]"
            >
              {df.previewUrl ? (
                <img
                  src={df.previewUrl}
                  alt={df.filename}
                  className="w-4 h-4 rounded object-cover shrink-0"
                />
              ) : (
                <span className="font-mono-tech text-[9.5px] font-semibold px-1 py-0.5 rounded bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] shrink-0">
                  {fileExtBadge(df.filename, df.mimeType)}
                </span>
              )}
              <span className="max-w-[160px] truncate">{df.filename}</span>
              <span className="font-mono-tech text-[10.5px] text-[var(--ink-muted)] shrink-0">
                {formatFileSizeShort(df.sizeBytes)}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (df.previewUrl) URL.revokeObjectURL(df.previewUrl);
                  setDraftFiles((prev) => prev.filter((x) => x.filename !== df.filename));
                }}
                className="text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          {attachedFiles.map((f) => (
            <span
              key={f.id}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-recessed)] text-[12px] text-[var(--ink-secondary)]"
              title={f.summary}
            >
              <span className="font-mono-tech text-[9.5px] font-semibold px-1 py-0.5 rounded bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] shrink-0">
                {fileExtBadge(f.title, typeof f.metrics?.mimeType === 'string' ? f.metrics.mimeType : undefined)}
              </span>
              <span className="max-w-[160px] truncate">{f.title}</span>
              {typeof f.metrics?.pageCount === 'number' && (
                <span className="font-mono-tech text-[10.5px] text-[var(--ink-muted)] shrink-0">
                  {f.metrics.pageCount}p
                </span>
              )}
              <button
                type="button"
                onClick={() => handleDeleteLedger(f.id)}
                className="text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* 手动强制绑定的技能芯片（支持 / 或 @ 多选强制生效） */}
      {pinnedSkills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1">
          {pinnedSkills.map((sk) => (
            <span
              key={sk.name}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] text-[12px] font-medium"
              title={sk.friendlySummary || sk.description}
            >
              <AtSign className="w-3 h-3 shrink-0" />
              <span className="max-w-[160px] truncate">{sk.displayName || sk.name}</span>
              {sk.displayName && sk.displayName.toLowerCase() !== sk.name.toLowerCase() && (
                <span className="font-mono-tech text-[10.5px] opacity-75 max-w-[110px] truncate">
                  {sk.name}
                </span>
              )}
              <button
                type="button"
                onClick={() => setPinnedSkills((prev) => prev.filter((x) => x.name !== sk.name))}
                className="opacity-70 hover:opacity-100 cursor-pointer"
                title={bi('移除强制技能', 'Remove pinned skill')}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {slashSkillMatches.length > 0 && (
        <div className="mb-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 space-y-0.5 animate-popover-in">
          <div className="px-2 py-0.5 text-[11px] text-[var(--ink-muted)] flex items-center justify-between">
            <span className="inline-flex items-center gap-1">
              <BookOpen className="w-3 h-3 text-[var(--accent-primary)]" />
              {bi('强制使用技能作答（支持多选）', 'Mandate Skill(s) for This Turn')}
            </span>
            <span className="font-mono-tech text-[10px]">
              {inlineSkillTrigger?.symbol || '@'}skill · ↑↓ Enter
            </span>
          </div>
          {slashSkillMatches.map((sk, idx) => {
            const isPinned = pinnedSkillSet.has(sk.name);
            const active = idx === skillPickerHighlight;
            return (
              <button
                key={sk.name}
                type="button"
                onMouseEnter={() => setSkillPickerHighlight(idx)}
                onClick={() => pinSkillFromInlineTrigger(sk)}
                className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 cursor-pointer ${
                  active ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[12.5px] font-medium text-[var(--ink-primary)] truncate">
                      {sk.displayName || sk.name}
                    </span>
                    <span className="font-mono-tech text-[10.5px] text-[var(--ink-muted)] truncate">
                      {inlineSkillTrigger?.symbol || '@'}{sk.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--ink-muted)] truncate">
                    {sk.friendlySummary || sk.description}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {isPinned && <Check className="w-3.5 h-3.5 text-[var(--accent-primary)]" />}
                  <span className="font-mono-tech text-[10px] text-[var(--ink-muted)]">
                    ~{sk.tokenCount}t
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <textarea
        ref={textareaRef}
        rows={isEmptyDraft ? 2 : 1}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onPaste={(e) => {
          const pastedFiles = Array.from(e.clipboardData?.files ?? []);
          if (pastedFiles.length > 0) {
            e.preventDefault();
            void handleUploadFiles(pastedFiles);
          }
        }}
        onKeyDown={(e) => {
          if (slashSkillMatches.length > 0) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSkillPickerHighlight((i) => (i + 1) % slashSkillMatches.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSkillPickerHighlight((i) => (i - 1 + slashSkillMatches.length) % slashSkillMatches.length);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              if (inlineSkillTrigger) {
                setPrompt((p) => p.slice(0, p.length - inlineSkillTrigger.tokenLength));
              }
              return;
            }
            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
              e.preventDefault();
              const chosen = slashSkillMatches[skillPickerHighlight] ?? slashSkillMatches[0]!;
              pinSkillFromInlineTrigger(chosen);
              return;
            }
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
          }
        }}
        placeholder={
          uploadingFiles
            ? bi('正在读取文件...', 'Reading files...')
            : bi('输入指令或问题，输入 @ 或 / 可多选强制技能，支持拖入文件...', 'Ask Shoken, type @ or / to mandate skills, or drop files...')
        }
        className="w-full resize-none px-1.5 py-1 bg-transparent focus:outline-none text-[14.5px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] min-h-[38px]"
      />

      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-1 flex-wrap relative">
          {/* + 菜单 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === 'plus' ? null : 'plus')}
              className={`w-8 h-8 rounded-xl flex items-center justify-center btn-press cursor-pointer ${
                openMenu === 'plus'
                  ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
              title={bi('附件与编排选项', 'Attach & Modes')}
            >
              <Plus className="w-4 h-4" />
            </button>

            {openMenu === 'plus' && (
              <div className="absolute bottom-10 left-0 z-40 w-60 popover-surface rounded-2xl p-1.5 space-y-0.5 animate-popover-in">
                <button
                  type="button"
                  onClick={() => attachInputRef.current?.click()}
                  className="w-full px-2.5 py-2 rounded-xl text-left text-[13px] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Paperclip className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
                  <span>{bi('上传文件', 'Upload Files')}</span>
                </button>

                <div className="hairline-t my-1" />
                <div className="px-2.5 pt-1 text-[11px] text-[var(--ink-muted)]">
                  {bi('执行模式', 'Execution Mode')}
                </div>
                {(
                  [
                    { id: 'auto', zh: '自动调度', en: 'Auto' },
                    { id: 'plan_execute', zh: '规划执行', en: 'Plan & Execute' },
                    { id: 'findings_first', zh: '双盲审稿分档', en: 'Findings-First' },
                    { id: 'react', zh: '快速响应', en: 'Fast' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setExecutionMode(m.id);
                      setOpenMenu(null);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12.5px] hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"
                  >
                    <span>{bi(m.zh, m.en)}</span>
                    {executionMode === m.id && <Check className="w-3.5 h-3.5 text-[var(--accent-primary)]" />}
                  </button>
                ))}

                <div className="hairline-t my-1" />
                <div
                  onClick={() => setEnableRag((v) => !v)}
                  className="w-full px-2.5 py-1.5 rounded-xl text-[12.5px] hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Database className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                    {bi('知识库检索', 'Knowledge Retrieval')}
                  </span>
                  <ToggleSwitch size="sm" checked={enableRag} onChange={setEnableRag} label={bi('知识库检索', 'Knowledge Retrieval')} />
                </div>
                <div
                  onClick={() => setEnableMemory((v) => !v)}
                  className="w-full px-2.5 py-1.5 rounded-xl text-[12.5px] hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Brain className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                    {bi('长期记忆', 'Memory')}
                  </span>
                  <ToggleSwitch size="sm" checked={enableMemory} onChange={setEnableMemory} label={bi('长期记忆', 'Memory')} />
                </div>
                <div
                  onClick={() => setEnableSkills((v) => !v)}
                  className="w-full px-2.5 py-1.5 rounded-xl text-[12.5px] hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <BookOpen className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                    {bi('动态技能检索', 'Dynamic Skills')}
                  </span>
                  <ToggleSwitch size="sm" checked={enableSkills} onChange={setEnableSkills} label={bi('动态技能检索', 'Dynamic Skills')} />
                </div>

                <div className="hairline-t my-1" />
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettingsSection({ kind: 'data', sub: 'rag' });
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {bi('管理知识库 →', 'Knowledge Base →')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettingsSection({ kind: 'data', sub: 'memory' });
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {bi('管理长期记忆 →', 'Long-Term Memory →')}
                </button>
              </div>
            )}
          </div>

          {/* @ 强制技能多选器 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setSkillMenuSearch('');
                setOpenMenu(openMenu === 'skills' ? null : 'skills');
              }}
              className={`h-8 px-2 rounded-xl text-[12.5px] inline-flex items-center gap-1 btn-press cursor-pointer ${
                pinnedSkills.length > 0 || openMenu === 'skills'
                  ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
              title={bi('手动选择 / @ 强制使用的技能（支持多选）', 'Mandate one or more skills (@ /)')}
            >
              <AtSign className="w-3.5 h-3.5" />
              {pinnedSkills.length > 0 && (
                <span className="font-mono-tech text-[11px]">{pinnedSkills.length}</span>
              )}
            </button>

            {openMenu === 'skills' && (
              <div className="absolute bottom-10 left-0 z-40 w-80 popover-surface rounded-2xl p-2 space-y-1.5 animate-popover-in">
                <div className="flex items-center justify-between px-1.5 pt-0.5 text-[11.5px] text-[var(--ink-muted)]">
                  <span className="font-medium text-[var(--ink-secondary)]">
                    {bi('强制使用技能（可多选）', 'Mandate Skills (Multi-Select)')}
                  </span>
                  {pinnedSkills.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPinnedSkills([])}
                      className="text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      {bi('清空', 'Clear')}
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={skillMenuSearch}
                    onChange={(e) => setSkillMenuSearch(e.target.value)}
                    placeholder={bi('搜索译名或英文原名...', 'Search name or original slug...')}
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[12.5px] focus:outline-none"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto space-y-0.5">
                  {popoverSkillMatches.length === 0 ? (
                    <div className="px-2.5 py-4 text-center text-[12px] text-[var(--ink-muted)]">
                      {bi('未找到匹配技能', 'No matching skills')}
                    </div>
                  ) : (
                    popoverSkillMatches.map((sk) => {
                      const selected = pinnedSkillSet.has(sk.name);
                      return (
                        <button
                          key={sk.name}
                          type="button"
                          onClick={() => togglePinnedSkill(sk)}
                          className={`w-full px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer ${
                            selected
                              ? 'bg-[var(--accent-primary-soft)]/70'
                              : 'hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[12.5px] font-medium text-[var(--ink-primary)] truncate">
                                {sk.displayName || sk.name}
                              </span>
                              <span className="font-mono-tech text-[10.5px] text-[var(--ink-muted)] truncate">
                                {sk.name}
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--ink-muted)] truncate">
                              {sk.friendlySummary || sk.description}
                            </div>
                          </div>
                          {selected && <Check className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 模型切换 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
              className="h-8 px-2.5 rounded-xl text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1.5 btn-press cursor-pointer max-w-[200px]"
            >
              <ProviderLogo id={settings?.providerPreset || settings?.provider || 'demo'} size={15} className="shrink-0" />
              <span className="font-mono-tech truncate">{settings?.model ?? 'shoken-demo-v1'}</span>
              <ChevronDown className="w-3 h-3 opacity-55 shrink-0" />
            </button>

            {openMenu === 'model' && (
              <div className="absolute bottom-10 left-0 z-40 w-64 popover-surface rounded-2xl p-1.5 space-y-0.5 max-h-72 overflow-y-auto animate-popover-in">
                {profiles.length > 0 ? (
                  profiles.map((p) => {
                    const isLive = settings?.providerPreset === p.id || settings?.model === p.model;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSwitchProfile(p)}
                        className="w-full px-2.5 py-2 rounded-xl text-left hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <ProviderLogo id={p.id} size={16} className="shrink-0" />
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium truncate flex items-center gap-1.5">
                              <span>{p.name}</span>
                              {p.temperature != null && (
                                <span className="font-mono-tech text-[10px] px-1 py-0.5 rounded bg-[var(--bg-recessed)] text-[var(--ink-muted)]">
                                  T={p.temperature}
                                </span>
                              )}
                            </div>
                            <div className="font-mono-tech text-[11px] text-[var(--ink-muted)] truncate">{p.model}</div>
                          </div>
                        </div>
                        {isLive && <Check className="w-3.5 h-3.5 text-[var(--accent-ok)] shrink-0" />}
                      </button>
                    );
                  })
                ) : (
                  <div className="px-2.5 py-2 text-[12px] text-[var(--ink-muted)]">
                    {bi('暂未配置外部服务商', 'No saved profiles yet')}
                  </div>
                )}
                <div className="hairline-t my-1" />
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettingsSection({ kind: 'provider', id: settings?.providerPreset || 'demo' });
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-left text-[12px] text-[var(--accent-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  {bi('配置模型服务商 →', 'Configure Providers →')}
                </button>
              </div>
            )}
          </div>

          {/* 4 级权限模式选择器 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === 'perm' ? null : 'perm')}
              className={`h-8 px-2.5 rounded-xl text-[12.5px] inline-flex items-center gap-1.5 btn-press cursor-pointer ${
                permUi.danger
                  ? 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] font-medium'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
              title={bi('工具权限策略', 'Tool Permissions')}
            >
              <permUi.Icon className="w-3.5 h-3.5" />
              <span>{permUi.label}</span>
              <ChevronDown className="w-3 h-3 opacity-55" />
            </button>

            {openMenu === 'perm' && (
              <div className="absolute bottom-10 left-0 z-40 w-64 popover-surface rounded-2xl p-1.5 space-y-0.5 animate-popover-in">
                {(
                  [
                    {
                      id: 'read_only',
                      zh: '仅只读',
                      en: 'Read-Only',
                      descZh: '仅允许读取检索，禁止写入与外部调用',
                      descEn: 'Read-only access; blocks all mutations',
                      icon: Lock,
                      danger: false,
                    },
                    {
                      id: 'ask',
                      zh: '人工审批',
                      en: 'Ask Before Write',
                      descZh: '写入或外部副作用前暂停等待人工确认',
                      descEn: 'Pause for explicit approval on mutations',
                      icon: ShieldCheck,
                      danger: false,
                    },
                    {
                      id: 'auto_safe',
                      zh: '智能自动',
                      en: 'Auto Safe Judge',
                      descZh: '由安全裁决模型自动评估风险，低风险自动放行',
                      descEn: 'AI safety judge approves safe scoped actions',
                      icon: Sparkles,
                      danger: false,
                    },
                    {
                      id: 'full_access',
                      zh: '完全权限',
                      en: 'Full Access',
                      descZh: '跳过写入与执行确认（高风险，请谨慎使用）',
                      descEn: 'Bypass approval prompts (use with caution)',
                      icon: AlertTriangle,
                      danger: true,
                    },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => selectPermissionMode(opt.id)}
                      className="w-full px-2.5 py-2 rounded-xl text-left hover:bg-[var(--bg-hover)] flex items-start justify-between gap-2 cursor-pointer"
                    >
                      <div className="flex items-start gap-2">
                        <Icon
                          className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                            opt.danger ? 'text-[var(--accent-danger)]' : 'text-[var(--ink-secondary)]'
                          }`}
                        />
                        <div>
                          <div
                            className={`text-[12.5px] font-medium ${
                              opt.danger ? 'text-[var(--accent-danger)]' : 'text-[var(--ink-primary)]'
                            }`}
                          >
                            {bi(opt.zh, opt.en)}
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)] leading-snug">
                            {bi(opt.descZh, opt.descEn)}
                          </div>
                        </div>
                      </div>
                      {permissionMode === opt.id && (
                        <Check
                          className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                            opt.danger ? 'text-[var(--accent-danger)]' : 'text-[var(--accent-primary)]'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {executionMode !== 'auto' && (
            <span className="h-7 px-2.5 rounded-xl bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] text-[11.5px] font-medium inline-flex items-center gap-1">
              <Sparkles className="w-3 h-3" />
              {modeLabel(executionMode)}
              <button
                type="button"
                onClick={() => setExecutionMode('auto')}
                className="hover:opacity-70 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {streamingRunId && (
            <button
              type="button"
              onClick={handleCancelActiveRun}
              className="h-8 px-2.5 rounded-full bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] hover:opacity-90 btn-press inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer"
              title={bi('立即停止当前执行', 'Stop current run')}
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{bi('停止', 'Stop')}</span>
            </button>
          )}
          <button
            onClick={() => handleSend()}
            disabled={submitting || !prompt.trim()}
            className="w-8 h-8 shrink-0 rounded-full bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 disabled:opacity-25 btn-press flex items-center justify-center cursor-pointer"
            title={bi('发送', 'Send')}
          >
            <ArrowUp className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-full overflow-hidden relative">
      <section className="flex-1 flex flex-col min-w-0 overflow-hidden bg-[var(--bg-canvas)]">
        {/* 极简顶部导航条 */}
        <header className="h-12 shrink-0 px-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={onOpenSidebar}
                className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] btn-press cursor-pointer shrink-0"
                title={bi('展开侧边栏', 'Expand Sidebar')}
              >
                <PanelLeft className="w-4 h-4" />
              </button>
            )}
            {!isEmptyDraft && (
              <h2 className="text-[13.5px] font-medium truncate text-[var(--ink-secondary)]">
                {selectedSessionTitle || sessionTitle || bi('新对话', 'New Chat')}
              </h2>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {!isEmptyDraft && selectedSessionId && (
              <>
                <button
                  type="button"
                  onClick={() => setWireModalRunId(null)}
                  className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] btn-press cursor-pointer"
                  title={bi('开发者：查看全部原始请求与回复报文', 'Developer: Inspect Raw Requests & Responses')}
                >
                  <Code2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleContextHandoff}
                  disabled={handoffing}
                  className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 btn-press cursor-pointer"
                  title={bi('交接重开', 'Context Reset Handoff')}
                >
                  <RefreshCw className={`w-4 h-4 ${handoffing ? 'animate-spin' : ''}`} />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowRightPane((v) => !v)}
              className={`relative p-1.5 rounded-lg btn-press cursor-pointer ${
                showRightPane
                  ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
              title={bi('进度板与遥测', 'Progress Board & Telemetry')}
            >
              <LayoutList className="w-4 h-4" />
              {boardBadgeCount > 0 && !showRightPane && (
                <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent-primary)]" />
              )}
            </button>
          </div>
        </header>

        {/* 对话空态 vs 流式正文区 */}
        {isEmptyDraft ? (
          <div className="flex-1 flex flex-col items-center justify-center px-5 pb-14">
            <div className="w-full max-w-[760px] space-y-7 animate-view-in">
              <div className="text-center">
                <h1 className="text-[28px] font-semibold tracking-tight text-[var(--ink-primary)]">
                  {homeGreeting}
                </h1>
              </div>
              {composerElement}
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col min-h-0 relative">
            <div
              ref={scrollContainerRef}
              onScroll={handleThreadScroll}
              className="flex-1 overflow-y-auto px-5 py-4"
            >
              <div className="max-w-[760px] mx-auto space-y-8 pb-6">
                {threadItems.map((item) => {
                  const { run, steps, approvals, plan } = item;
                  const toolCallCount = steps.filter((s) => s.kind === 'tool_call').length;
                  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
                  const live = liveStreamByRun[run.id];
                  const isRunning = run.status === 'running';
                  const liveContent = isRunning ? live?.content || '' : '';
                  const liveThought = isRunning ? live?.thought || '' : '';
                  const liveToolCalls = isRunning ? live?.toolCalls || [] : [];
                  const isThoughtExpanded = liveThoughtOpen[run.id] ?? true;
                  const timeline = timelinesByRun[run.id] ?? [];
                  const lastWaveId = [...timeline].reverse().find((b) => b.kind === 'trace_wave')?.id ?? null;

                  return (
                    <div
                      key={run.id}
                      onClick={() => setActiveRunId(run.id)}
                      className="space-y-3.5 animate-message-in"
                    >
                      {run.parentRunId && (
                        <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[var(--accent-signal-soft)] text-[var(--accent-signal)] text-[12px]">
                          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                            <GitBranch className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {run.forkNote ||
                                tf('分叉自第 {step} 步', 'Fork @ step {step}', {
                                  step: run.forkedFromStep ?? 0,
                                })}
                            </span>
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenDiff(run.parentRunId!, run.id);
                            }}
                            className="inline-flex items-center gap-1 font-medium underline shrink-0 cursor-pointer"
                          >
                            <GitCompare className="w-3.5 h-3.5" /> {bi('对比差异', 'Diff')}
                          </button>
                        </div>
                      )}

                      {/* 用户消息气泡（柔和暖色 + 本轮强制技能徽章） */}
                      <div className="flex flex-col items-end gap-1">
                        {run.options.forcedSkills && run.options.forcedSkills.length > 0 && (
                          <div className="flex flex-wrap justify-end gap-1 max-w-[80%]">
                            {run.options.forcedSkills.map((slug) => {
                              const matched = availableSkills.find((s) => s.name === slug);
                              return (
                                <span
                                  key={slug}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium"
                                >
                                  <AtSign className="w-2.5 h-2.5" />
                                  <span>{matched?.displayName || slug}</span>
                                </span>
                              );
                            })}
                          </div>
                        )}
                        <div className="max-w-[80%] px-4 py-2.5 rounded-2xl rounded-tr-sm bg-[var(--bg-user-bubble)] text-[var(--ink-primary)] text-[14.5px] leading-relaxed">
                          {run.prompt}
                        </div>
                      </div>

                      {/* 规划进度条（仅规划执行模式显示） */}
                      {plan && plan.steps.length > 0 && (
                        <div className="surface-card rounded-xl px-4 py-3 space-y-2">
                          <div className="flex items-center justify-between text-[12px]">
                            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                              <ListChecks className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                              {bi('任务阶段清单', 'Execution Plan')}
                              {plan.replanCount > 0 && (
                                <span className="text-[10.5px] font-normal px-1.5 py-0.5 rounded bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                                  {tf('已动态调整 {count} 次', 'Revised {count}x', {
                                    count: plan.replanCount,
                                  })}
                                </span>
                              )}
                            </span>
                            <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                              {plan.steps.filter((s) => s.status === 'done').length}/{plan.steps.length}
                            </span>
                          </div>
                          <div className="space-y-1.5">
                            {plan.steps.map((ps) => (
                              <div key={ps.id} className="space-y-0.5">
                                <div className="flex items-center gap-2 text-[12.5px]">
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{
                                      background:
                                        ps.status === 'done'
                                          ? 'var(--accent-ok)'
                                          : ps.status === 'in_progress'
                                            ? 'var(--accent-primary)'
                                            : ps.status === 'blocked'
                                              ? 'var(--accent-danger)'
                                              : 'var(--border-strong)',
                                    }}
                                  />
                                  <span
                                    className={
                                      ps.status === 'done'
                                        ? 'text-[var(--ink-muted)] line-through'
                                        : ps.status === 'blocked'
                                          ? 'text-[var(--accent-danger)] font-medium'
                                          : 'text-[var(--ink-primary)]'
                                    }
                                  >
                                    {ps.title}
                                  </span>
                                </div>
                                {ps.notes && (
                                  <div className="pl-3.5 text-[11.5px] text-[var(--ink-muted)] leading-snug">
                                    {ps.notes}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* 按真实时间线交错渲染：工具波次（调用与结果合为单行） ↔ 中途汇报 ↔ 最终回复 */}
                      {timeline.map((block) => {
                        if (block.kind === 'trace_wave') {
                          const isActiveLatestWave = isRunning && block.id === lastWaveId;
                          const waveOpen = expandedTraces[block.id] ?? isActiveLatestWave;
                          return (
                            <div key={block.id} className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setActiveRunId(run.id);
                                    setExpandedTraces((prev) => ({ ...prev, [block.id]: !waveOpen }));
                                  }}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-[var(--bg-hover)] text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition cursor-pointer"
                                >
                                  <ChevronRight
                                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                                      waveOpen ? 'rotate-90' : ''
                                    }`}
                                  />
                                  {isActiveLatestWave && block.hasRunningTool ? (
                                    <span className="inline-flex items-center gap-1.5 text-[var(--accent-primary)] font-medium">
                                      <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse-dot" />
                                      {tf('正在调用工具 · {count} 项', 'Running {count} tool(s)', {
                                        count: block.toolCount,
                                      })}
                                    </span>
                                  ) : (
                                    <span>
                                      {block.toolCount > 0
                                        ? tf('执行步骤 · {count} 个工具', 'Steps · {count} tool(s)', {
                                            count: block.toolCount,
                                          })
                                        : tf('执行步骤 · {count} 项', 'Steps · {count}', {
                                            count: block.items.length,
                                          })}
                                      {block.totalLatencyMs > 0 ? ` · ${block.totalLatencyMs}ms` : ''}
                                    </span>
                                  )}
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openForkModal(run, Math.max(0, block.lastStepIndex));
                                  }}
                                  className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--accent-signal)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
                                  title={bi('从此处分叉', 'Fork checkpoint')}
                                >
                                  <GitBranch className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              {waveOpen && (
                                <div className="pl-3 ml-2 border-l border-[var(--border-subtle)] space-y-1.5 py-1 animate-view-in">
                                  {block.items.map((entry) => {
                                      if (entry.kind === 'tool') {
                                        const isExpanded =
                                          expandedSteps[entry.id] ??
                                          (entry.status === 'error' || entry.status === 'denied');
                                        const dotColor =
                                          entry.status === 'ok'
                                            ? 'var(--accent-ok)'
                                            : entry.status === 'error'
                                              ? 'var(--accent-danger)'
                                              : entry.status === 'denied'
                                                ? 'var(--accent-warn)'
                                                : 'var(--accent-primary)';
                                        return (
                                          <div key={entry.id} className="surface-card rounded-xl overflow-hidden">
                                            <div
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setExpandedSteps((prev) => ({ ...prev, [entry.id]: !isExpanded }));
                                              }}
                                              className="px-3 py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-[var(--bg-hover)] transition"
                                            >
                                              <div className="flex items-center gap-2 min-w-0">
                                                <ChevronRight
                                                  className={`w-3.5 h-3.5 text-[var(--ink-muted)] shrink-0 transition-transform duration-200 ${
                                                    isExpanded ? 'rotate-90' : ''
                                                  }`}
                                                />
                                                <span
                                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                                    entry.status === 'running' ? 'animate-pulse-dot' : ''
                                                  }`}
                                                  style={{ background: dotColor }}
                                                />
                                                <span className="text-[12.5px] font-medium text-[var(--ink-primary)] truncate">
                                                  {entry.displayName}
                                                </span>
                                                {entry.safetyJudge && (
                                                  <span
                                                    className={`text-[10.5px] px-1.5 py-0.5 rounded shrink-0 font-medium ${
                                                      entry.safetyJudge.verdict === 'APPROVE'
                                                        ? 'bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]'
                                                        : entry.safetyJudge.verdict === 'DENY'
                                                          ? 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                                                          : 'bg-[var(--accent-warn-soft)] text-[var(--accent-warn)]'
                                                    }`}
                                                    title={entry.safetyJudge.reason}
                                                  >
                                                    {entry.safetyJudge.verdict === 'APPROVE'
                                                      ? bi('AI 放行', 'AI Safe')
                                                      : entry.safetyJudge.verdict === 'DENY'
                                                        ? bi('AI 拦截', 'AI Denied')
                                                        : bi('AI 复核', 'AI Review')}
                                                    {entry.safetyJudge.riskScore !== null
                                                      ? ` · ${entry.safetyJudge.riskScore}`
                                                      : ''}
                                                  </span>
                                                )}
                                                {entry.status === 'denied' && (
                                                  <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-warn-soft)] text-[var(--accent-warn)] shrink-0">
                                                    {bi('已拦截', 'Denied')}
                                                  </span>
                                                )}
                                                {entry.status === 'error' && (
                                                  <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] shrink-0">
                                                    {bi('异常', 'Error')}
                                                  </span>
                                                )}
                                              </div>
                                              <div className="flex items-center gap-1.5 shrink-0">
                                                {entry.latencyMs > 0 && (
                                                  <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                                                    {entry.latencyMs}ms
                                                  </span>
                                                )}
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    openForkModal(run, entry.stepIndex);
                                                  }}
                                                  className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--accent-signal)] cursor-pointer"
                                                  title={bi('从此处分叉', 'Fork here')}
                                                >
                                                  <GitBranch className="w-3 h-3" />
                                                </button>
                                              </div>
                                            </div>

                                            {isExpanded && (
                                              <div className="px-3.5 py-3 hairline-t bg-[var(--bg-recessed)] space-y-2.5 animate-view-in">
                                                <div className="space-y-1">
                                                  <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                                                    {bi('调用参数', 'Arguments')}
                                                  </div>
                                                  <pre className="font-mono-tech text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--ink-primary)] m-0 max-h-40 overflow-auto">
                                                    {entry.argsText}
                                                  </pre>
                                                </div>
                                                {entry.safetyJudge && (
                                                  <div className="pt-2 hairline-t space-y-1">
                                                    <div className="text-[11px] font-medium text-[var(--accent-primary)]">
                                                      {bi('智能安全审查', 'AI Safety Judge')}
                                                      {entry.safetyJudge.riskScore !== null
                                                        ? ` (${entry.safetyJudge.riskScore}/100)`
                                                        : ''}
                                                    </div>
                                                    <div className="text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                                                      {entry.safetyJudge.reason}
                                                    </div>
                                                  </div>
                                                )}
                                                {entry.policyNote && !entry.safetyJudge && (
                                                  <div className="pt-2 hairline-t space-y-1">
                                                    <div className="text-[11px] font-medium text-[var(--accent-warn)]">
                                                      {bi('策略记录', 'Policy')}
                                                    </div>
                                                    <pre className="font-mono-tech text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--ink-secondary)] m-0">
                                                      {entry.policyNote}
                                                    </pre>
                                                  </div>
                                                )}
                                                <div className="pt-2 hairline-t space-y-1">
                                                  <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                                                    {bi('返回结果', 'Result')}
                                                  </div>
                                                  {entry.resultText !== null ? (
                                                    <pre className="font-mono-tech text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--ink-primary)] m-0 max-h-60 overflow-auto">
                                                      {entry.resultText}
                                                    </pre>
                                                  ) : (
                                                    <div className="text-[12px] text-[var(--ink-muted)]">
                                                      {bi('执行中...', 'Running...')}
                                                    </div>
                                                  )}
                                                </div>
                                              </div>
                                            )}
                                          </div>
                                        );
                                      }

                                      const step = entry.step;
                                      const badge = stepBadge(step.kind);
                                      const isExpanded = expandedSteps[step.id] ?? step.kind === 'error';
                                      return (
                                        <div key={step.id} className="surface-card rounded-xl overflow-hidden">
                                          <div
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setExpandedSteps((prev) => ({ ...prev, [step.id]: !isExpanded }));
                                            }}
                                            className="px-3 py-1.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-[var(--bg-hover)] transition"
                                          >
                                            <div className="flex items-center gap-2 min-w-0">
                                              <ChevronRight
                                                className={`w-3.5 h-3.5 text-[var(--ink-muted)] shrink-0 transition-transform duration-200 ${
                                                  isExpanded ? 'rotate-90' : ''
                                                }`}
                                              />
                                              <span
                                                className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-[var(--bg-recessed)] shrink-0"
                                                style={{ color: badge.color }}
                                              >
                                                {badge.label}
                                              </span>
                                              <span className="text-[12.5px] text-[var(--ink-primary)] truncate">
                                                {step.title}
                                              </span>
                                            </div>
                                            {step.latencyMs > 0 && (
                                              <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] shrink-0">
                                                {step.latencyMs}ms
                                              </span>
                                            )}
                                          </div>
                                          {isExpanded && (
                                            <div className="px-3 py-2.5 hairline-t bg-[var(--bg-recessed)] animate-view-in">
                                              <pre className="font-mono-tech text-[12px] leading-relaxed whitespace-pre-wrap break-words text-[var(--ink-primary)] m-0 max-h-56 overflow-auto">
                                                {step.content}
                                              </pre>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                              )}
                            </div>
                          );
                        }

                        if (block.kind === 'compaction_notice') {
                          const compactOpen = expandedSteps[block.id] ?? false;
                          return (
                            <div
                              key={block.id}
                              className="surface-card rounded-xl border border-[var(--border-subtle)] overflow-hidden"
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveRunId(run.id);
                                  setExpandedSteps((prev) => ({ ...prev, [block.id]: !compactOpen }));
                                }}
                                className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-[12px] hover:bg-[var(--bg-hover)] transition cursor-pointer"
                              >
                                <span className="inline-flex items-center gap-2 min-w-0">
                                  <ChevronRight
                                    className={`w-3.5 h-3.5 text-[var(--ink-muted)] shrink-0 transition-transform duration-200 ${
                                      compactOpen ? 'rotate-90' : ''
                                    }`}
                                  />
                                  <Layers className="w-3.5 h-3.5 text-[var(--accent-rag)] shrink-0" />
                                  <span className="font-medium text-[var(--ink-primary)] truncate">
                                    {block.title}
                                  </span>
                                </span>
                                <span className="text-[11px] text-[var(--accent-rag)] shrink-0">
                                  {compactOpen ? bi('收起摘要', 'Hide') : bi('查看压缩摘要', 'View summary')}
                                </span>
                              </button>
                              <div className="accordion-grid" data-open={compactOpen ? 'true' : 'false'}>
                                <div>
                                  <div className="px-3.5 py-3 hairline-t bg-[var(--bg-recessed)] space-y-2">
                                    <pre className="font-mono-tech text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--ink-primary)] m-0 max-h-64 overflow-auto">
                                      {block.summaryText}
                                    </pre>
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        }

                        // 中途正式汇报与最终回答均原位渲染为舒朗正文
                        return (
                          <div key={block.id} className="group space-y-1.5 pt-0.5 animate-message-in">
                            <MarkdownView
                              text={block.content}
                              onCitationClick={(cid) => {
                                setActiveRunId(run.id);
                                setShowRightPane(true);
                                setRightTab('telemetry');
                                setTelemetrySub('rag');
                                setHighlightedCitation(cid);
                              }}
                            />
                            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity pt-0.5">
                              <button
                                type="button"
                                onClick={() => handleCopyMarkdown(block.id, block.content)}
                                className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer inline-flex items-center gap-1 text-[11.5px]"
                                title={bi('复制', 'Copy')}
                              >
                                {copiedRunId === block.id ? (
                                  <Check className="w-3.5 h-3.5 text-[var(--accent-ok)]" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveRunId(run.id);
                                  setShowRightPane(true);
                                  setRightTab('telemetry');
                                }}
                                className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                title={bi('查看上下文与引用', 'Inspect Telemetry')}
                              >
                                <Activity className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setWireModalRunId(run.id);
                                }}
                                className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                title={bi('查看原始请求与回复报文', 'Inspect Raw Wire Request & Response')}
                              >
                                <Code2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}

                      {/* 人工审批卡片 */}
                      {pendingApprovals.map((apr) => (
                        <div
                          key={apr.id}
                          className="surface-card rounded-2xl border-2 border-[var(--accent-warn)] p-4 space-y-3 animate-modal-in"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <ShieldAlert className="w-4 h-4 text-[var(--accent-warn)]" />
                              <span className="font-semibold text-[14px]">
                                {tf('待确认操作：{tool}', 'Approval Required: {tool}', {
                                  tool:
                                    lang === 'zh-CN'
                                      ? toolDisplayNames[apr.toolName] || apr.toolName
                                      : apr.toolName,
                                })}
                              </span>
                            </div>
                            <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-[var(--accent-warn-soft)] text-[var(--accent-warn)] font-medium">
                              {apr.riskTier}
                            </span>
                          </div>
                          {apr.reason && (
                            <div className="text-[12.5px] text-[var(--ink-secondary)]">{apr.reason}</div>
                          )}
                          <textarea
                            rows={4}
                            value={approvalJsonDraft[apr.id] ?? JSON.stringify(apr.args, null, 2)}
                            onChange={(e) =>
                              setApprovalJsonDraft((prev) => ({ ...prev, [apr.id]: e.target.value }))
                            }
                            className="w-full font-mono-tech text-[12px] p-3 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:outline-none"
                          />
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              placeholder={bi('审批备注（可选）', 'Note (optional)')}
                              value={approvalNote[apr.id] ?? ''}
                              onChange={(e) => setApprovalNote((prev) => ({ ...prev, [apr.id]: e.target.value }))}
                              className="flex-1 text-[13px] px-3 py-1.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] focus:outline-none"
                            />
                            <button
                              onClick={() => handleResolveApproval(apr, false)}
                              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-[13px] bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] font-medium btn-press cursor-pointer"
                            >
                              <XCircle className="w-4 h-4" /> {bi('拒绝', 'Reject')}
                            </button>
                            <button
                              onClick={() => handleResolveApproval(apr, true)}
                              className="inline-flex items-center gap-1 px-4 py-1.5 rounded-xl text-[13px] bg-[var(--accent-ok)] text-white font-medium btn-press cursor-pointer"
                            >
                              <CheckCircle2 className="w-4 h-4" /> {bi('批准执行', 'Approve')}
                            </button>
                          </div>
                        </div>
                      ))}

                      {/* 实时思考流（适配推理模型的 reasoning_content，支持自动滚底与防突发卡顿） */}
                      {liveThought && (
                        <LiveThoughtCard
                          thought={liveThought}
                          isActiveThinking={!liveContent && liveToolCalls.length === 0}
                          expanded={isThoughtExpanded}
                          onToggle={() =>
                            setLiveThoughtOpen((prev) => ({ ...prev, [run.id]: !isThoughtExpanded }))
                          }
                          titleActive={bi('正在深度思考...', 'Thinking...')}
                          titleDone={bi('思考过程', 'Thought process')}
                          charCountLabel={tf('{count} 字', '{count} chars', {
                            count: liveThought.length.toLocaleString(),
                          })}
                          jumpLatestLabel={bi('最新', 'Latest')}
                        />
                      )}

                      {/* 当前轮次实时流式正文 */}
                      {liveContent && (
                        <div className="pt-0.5">
                          <MarkdownView text={liveContent} streaming />
                        </div>
                      )}

                      {/* 实时工具调用参数流式构造进度（解决长工具 JSON 生成期假死） */}
                      {liveToolCalls.length > 0 && (
                        <div className="surface-card rounded-xl px-3.5 py-2.5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)] animate-message-in">
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-signal)] animate-pulse-dot shrink-0" />
                          <span className="font-medium">{bi('正在构造工具调用', 'Preparing tool call')}</span>
                          {liveToolCalls.map((tc) => (
                            <span
                              key={`${tc.index}-${tc.id}`}
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-mono-tech text-[11.5px]"
                            >
                              <span>
                                {lang === 'zh-CN' ? toolDisplayNames[tc.name] || tc.name : tc.name}
                              </span>
                              {tc.argBytes > 0 && (
                                <span className="text-[var(--ink-muted)]">
                                  · {formatFileSizeShort(tc.argBytes)}
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* 尚未吐出本轮 Token 时的温和等待态 */}
                      {isRunning && !liveContent && !liveThought && liveToolCalls.length === 0 && pendingApprovals.length === 0 && (
                        <div className="inline-flex items-center gap-2 px-1 py-1 text-[13px] text-[var(--ink-muted)]">
                          <span className="w-2 h-2 rounded-full bg-[var(--accent-primary)] animate-pulse-dot" />
                          <span>
                            {toolCallCount > 0
                              ? bi('正在推进下一步...', 'Working on next step...')
                              : bi('正在思考...', 'Thinking...')}
                          </span>
                        </div>
                      )}

                      {run.status === 'failed' && run.error && (
                        <div className="px-4 py-3 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[13px]">
                          {run.error}
                        </div>
                      )}
                      {run.status === 'cancelled' && (
                        <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--bg-recessed)] text-[var(--ink-muted)] text-[12px]">
                          <Square className="w-3 h-3" />
                          <span>{run.error || bi('执行已中止', 'Execution stopped')}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
                <div ref={threadEndRef} />
              </div>
            </div>

            {showScrollBottom && (
              <div className="absolute bottom-[132px] left-1/2 -translate-x-1/2 z-20 animate-popover-in">
                <button
                  type="button"
                  onClick={scrollToBottomSmooth}
                  className="px-3 py-1.5 rounded-full popover-surface text-[12px] font-medium text-[var(--ink-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] btn-press cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  {bi('回到底部', 'Scroll to bottom')}
                </button>
              </div>
            )}

            <div className="px-5 pb-5 pt-2 bg-[var(--bg-canvas)]">{composerElement}</div>
          </div>
        )}
      </section>

      {/* 右侧按需滑出面板（通用领域命名：进度板 / 成果 / 遥测） */}
      <aside
        className={`shrink-0 bg-[var(--bg-surface)] flex flex-col overflow-hidden sidebar-motion ${
          showRightPane ? 'w-[324px] hairline-l opacity-100' : 'w-0 border-l-0 opacity-0 pointer-events-none'
        }`}
      >
        <div className="w-[324px] h-full flex flex-col">
          <div className="grid grid-cols-3 hairline-b text-[12.5px]">
            {(
              [
                { id: 'board', zh: '进度板', en: 'Progress' },
                { id: 'findings', zh: '成果', en: 'Findings' },
                { id: 'telemetry', zh: '遥测', en: 'Telemetry' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setRightTab(tab.id)}
                className={`py-3 transition cursor-pointer border-b-2 ${
                  rightTab === tab.id
                    ? 'border-[var(--accent-primary)] text-[var(--ink-primary)] font-medium'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {bi(tab.zh, tab.en)}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {rightTab === 'board' && (
              <>
                {latestPlan && (
                  <div className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                    <div className="flex items-center justify-between text-[12px] font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <ListChecks className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                        {bi('阶段计划', 'Task Plan')}
                        {latestPlan.replanCount > 0 && (
                          <span className="text-[10px] font-normal px-1.5 py-0.5 rounded bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                            {tf('调整 {count} 次', 'v{version}', {
                              count: latestPlan.replanCount,
                              version: latestPlan.replanCount + 1,
                            })}
                          </span>
                        )}
                      </span>
                      <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                        {latestPlan.steps.filter((s) => s.status === 'done').length}/{latestPlan.steps.length}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {latestPlan.steps.map((s) => (
                        <div key={s.id} className="text-[12px] space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{
                                background:
                                  s.status === 'done'
                                    ? 'var(--accent-ok)'
                                    : s.status === 'in_progress'
                                      ? 'var(--accent-primary)'
                                      : s.status === 'blocked'
                                        ? 'var(--accent-danger)'
                                        : 'var(--border-strong)',
                              }}
                            />
                            <span
                              className={
                                s.status === 'done'
                                  ? 'text-[var(--ink-muted)] line-through'
                                  : s.status === 'blocked'
                                    ? 'font-medium text-[var(--accent-danger)]'
                                    : 'font-medium text-[var(--ink-primary)]'
                              }
                            >
                              {s.title}
                            </span>
                          </div>
                          <div className="pl-3 text-[11px] text-[var(--ink-muted)]">{s.acceptanceCriteria}</div>
                          {s.notes && (
                            <div className="pl-3 text-[11px] text-[var(--accent-primary)] leading-snug">
                              {s.notes}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-[var(--ink-secondary)]">
                    {tf('持久化进度档案 ({count})', 'Pinned Notes ({count})', {
                      count: sessionLedger.length,
                    })}
                  </span>
                  {selectedSessionId && (
                    <button
                      type="button"
                      onClick={() => setShowAddLedger((v) => !v)}
                      className="text-[12px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      {showAddLedger ? bi('收起', 'Close') : bi('添加记录', 'Add')}
                    </button>
                  )}
                </div>

                {showAddLedger && (
                  <div className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 animate-modal-in">
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={ledgerKind}
                        onChange={(e) => setLedgerKind(e.target.value as LedgerKind)}
                        className="px-2 py-1.5 rounded-lg bg-[var(--bg-recessed)] text-[12px]"
                      >
                        <option value="experiment">{bi('关键指标', 'Metric / Run')}</option>
                        <option value="method">{bi('方案决策', 'Decision')}</option>
                        <option value="reviewer_point">{bi('待办与反馈', 'Action / Review')}</option>
                        <option value="negative_result">{bi('已知避坑', 'Avoid / Failed')}</option>
                      </select>
                      <input
                        type="text"
                        placeholder={bi('编号，如 STEP-1', 'Key (e.g. STEP-1)')}
                        value={ledgerKey}
                        onChange={(e) => setLedgerKey(e.target.value)}
                        className="px-2 py-1.5 rounded-lg bg-[var(--bg-recessed)] text-[12px] font-mono-tech"
                      />
                    </div>
                    <input
                      type="text"
                      placeholder={bi('标题', 'Title')}
                      value={ledgerTitle}
                      onChange={(e) => setLedgerTitle(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-recessed)] text-[12.5px]"
                    />
                    <textarea
                      rows={2}
                      placeholder={bi('记录关键细节，长对话压缩也不会遗忘', 'Details preserved across compaction')}
                      value={ledgerSummary}
                      onChange={(e) => setLedgerSummary(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-recessed)] text-[12px]"
                    />
                    <button
                      type="button"
                      onClick={handleAddLedgerItem}
                      className="w-full py-1.5 rounded-lg bg-[var(--ink-primary)] text-[var(--bg-surface)] text-[12px] font-medium btn-press cursor-pointer"
                    >
                      {bi('固定到进度板', 'Pin Entry')}
                    </button>
                  </div>
                )}

                {sessionLedger.length > 0 ? (
                  sessionLedger.map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-recessed)] text-[var(--ink-secondary)]">
                            {ledgerKindLabel(entry.kind)}
                          </span>
                          <span className="font-mono-tech text-[11px] text-[var(--accent-primary)] truncate">
                            {entry.key}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteLedger(entry.id)}
                          className="text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="text-[12.5px] font-medium">{entry.title}</div>
                      <p className="text-[11.5px] text-[var(--ink-secondary)] leading-relaxed m-0">{entry.summary}</p>
                    </div>
                  ))
                ) : (
                  <div className="text-center py-6 text-[12.5px] text-[var(--ink-muted)]">
                    {bi('暂无进度记录', 'No pinned notes yet')}
                  </div>
                )}

                {/* 隔离工作区子 Agent 沙箱变更审阅 */}
                <div className="pt-3 hairline-t space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] text-[var(--ink-secondary)] inline-flex items-center gap-1.5">
                      <Box className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                      {tf('隔离沙箱变更 ({count})', 'Sandbox Diffs ({count})', {
                        count: sessionSubagents.length,
                      })}
                    </span>
                    {selectedSessionId && (
                      <button
                        type="button"
                        onClick={() => setShowSpawnSubagent((v) => !v)}
                        className="text-[12px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        {showSpawnSubagent ? bi('收起', 'Close') : bi('发起隔离任务', 'Spawn Worker')}
                      </button>
                    )}
                  </div>

                  {showSpawnSubagent && (
                    <div className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 animate-modal-in">
                      <textarea
                        rows={2}
                        placeholder={bi(
                          '描述交由隔离沙箱子 Agent 原型验证或重构的任务（不会直接改动主工作区）...',
                          'Describe a task for an isolated workspace copy (main workspace stays untouched)...'
                        )}
                        value={subagentPrompt}
                        onChange={(e) => setSubagentPrompt(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-recessed)] text-[12px] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={spawningSubagent || !subagentPrompt.trim()}
                        onClick={() => void handleSpawnSubagent()}
                        className="w-full py-1.5 rounded-lg bg-[var(--ink-primary)] text-[var(--bg-surface)] text-[12px] font-medium disabled:opacity-40 btn-press cursor-pointer"
                      >
                        {spawningSubagent
                          ? bi('沙箱执行中...', 'Running in sandbox...')
                          : bi('在隔离沙箱中执行', 'Run in Isolated Sandbox')}
                      </button>
                    </div>
                  )}

                  {sessionSubagents.map((sub) => {
                    const diffOpen = Boolean(expandedSubagentDiff[sub.id]);
                    const statusBadge =
                      sub.status === 'applied'
                        ? { label: bi('已合并', 'Applied'), color: 'var(--accent-ok)', bg: 'var(--accent-ok-soft)' }
                        : sub.status === 'discarded'
                          ? { label: bi('已丢弃', 'Discarded'), color: 'var(--ink-muted)', bg: 'var(--bg-recessed)' }
                          : sub.status === 'failed'
                            ? { label: bi('失败', 'Failed'), color: 'var(--accent-danger)', bg: 'var(--accent-danger-soft)' }
                            : { label: bi('待审阅', 'Review'), color: 'var(--accent-warn)', bg: 'var(--accent-warn-soft)' };
                    return (
                      <div
                        key={sub.id}
                        className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-medium truncate">{sub.title}</span>
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded font-medium shrink-0"
                            style={{ background: statusBadge.bg, color: statusBadge.color }}
                          >
                            {statusBadge.label}
                          </span>
                        </div>
                        {sub.summary && (
                          <p className="text-[11.5px] text-[var(--ink-secondary)] leading-relaxed m-0">
                            {sub.summary}
                          </p>
                        )}
                        {sub.diffs.length > 0 && (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSubagentDiff((prev) => ({ ...prev, [sub.id]: !diffOpen }))
                              }
                              className="inline-flex items-center gap-1 text-[11.5px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                            >
                              <FileDiff className="w-3.5 h-3.5" />
                              {tf('{count} 个文件变更', '{count} file diff(s)', { count: sub.diffs.length })}
                              <ChevronRight
                                className={`w-3 h-3 transition-transform ${diffOpen ? 'rotate-90' : ''}`}
                              />
                            </button>
                            {diffOpen && (
                              <div className="space-y-2 max-h-56 overflow-y-auto">
                                {sub.diffs.map((d) => (
                                  <div
                                    key={d.path}
                                    className="rounded-lg border border-[var(--border-subtle)] overflow-hidden"
                                  >
                                    <div className="px-2 py-1 bg-[var(--bg-recessed)] flex items-center justify-between text-[11px] font-mono-tech">
                                      <span className="truncate">{d.path}</span>
                                      <span className="shrink-0">
                                        <span className="text-[var(--accent-ok)]">+{d.additions}</span>{' '}
                                        <span className="text-[var(--accent-danger)]">-{d.deletions}</span>
                                      </span>
                                    </div>
                                    <pre className="p-2 text-[10.5px] font-mono-tech leading-snug overflow-x-auto m-0 bg-[var(--bg-surface)]">
                                      {d.unifiedDiff.split('\n').map((line, i) => (
                                        <div
                                          key={i}
                                          className={
                                            line.startsWith('+') && !line.startsWith('+++')
                                              ? 'text-[var(--accent-ok)]'
                                              : line.startsWith('-') && !line.startsWith('---')
                                                ? 'text-[var(--accent-danger)]'
                                                : 'text-[var(--ink-muted)]'
                                          }
                                        >
                                          {line}
                                        </div>
                                      ))}
                                    </pre>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        {sub.status === 'completed' && (
                          <div className="flex items-center gap-1.5 pt-1">
                            <button
                              type="button"
                              onClick={() => void handleApplySubagent(sub.id)}
                              className="flex-1 py-1.5 rounded-lg bg-[var(--accent-ok)] text-white text-[11.5px] font-medium btn-press cursor-pointer"
                            >
                              {bi('采纳合并', 'Apply Diff')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDiscardSubagent(sub.id)}
                              className="px-3 py-1.5 rounded-lg bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--accent-danger)] text-[11.5px] cursor-pointer"
                            >
                              {bi('丢弃', 'Discard')}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {rightTab === 'findings' && (
              <>
                {sessionFindings.length > 0 ? (
                  sessionFindings.map((f) => {
                    const st = tierStyle(f.tier);
                    return (
                      <div
                        key={f.id}
                        className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className="text-[11px] px-2 py-0.5 rounded-md font-medium"
                            style={{ background: st.bg, color: st.color }}
                          >
                            {st.label}
                          </span>
                          <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                            {f.id} · {f.meanOverall}
                          </span>
                        </div>
                        <div className="text-[13px] font-medium leading-snug">{f.title}</div>
                        <p className="text-[12px] text-[var(--ink-secondary)] leading-relaxed m-0">{f.abstract}</p>
                        <div className="flex items-center justify-between text-[11px] text-[var(--ink-muted)] pt-1">
                          <span>
                            {bi('相关性', 'Rel')} {f.meanMainRelevance} · {bi('被引', 'Cited')} {f.citationCount}
                          </span>
                          {f.demotedFromMain && (
                            <span className="text-[var(--accent-warn)]">{bi('预算降级', 'Demoted')}</span>
                          )}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="text-center py-10 space-y-2 text-[12.5px] text-[var(--ink-muted)]">
                    <Award className="w-6 h-6 mx-auto opacity-35" />
                    <div>{bi('暂无评审成果', 'No findings yet')}</div>
                  </div>
                )}
              </>
            )}

            {rightTab === 'telemetry' && (
              <>
                <div className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-[var(--ink-secondary)] inline-flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-[var(--accent-primary)]" /> {bi('上下文占用', 'Context')}
                    </span>
                    <span className="font-mono-tech text-[11.5px]">
                      {activeItem
                        ? `${activeItem.run.contextBudget.totalTokens} / ${activeItem.run.contextBudget.maxTokens}`
                        : '0 / 128000'}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-recessed)] overflow-hidden flex">
                    {activeItem && (
                      <>
                        <div
                          style={{
                            width: `${Math.min(100, (activeItem.run.contextBudget.ragTokens / activeItem.run.contextBudget.maxTokens) * 100)}%`,
                            background: 'var(--accent-rag)',
                          }}
                        />
                        <div
                          style={{
                            width: `${Math.min(100, (activeItem.run.contextBudget.memoryTokens / activeItem.run.contextBudget.maxTokens) * 100)}%`,
                            background: 'var(--accent-ok)',
                          }}
                        />
                        <div
                          style={{
                            width: `${Math.min(100, (activeItem.run.contextBudget.toolTokens / activeItem.run.contextBudget.maxTokens) * 100)}%`,
                            background: 'var(--accent-signal)',
                          }}
                        />
                      </>
                    )}
                  </div>
                  {activeItem && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {activeItem.run.contextBudget.prefixHash && (
                        <span className="font-mono-tech text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]">
                          KV #{activeItem.run.contextBudget.prefixHash}
                          {(activeItem.run.contextBudget.actualCachedTokens ?? 0) > 0
                            ? ` · ${activeItem.run.contextBudget.actualCachedTokens}t`
                            : activeItem.run.contextBudget.estimatedCostSavedPct
                              ? ` · -${activeItem.run.contextBudget.estimatedCostSavedPct}%`
                              : ''}
                        </span>
                      )}
                      {(activeItem.run.contextBudget.compactedCount ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => setTelemetrySub('context')}
                          className="font-mono-tech text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-rag-soft)] text-[var(--accent-rag)] cursor-pointer"
                        >
                          {tf('已压缩 {count} 次', 'Compacted {count}x', {
                            count: activeItem.run.contextBudget.compactedCount,
                          })}
                        </button>
                      )}
                      {((activeItem.run.contextBudget.maskedObservations ?? 0) > 0 ||
                        (activeItem.run.contextBudget.offloadedArtifacts ?? 0) > 0) && (
                        <span className="font-mono-tech text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-signal-soft)] text-[var(--accent-signal)]">
                          {tf(
                            '折叠 {masked} · 归档 {offloaded}',
                            'Mask {masked} · Offload {offloaded}',
                            {
                              masked: activeItem.run.contextBudget.maskedObservations ?? 0,
                              offloaded: activeItem.run.contextBudget.offloadedArtifacts ?? 0,
                            }
                          )}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="inline-flex w-full rounded-xl p-1 bg-[var(--bg-recessed)] text-[11.5px]">
                  {(
                    [
                      { id: 'context', zh: '上下文', en: 'Context' },
                      { id: 'rag', zh: '引用', en: 'Citations' },
                      { id: 'memory', zh: '记忆', en: 'Memory' },
                      { id: 'checkpoints', zh: '检查点', en: 'Forks' },
                    ] as const
                  ).map((sub) => (
                    <button
                      key={sub.id}
                      onClick={() => setTelemetrySub(sub.id)}
                      className={`flex-1 py-1 rounded-lg cursor-pointer transition ${
                        telemetrySub === sub.id
                          ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium'
                          : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {bi(sub.zh, sub.en)}
                    </button>
                  ))}
                </div>

                {!activeItem ? (
                  <div className="text-[12.5px] text-[var(--ink-muted)] text-center py-8">
                    {bi('暂无运行遥测', 'No telemetry yet')}
                  </div>
                ) : telemetrySub === 'context' ? (
                  <div className="space-y-3">
                    {/* 本轮动态激活技能 */}
                    {(activeItem.run.skillActivations?.length ?? 0) > 0 && (
                      <div className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-medium text-[var(--ink-primary)] inline-flex items-center gap-1.5">
                            <BookOpen className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                            {bi('动态激活技能', 'Active Skills')}
                          </span>
                          <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                            {activeItem.run.skillActivations!.length}
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          {activeItem.run.skillActivations!.map((act, idx) => (
                            <div
                              key={`${act.skillName}_${idx}`}
                              className="rounded-lg px-2.5 py-1.5 bg-[var(--bg-recessed)] text-[11.5px] space-y-0.5"
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="font-mono-tech font-medium text-[var(--ink-primary)] truncate">
                                  {act.skillName}
                                </span>
                                <span className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] shrink-0">
                                  L{act.loadedLevel} · {Math.round(act.score * 100)}%
                                </span>
                              </div>
                              <div className="text-[11px] text-[var(--ink-secondary)] leading-snug">
                                {act.reason}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 压缩后摘要展示区 */}
                    <div className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-medium text-[var(--ink-primary)]">
                          {bi('上下文压缩摘要', 'Compaction Summary')}
                        </span>
                        <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                          {activeContextDiag && activeContextDiag.compactionEntries.length > 0
                            ? tf('已压缩 {count} 次', 'Compacted {count}x', {
                                count:
                                  activeItem.run.contextBudget.compactedCount ||
                                  activeContextDiag.compactionEntries.length,
                              })
                            : bi('未触发压缩', 'Not compacted')}
                        </span>
                      </div>
                      {activeContextDiag && activeContextDiag.compactionEntries.length > 0 ? (
                        <div className="space-y-2">
                          {activeContextDiag.compactionEntries.map((ce) => (
                            <div
                              key={ce.id}
                              className="rounded-lg p-2.5 bg-[var(--bg-recessed)] border border-[var(--border-subtle)] space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-medium text-[var(--accent-rag)] truncate">{ce.title}</span>
                                <button
                                  type="button"
                                  onClick={() => handleCopyMarkdown(ce.id, ce.summaryText)}
                                  className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer shrink-0"
                                  title={bi('复制压缩摘要', 'Copy summary')}
                                >
                                  {copiedRunId === ce.id ? (
                                    <Check className="w-3 h-3 text-[var(--accent-ok)]" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              </div>
                              <pre className="font-mono-tech text-[11px] leading-relaxed whitespace-pre-wrap break-words text-[var(--ink-primary)] m-0 max-h-56 overflow-auto">
                                {ce.summaryText}
                              </pre>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11.5px] text-[var(--ink-secondary)] leading-relaxed">
                          {tf(
                            '当前窗口占用 {pct}%，尚未达到自动压缩阈值。',
                            'Window utilization is {pct}%; auto-compaction has not triggered.',
                            { pct: activeItem.run.contextBudget.utilizationPct }
                          )}
                          {((activeItem.run.contextBudget.maskedObservations ?? 0) > 0 ||
                            (activeItem.run.contextBudget.offloadedArtifacts ?? 0) > 0) && (
                            <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
                              {tf(
                                '已折叠 {masked} 条旧工具输出、归档 {offloaded} 份大产物（节省约 {saved} tokens）。',
                                'Masked {masked} older tool outputs and offloaded {offloaded} artifacts (~{saved} tokens saved).',
                                {
                                  masked: activeItem.run.contextBudget.maskedObservations ?? 0,
                                  offloaded: activeItem.run.contextBudget.offloadedArtifacts ?? 0,
                                  saved: activeItem.run.contextBudget.savedTokens ?? 0,
                                }
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 模型实际看到的上下文快照（直接解析最新原始请求体） */}
                    {activeContextDiag?.latestWire && (
                      <div className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-medium text-[var(--ink-primary)]">
                            {bi('最新一轮模型上下文', 'Active Model Context')}
                          </span>
                          <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                            {activeContextDiag.latestWire.messageCount} {bi('条消息', 'msgs')}
                          </span>
                        </div>

                        <div className="space-y-1">
                          <div className="text-[11px] text-[var(--ink-muted)]">
                            {bi('传入模型的用户指令', 'User Prompts Visible to Model')}
                          </div>
                          {activeContextDiag.latestWire.userPrompts.length > 0 ? (
                            <div className="space-y-1">
                              {activeContextDiag.latestWire.userPrompts.map((up, idx) => (
                                <div
                                  key={idx}
                                  className="text-[11.5px] px-2 py-1.5 rounded-lg bg-[var(--bg-recessed)] text-[var(--ink-primary)] leading-snug break-words"
                                >
                                  <span className="font-mono-tech text-[10.5px] text-[var(--ink-muted)] mr-1.5">
                                    #{idx + 1}
                                  </span>
                                  {up}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="text-[11.5px] text-[var(--ink-muted)]">-</div>
                          )}
                        </div>

                        {activeContextDiag.latestWire.injectedMemories.length > 0 && (
                          <div className="space-y-1 pt-1 hairline-t">
                            <div className="text-[11px] text-[var(--accent-ok)] font-medium">
                              {bi('已注入长期记忆', 'Injected Memories')} ({activeContextDiag.latestWire.injectedMemories.length})
                            </div>
                            {activeContextDiag.latestWire.injectedMemories.map((mem, idx) => (
                              <div
                                key={idx}
                                className="text-[11px] px-2 py-1 rounded bg-[var(--accent-ok-soft)] text-[var(--ink-primary)] break-words"
                              >
                                {mem}
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="pt-1 hairline-t flex items-center justify-between">
                          <button
                            type="button"
                            onClick={() => setShowWireMessages((v) => !v)}
                            className="text-[11.5px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                          >
                            {showWireMessages
                              ? bi('收起消息序列', 'Hide message list')
                              : bi('展开消息序列明细', 'Inspect message stack')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setWireModalRunId(activeItem.run.id)}
                            className="text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Code2 className="w-3 h-3" /> {bi('原始报文', 'Raw Wire')}
                          </button>
                        </div>

                        {showWireMessages && (
                          <div className="space-y-1 max-h-64 overflow-y-auto pt-1">
                            {activeContextDiag.latestWire.messagesPreview.map((mp) => (
                              <div
                                key={mp.index}
                                className="rounded-lg px-2 py-1.5 bg-[var(--bg-recessed)] text-[11px] space-y-0.5"
                              >
                                <div className="flex items-center justify-between gap-1 font-mono-tech text-[10px]">
                                  <span className="text-[var(--ink-secondary)]">
                                    [{mp.index}] {mp.role}
                                  </span>
                                  <span className="inline-flex items-center gap-1 text-[var(--ink-muted)]">
                                    {mp.compacted && (
                                      <span className="px-1 rounded bg-[var(--accent-rag-soft)] text-[var(--accent-rag)]">
                                        {bi('压缩摘要', 'Compacted')}
                                      </span>
                                    )}
                                    {mp.masked && (
                                      <span className="px-1 rounded bg-[var(--accent-signal-soft)] text-[var(--accent-signal)]">
                                        {bi('已折叠', 'Masked')}
                                      </span>
                                    )}
                                    <span>{mp.chars}c</span>
                                  </span>
                                </div>
                                <div className="text-[var(--ink-primary)] line-clamp-2 break-words">
                                  {mp.preview || '""'}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : telemetrySub === 'rag' ? (
                  activeItem.run.ragSnapshot ? (
                    activeItem.run.ragSnapshot.results.map((chunk) => (
                      <div
                        key={chunk.chunkId}
                        className={`rounded-xl p-3 border text-[12px] space-y-1 ${
                          chunk.quarantined
                            ? 'border-[var(--accent-danger)] bg-[var(--accent-danger-soft)]'
                            : highlightedCitation === chunk.citationId
                              ? 'border-[var(--accent-rag)] bg-[var(--accent-rag-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          {chunk.quarantined ? (
                            <span className="text-[11px] font-medium text-[var(--accent-danger)] inline-flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" /> {bi('已隔离', 'Quarantined')}
                            </span>
                          ) : (
                            <span className="font-mono-tech text-[11px] font-semibold text-[var(--accent-rag)]">
                              [{chunk.citationId}] {Math.min(100, Math.round(chunk.rerankScore * 100))}%
                            </span>
                          )}
                          <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{chunk.tokenCount}t</span>
                        </div>
                        <div className="font-medium text-[var(--ink-primary)]">{chunk.documentTitle}</div>
                        <p className="text-[11.5px] text-[var(--ink-secondary)] line-clamp-3 m-0">{chunk.content}</p>
                      </div>
                    ))
                  ) : (
                    <div className="text-[12.5px] text-[var(--ink-muted)] text-center py-6">
                      {bi('未命中知识库文档', 'No retrieved chunks')}
                    </div>
                  )
                ) : telemetrySub === 'memory' ? (
                  activeItem.run.memoryDecisions.map((m) => (
                    <div
                      key={m.memoryId}
                      className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className="font-mono-tech text-[11px] px-1.5 py-0.5 rounded font-medium"
                          style={{
                            background:
                              m.verdict === 'ADMIT'
                                ? 'var(--accent-ok-soft)'
                                : m.verdict === 'ABSTAIN'
                                  ? 'var(--accent-warn-soft)'
                                  : 'var(--accent-danger-soft)',
                            color:
                              m.verdict === 'ADMIT'
                                ? 'var(--accent-ok)'
                                : m.verdict === 'ABSTAIN'
                                  ? 'var(--accent-warn)'
                                  : 'var(--accent-danger)',
                          }}
                        >
                          {m.verdict} · {Math.round(m.compositeScore * 100)}%
                        </span>
                        <span className="text-[11px] text-[var(--ink-muted)]">{m.tier}</span>
                      </div>
                      <div className="text-[12.5px] font-medium">{m.title}</div>
                      <div className="text-[11.5px] text-[var(--ink-secondary)]">{m.reason}</div>
                    </div>
                  ))
                ) : (
                  activeItem.checkpoints.map((cp) => (
                    <div
                      key={cp.stepIndex}
                      className="rounded-xl p-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between"
                    >
                      <span className="font-mono-tech text-[12px]">
                        {tf('检查点 #{step}', 'Checkpoint #{step}', { step: cp.stepIndex })}
                      </span>
                      <button
                        onClick={() => openForkModal(activeItem.run, cp.stepIndex)}
                        className="text-[12px] px-2.5 py-1 rounded-lg bg-[var(--accent-signal-soft)] text-[var(--accent-signal)] font-medium cursor-pointer"
                      >
                        {bi('分叉', 'Fork')}
                      </button>
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        </div>
      </aside>

      {/* 开启「完全权限」危险警示确认弹窗 */}
      {showFullAccessWarn && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-backdrop-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowFullAccessWarn(false);
          }}
        >
          <div className="popover-surface rounded-2xl w-full max-w-md p-6 space-y-4 animate-modal-in">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-[16px] font-semibold text-[var(--ink-primary)] m-0">
                  {bi('确认开启「完全权限」模式？', 'Enable Full Access Mode?')}
                </h3>
                <p className="text-[13px] text-[var(--ink-secondary)] leading-relaxed m-0">
                  {bi(
                    '此模式下，智能体在写入文件或调用外部接口前不再弹出人工审批确认，也不经安全裁决模型拦截。仅建议在可信的本地测试工作区中使用。',
                    'In Full Access mode, file writes and external tool mutations run without confirmation prompts. Only use inside trusted sandboxes.'
                  )}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowFullAccessWarn(false)}
                className="px-4 py-2 rounded-xl text-[13px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] btn-press cursor-pointer"
              >
                {bi('取消', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPermissionMode('full_access');
                  setShowFullAccessWarn(false);
                }}
                className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-danger)] text-white btn-press cursor-pointer"
              >
                {bi('确认开启完全权限', 'Confirm Full Access')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 检查点分叉弹窗 */}
      {forkTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-backdrop-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) setForkTarget(null);
          }}
        >
          <div className="popover-surface rounded-2xl w-full max-w-md p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-[15px]">
                <GitBranch className="w-4 h-4 text-[var(--accent-signal)]" />
                {tf('从第 {step} 步分叉', 'Fork @ Step {step}', { step: forkTarget.stepIndex })}
              </div>
              <button onClick={() => setForkTarget(null)} className="text-[var(--ink-muted)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                  {bi('分支说明', 'Branch Note')}
                </label>
                <input
                  type="text"
                  value={forkNote}
                  onChange={(e) => setForkNote(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                />
              </div>

              <div>
                <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                  {bi('注入反事实条件', 'Counterfactual Observation')}
                </label>
                <textarea
                  rows={3}
                  placeholder={bi('可选：输入新的假设前提...', 'Optional premise...')}
                  value={forkObservation}
                  onChange={(e) => setForkObservation(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                />
              </div>

              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--bg-recessed)]">
                  <span className="text-[12.5px]">{bi('知识库检索', 'Knowledge Retrieval')}</span>
                  <ToggleSwitch size="sm" checked={forkEnableRag} onChange={setForkEnableRag} label={bi('知识库检索', 'Knowledge Retrieval')} />
                </div>
                <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--bg-recessed)]">
                  <span className="text-[12.5px]">{bi('记忆校验', 'Memory Gate')}</span>
                  <ToggleSwitch size="sm" checked={forkEnableMemory} onChange={setForkEnableMemory} label={bi('记忆校验', 'Memory Gate')} />
                </div>
                <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--bg-recessed)]">
                  <span className="text-[12.5px]">{bi('写入审批', 'Write Approval')}</span>
                  <ToggleSwitch size="sm" checked={forkStrictPolicy} onChange={setForkStrictPolicy} label={bi('写入审批', 'Write Approval')} />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setForkTarget(null)}
                className="px-4 py-2 rounded-xl text-[13px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] btn-press cursor-pointer"
              >
                {bi('取消', 'Cancel')}
              </button>
              <button
                onClick={handleExecuteFork}
                className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-signal)] text-white inline-flex items-center gap-1.5 btn-press cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5" /> {bi('创建分支', 'Fork')}
              </button>
            </div>
          </div>
        </div>
      )}
      {wireModalRunId !== undefined && selectedSessionId && (
        <WireInspectorModal
          sessionId={selectedSessionId}
          focusRunId={wireModalRunId}
          onClose={() => setWireModalRunId(undefined)}
        />
      )}
    </div>
  );
};

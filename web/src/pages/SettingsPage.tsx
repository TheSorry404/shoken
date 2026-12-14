import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  FileUp,
  FlaskConical,
  Globe,
  Network,
  PanelLeft,
  Plus,
  RefreshCw,
  Save,
  Sliders,
  Trash2,
  User,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { captureClientContext } from '../lib/client-context';
import { SUPPORTED_LANGUAGES, translateFormat, useI18n } from '../lib/i18n';
import { ROLE_PRESETS, USE_CASE_OPTIONS } from '../lib/onboarding';
import { PROVIDER_PRESETS } from '../lib/providers';
import { ProviderLogo } from '../components/ProviderLogo';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { GITHUB_REPO_SLUG, GITHUB_REPO_URL, GitHubIcon } from '../components/GitHubLink';
import { RagLabPage } from './RagLabPage';
import { MemoryCortexPage } from './MemoryCortexPage';
import { EvalDiffPage } from './EvalDiffPage';
import type {
  InstructionFile,
  ModelContextMetadata,
  NetworkProxyStatus,
  NetworkProxyTestResult,
  ProviderTestResult,
  ProviderType,
  ProxyMode,
  ReplyLanguage,
  SavedProviderProfile,
  SettingsPayload,
  UiLanguage,
  VectorBackendType,
  VectorStoreHealth,
} from '../lib/types';

function formatContextWindowShort(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / (tokens === 1_048_576 || tokens === 2_097_152 ? 1_048_576 : 1_000_000);
    return `${Number(m.toFixed(1))}M`;
  }
  if (tokens % 1024 === 0 && tokens % 1000 !== 0 && tokens >= 8192) {
    return `${tokens / 1024}K`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}K`;
  }
  return String(tokens);
}

export type SettingsNavShortcut =
  | { kind: 'general'; sub: 'profile' | 'language' | 'network' | 'runtime' | 'instructions' }
  | { kind: 'retrieval'; sub: 'vector' | 'embedding' }
  | { kind: 'data'; sub: 'rag' | 'memory' }
  | { kind: 'eval' }
  | { kind: 'provider'; id: string };

type SectionId = 'providers' | 'runtime' | 'profile' | 'language' | 'network' | 'instructions' | 'knowledge' | 'eval';
type KnowledgeSubTab = 'rag' | 'memory' | 'vectors';

const CONTEXT_PRESETS = [
  { label: '32K', value: 32768 },
  { label: '64K', value: 65536 },
  { label: '128K', value: 128000 },
  { label: '256K', value: 256000 },
  { label: '1M', value: 1000000 },
];

const STEP_PRESETS = [12, 24, 50, 100];

interface SettingsPageProps {
  sidebarOpen?: boolean;
  onOpenSidebar?: () => void;
  theme: 'paper' | 'obsidian';
  onThemeChange: (t: 'paper' | 'obsidian') => void;
  onRefreshHealth: () => void;
  onUiLanguageChange: (lang: UiLanguage) => void;
  shortcut?: SettingsNavShortcut | null;
  onConsumeShortcut?: () => void;
  onRestartOnboarding?: () => void;
  onProfileChanged?: () => void;
  initialDiffPair?: { a: string; b: string } | null;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  sidebarOpen = true,
  onOpenSidebar,
  theme,
  onThemeChange,
  onRefreshHealth,
  onUiLanguageChange,
  shortcut,
  onConsumeShortcut,
  onRestartOnboarding,
  onProfileChanged,
  initialDiffPair = null,
}) => {
  const { bi, tf } = useI18n();
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [profiles, setProfiles] = useState<SavedProviderProfile[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string>('demo');

  const [section, setSection] = useState<SectionId>('providers');
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [knowledgeTab, setKnowledgeTab] = useState<KnowledgeSubTab>('rag');

  // Provider detail draft
  const [draftName, setDraftName] = useState('');
  const [draftProtocol, setDraftProtocol] = useState<ProviderType>('demo');
  const [draftApiBase, setDraftApiBase] = useState('');
  const [draftApiKey, setDraftApiKey] = useState('');
  const [draftModel, setDraftModel] = useState('');
  const [draftTemp, setDraftTemp] = useState<number | null>(null);
  const [draftCtx, setDraftCtx] = useState<number | null>(null);
  const [draftSteps, setDraftSteps] = useState<number | null>(null);
  const [isCustomDraft, setIsCustomDraft] = useState(false);

  const [showKey, setShowKey] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Custom provider modal
  const [showAddCustom, setShowAddCustom] = useState(false);
  const [customIdInput, setCustomIdInput] = useState('');
  const [customNameInput, setCustomNameInput] = useState('');
  const [customProtocolInput, setCustomProtocolInput] = useState<'openai' | 'anthropic'>('openai');

  // Test & live models sync
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
  const [fetchedModelMeta, setFetchedModelMeta] = useState<
    Record<string, Record<string, ModelContextMetadata>>
  >({});
  const [autoFilledCtxInfo, setAutoFilledCtxInfo] = useState<{
    tokens: number;
    source: 'api' | 'catalog';
  } | null>(null);
  const [syncingModels, setSyncingModels] = useState(false);
  const [syncingTitleModels, setSyncingTitleModels] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Vector store test & reindex
  const [testingVector, setTestingVector] = useState(false);
  const [vectorHealth, setVectorHealth] = useState<VectorStoreHealth | null>(null);
  const [reindexing, setReindexing] = useState(false);

  // Instruction files
  const [draggingInstr, setDraggingInstr] = useState(false);
  const [previewInstrId, setPreviewInstrId] = useState<string | null>(null);
  const instrFileInputRef = useRef<HTMLInputElement | null>(null);

  // Network & Proxy
  const [networkStatus, setNetworkStatus] = useState<NetworkProxyStatus | null>(null);
  const [draftProxyMode, setDraftProxyMode] = useState<ProxyMode>('direct');
  const [draftProxyUrl, setDraftProxyUrl] = useState('');
  const [draftProxyBypass, setDraftProxyBypass] = useState('localhost,127.0.0.1,::1,local.shoken.app');
  const [proxyTestTarget, setProxyTestTarget] = useState('https://api.github.com');
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<NetworkProxyTestResult | null>(null);
  const [savingProxy, setSavingProxy] = useState(false);
  const [refreshingProxy, setRefreshingProxy] = useState(false);
  const [proxySaveError, setProxySaveError] = useState<string | null>(null);

  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const customProfiles = useMemo(
    () => profiles.filter((p) => p.custom && !PROVIDER_PRESETS.some((pr) => pr.id === p.id)),
    [profiles]
  );

  const cloudPresets = useMemo(() => PROVIDER_PRESETS.filter((p) => p.tier === 'cloud'), []);
  const localPresets = useMemo(() => PROVIDER_PRESETS.filter((p) => p.tier !== 'cloud'), []);

  const showToast = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 2400);
  };

  const openProviderEditor = (
    id: string,
    allProfiles: SavedProviderProfile[],
    currentSettings: SettingsPayload
  ) => {
    const saved = allProfiles.find((p) => p.id === id);
    const preset = PROVIDER_PRESETS.find((p) => p.id === id);

    setSection('providers');
    setEditingProviderId(id);
    setTestResult(null);
    setAutoFilledCtxInfo(null);
    setSyncMessage(null);
    setShowKey(false);

    if (saved) {
      setDraftName(saved.name);
      setDraftProtocol(saved.protocol);
      setDraftApiBase(saved.apiBase);
      setDraftApiKey(saved.apiKey);
      setDraftModel(saved.model);
      setDraftTemp(saved.temperature ?? null);
      setDraftCtx(saved.maxContextTokens ?? null);
      setDraftSteps(saved.defaultMaxSteps ?? null);
      setIsCustomDraft(Boolean(saved.custom && !preset));
      return;
    }

    if (preset) {
      const matchesActive = currentSettings.providerPreset === preset.id;
      setDraftName(bi(preset.name, preset.nameEn));
      setDraftProtocol(preset.protocol);
      setDraftApiBase(matchesActive ? currentSettings.apiBase : preset.apiBase);
      setDraftApiKey(matchesActive ? currentSettings.apiKey : '');
      setDraftModel(matchesActive ? currentSettings.model : preset.defaultModel);
      setDraftTemp(null);
      setDraftCtx(null);
      setDraftSteps(null);
      setIsCustomDraft(false);
    }
  };

  const applyShortcut = (
    sc: SettingsNavShortcut,
    allProfiles: SavedProviderProfile[],
    currentSettings: SettingsPayload
  ) => {
    if (sc.kind === 'provider') {
      openProviderEditor(sc.id, allProfiles, currentSettings);
    } else if (sc.kind === 'data') {
      setSection('knowledge');
      setKnowledgeTab(sc.sub === 'memory' ? 'memory' : 'rag');
    } else if (sc.kind === 'retrieval') {
      setSection('knowledge');
      setKnowledgeTab('vectors');
    } else if (sc.kind === 'general') {
      setSection(sc.sub);
    } else if (sc.kind === 'eval') {
      setSection('eval');
    }
  };

  useEffect(() => {
    api.getSettings().then((res) => {
      setSettings(res.settings);
      setProfiles(res.profiles);
      if (res.networkStatus) setNetworkStatus(res.networkStatus);
      setDraftProxyMode(res.settings.proxyMode ?? 'direct');
      setDraftProxyUrl(res.settings.proxyUrl ?? '');
      setDraftProxyBypass(res.settings.proxyBypass ?? 'localhost,127.0.0.1,::1,local.shoken.app');
      const active =
        res.settings.providerPreset ||
        PROVIDER_PRESETS.find((p) => p.apiBase && p.apiBase === res.settings.apiBase)?.id ||
        res.settings.provider;
      setActiveProviderId(active);
      if (shortcut) {
        applyShortcut(shortcut, res.profiles, res.settings);
        onConsumeShortcut?.();
      }
    });
  }, []);

  useEffect(() => {
    if (!shortcut || !settings) return;
    applyShortcut(shortcut, profiles, settings);
    onConsumeShortcut?.();
  }, [shortcut]);

  const currentPreset = editingProviderId ? PROVIDER_PRESETS.find((p) => p.id === editingProviderId) ?? null : null;
  const currentSavedProfile = editingProviderId ? profileById.get(editingProviderId) ?? null : null;

  const persistSettings = async (patch: Partial<SettingsPayload>, toastMsg?: string) => {
    if (!settings) return;
    setSettings({ ...settings, ...patch });
    if (patch.uiLanguage) onUiLanguageChange(patch.uiLanguage);
    const res = await api.updateSettings(patch);
    setSettings(res.settings);
    if (res.networkStatus) setNetworkStatus(res.networkStatus);
    onRefreshHealth();
    onProfileChanged?.();
    if (toastMsg) showToast(toastMsg);
  };

  const handleSaveProfile = async (activate: boolean) => {
    if (!settings || !editingProviderId) return;
    if (!draftModel.trim()) {
      showToast(bi('请先填写模型 ID', 'Model ID is required'));
      return;
    }
    const res = await api.saveProviderProfile(editingProviderId, {
      name: draftName.trim() || editingProviderId,
      protocol: draftProtocol,
      apiBase: draftApiBase,
      apiKey: draftApiKey,
      model: draftModel,
      temperature: draftTemp,
      maxContextTokens: draftCtx,
      defaultMaxSteps: draftSteps,
      custom: isCustomDraft,
      activate,
    });
    setProfiles(res.profiles);
    setSettings(res.settings);
    if (activate) {
      setActiveProviderId(editingProviderId);
      onRefreshHealth();
      onProfileChanged?.();
    }
    setDraftApiKey(res.profile.apiKey);
    showToast(activate ? bi('已保存并启用', 'Saved and activated') : bi('已保存配置', 'Saved configuration'));
  };

  const handleQuickActivate = async (p: SavedProviderProfile) => {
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
    setProfiles(res.profiles);
    setSettings(res.settings);
    setActiveProviderId(p.id);
    onRefreshHealth();
    onProfileChanged?.();
    showToast(tf('已切换至 {name}', 'Switched to {name}', { name: p.name }));
  };

  const handleDeleteSavedProfile = async () => {
    if (!currentSavedProfile) return;
    const res = await api.deleteProviderProfile(currentSavedProfile.id);
    setProfiles(res.profiles);
    setEditingProviderId(null);
    showToast(bi('已清除该配置', 'Removed saved configuration'));
  };

  const handleCreateCustom = () => {
    const cleanId = customIdInput
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-');
    if (!cleanId || !customNameInput.trim()) return;
    setShowAddCustom(false);
    setSection('providers');
    setEditingProviderId(cleanId);
    setDraftName(customNameInput.trim());
    setDraftProtocol(customProtocolInput);
    setDraftApiBase(customProtocolInput === 'anthropic' ? 'https://api.anthropic.com' : 'https://');
    setDraftApiKey('');
    setDraftModel('');
    setDraftTemp(null);
    setDraftCtx(null);
    setDraftSteps(null);
    setIsCustomDraft(true);
    setTestResult(null);
    setCustomIdInput('');
    setCustomNameInput('');
  };

  const handleTestConnection = async () => {
    if (testing || !editingProviderId) return;
    setTesting(true);
    setTestResult(null);
    setAutoFilledCtxInfo(null);
    try {
      const res = await api.testProviderConnection({
        presetId: editingProviderId,
        protocol: draftProtocol,
        apiBase: draftApiBase,
        apiKey: draftApiKey,
        model: draftModel,
      });
      setTestResult(res);
      if (res.ok && res.contextWindow) {
        const clamped = Math.max(4096, Math.min(2_000_000, Math.round(res.contextWindow)));
        setDraftCtx(clamped);
        setAutoFilledCtxInfo({
          tokens: clamped,
          source: res.contextWindowSource ?? 'api',
        });
      }
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : bi('连接失败', 'Connection failed'),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSyncLiveModels = async () => {
    if (syncingModels || !editingProviderId) return;
    setSyncingModels(true);
    setSyncMessage(null);
    try {
      const res = await api.fetchProviderModels({
        presetId: editingProviderId,
        protocol: draftProtocol,
        apiBase: draftApiBase,
        apiKey: draftApiKey,
      });
      if (res.models.length > 0) {
        setFetchedModels((prev) => ({ ...prev, [editingProviderId]: res.models }));
        if (res.modelMeta) {
          setFetchedModelMeta((prev) => ({ ...prev, [editingProviderId]: res.modelMeta! }));
          const activeMeta = res.modelMeta[draftModel];
          if (activeMeta?.contextWindow) {
            const clamped = Math.max(4096, Math.min(2_000_000, Math.round(activeMeta.contextWindow)));
            setDraftCtx(clamped);
            setAutoFilledCtxInfo({ tokens: clamped, source: activeMeta.source });
          }
        }
        setSyncMessage(tf('已同步 {count} 个模型', 'Synced {count} models', { count: res.models.length }));
      } else {
        setSyncMessage(bi('模型列表为空', 'Empty model list'));
      }
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : bi('拉取失败', 'Sync failed'));
    } finally {
      setSyncingModels(false);
    }
  };

  const handleSyncTitleModels = async () => {
    if (!settings || syncingTitleModels) return;
    const targetId = settings.titleGenProviderId || activeProviderId;
    const saved = profileById.get(targetId);
    const preset = PROVIDER_PRESETS.find((p) => p.id === targetId);
    const protocol = saved?.protocol ?? preset?.protocol ?? settings.provider;
    if (protocol === 'demo') return;
    setSyncingTitleModels(true);
    try {
      const res = await api.fetchProviderModels({
        presetId: targetId,
        protocol,
        apiBase: saved?.apiBase ?? preset?.apiBase ?? settings.apiBase,
        apiKey: saved?.apiKey ?? settings.apiKey,
      });
      if (res.models.length > 0) {
        setFetchedModels((prev) => ({ ...prev, [targetId]: res.models }));
        showToast(tf('已同步 {count} 个模型', 'Synced {count} models', { count: res.models.length }));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : bi('同步失败', 'Sync failed'));
    } finally {
      setSyncingTitleModels(false);
    }
  };

  const handleTestVector = async () => {
    if (!settings || testingVector) return;
    setTestingVector(true);
    setVectorHealth(null);
    try {
      const res = await api.testVectorStore({
        vectorBackend: settings.vectorBackend,
        qdrantUrl: settings.qdrantUrl,
        qdrantApiKey: settings.qdrantApiKey,
        qdrantCollection: settings.qdrantCollection,
      });
      setVectorHealth(res);
    } catch (err) {
      setVectorHealth({
        ok: false,
        backend: settings.vectorBackend,
        latencyMs: 0,
        detail: err instanceof Error ? err.message : bi('测试失败', 'Check failed'),
      });
    } finally {
      setTestingVector(false);
    }
  };

  const handleReindexNow = async () => {
    if (!settings || reindexing) return;
    setReindexing(true);
    try {
      await persistSettings({
        embedModel: settings.embedModel,
        embedApiBase: settings.embedApiBase,
        embedApiKey: settings.embedApiKey,
        vectorBackend: settings.vectorBackend,
        qdrantUrl: settings.qdrantUrl,
        qdrantApiKey: settings.qdrantApiKey,
        qdrantCollection: settings.qdrantCollection,
      });
      const stats = await api.reindexRag();
      showToast(tf('已重建索引（{count} 切片）', 'Re-indexed {count} chunks', { count: stats.chunkCount }));
    } finally {
      setReindexing(false);
    }
  };

  const handleImportInstructionFiles = async (fileList: FileList | File[]) => {
    if (!settings) return;
    const files = Array.from(fileList);
    const existing = [...(settings.instructionFiles ?? [])];
    let added = 0;

    for (const f of files) {
      if (f.size > 1024 * 1024) continue;
      const content = await f.text();
      if (!content.trim()) continue;
      const idx = existing.findIndex((x) => x.filename === f.name);
      const entry: InstructionFile = {
        id: idx >= 0 ? existing[idx]!.id : `ins_${Date.now().toString(36)}_${added}`,
        filename: f.name,
        content,
        enabled: true,
        updatedAt: new Date().toISOString(),
      };
      if (idx >= 0) existing[idx] = entry;
      else existing.push(entry);
      added += 1;
    }

    if (added > 0) {
      await persistSettings(
        { instructionFiles: existing },
        tf('已导入 {count} 份文件', 'Imported {count} file(s)', { count: added })
      );
      setPreviewInstrId(existing[existing.length - 1]?.id ?? null);
    }
  };

  const toggleInstructionFile = async (id: string) => {
    if (!settings) return;
    const updated = (settings.instructionFiles ?? []).map((f) =>
      f.id === id ? { ...f, enabled: !f.enabled } : f
    );
    await persistSettings({ instructionFiles: updated });
  };

  const removeInstructionFile = async (id: string) => {
    if (!settings) return;
    const updated = (settings.instructionFiles ?? []).filter((f) => f.id !== id);
    if (previewInstrId === id) setPreviewInstrId(null);
    await persistSettings({ instructionFiles: updated }, bi('已移除文件', 'Removed file'));
  };

  const handleRefreshNetworkStatus = async () => {
    if (refreshingProxy) return;
    setRefreshingProxy(true);
    try {
      const res = await api.getNetworkProxyStatus();
      setNetworkStatus(res.networkStatus);
    } finally {
      setRefreshingProxy(false);
    }
  };

  const handleSaveNetworkProxy = async () => {
    if (!settings || savingProxy) return;
    setSavingProxy(true);
    setProxySaveError(null);
    try {
      const res = await api.updateSettings({
        proxyMode: draftProxyMode,
        proxyUrl: draftProxyUrl,
        proxyBypass: draftProxyBypass,
      });
      setSettings(res.settings);
      if (res.networkStatus) setNetworkStatus(res.networkStatus);
      setDraftProxyMode(res.settings.proxyMode ?? 'direct');
      setDraftProxyUrl(res.settings.proxyUrl ?? '');
      setDraftProxyBypass(res.settings.proxyBypass ?? 'localhost,127.0.0.1,::1,local.shoken.app');
      showToast(bi('网络代理配置已生效', 'Network proxy settings applied'));
    } catch (err) {
      setProxySaveError(err instanceof Error ? err.message : bi('保存失败', 'Failed to save'));
    } finally {
      setSavingProxy(false);
    }
  };

  const handleTestNetworkProxy = async () => {
    if (testingProxy) return;
    setTestingProxy(true);
    setProxyTestResult(null);
    setProxySaveError(null);
    try {
      const res = await api.testNetworkProxy({
        proxyMode: draftProxyMode,
        proxyUrl: draftProxyUrl,
        proxyBypass: draftProxyBypass,
        targetUrl: proxyTestTarget.trim() || 'https://api.github.com',
      });
      setProxyTestResult(res);
    } catch (err) {
      setProxyTestResult({
        ok: false,
        targetUrl: proxyTestTarget.trim() || 'https://api.github.com',
        latencyMs: 0,
        viaProxy: false,
        proxyDisplayUrl: null,
        error: err instanceof Error ? err.message : bi('测试失败', 'Check failed'),
      });
    } finally {
      setTestingProxy(false);
    }
  };

  const handleAppendCnBypass = () => {
    const cnHosts = [
      'api.deepseek.com',
      'api.kimi.com',
      'dashscope.aliyuncs.com',
      'open.bigmodel.cn',
      'ark.cn-beijing.volces.com',
    ];
    const current = draftProxyBypass
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const seen = new Set(current.map((s) => s.toLowerCase()));
    const merged = [...current];
    for (const h of cnHosts) {
      if (!seen.has(h)) {
        seen.add(h);
        merged.push(h);
      }
    }
    setDraftProxyBypass(merged.join(','));
  };

  if (!settings) return null;

  const modelChoices = editingProviderId
    ? Array.from(
        new Set([
          ...(fetchedModels[editingProviderId] ?? []),
          ...(currentPreset?.models ?? []),
          ...(currentSavedProfile?.model ? [currentSavedProfile.model] : []),
        ])
      )
    : [];

  const titleTargetProviderId = settings.titleGenProviderId || activeProviderId;
  const titleTargetProfile = profileById.get(titleTargetProviderId) ?? null;
  const titleTargetPreset =
    PROVIDER_PRESETS.find((p) => p.id === titleTargetProviderId) ??
    (titleTargetProfile
      ? PROVIDER_PRESETS.find(
          (p) =>
            p.apiBase &&
            titleTargetProfile.apiBase &&
            p.apiBase.replace(/\/+$/, '') === titleTargetProfile.apiBase.replace(/\/+$/, '')
        ) ?? null
      : null);
  const titleModelChoices = Array.from(
    new Set(
      [
        ...(fetchedModels[titleTargetProviderId] ?? []),
        ...(titleTargetPreset?.models ?? []),
        ...(titleTargetProfile?.model ? [titleTargetProfile.model] : []),
        ...(settings.titleGenModel ? [settings.titleGenModel] : []),
      ].filter(Boolean)
    )
  );
  const titleTargetProtocol = titleTargetProfile?.protocol ?? titleTargetPreset?.protocol ?? settings.provider;
  const titleTargetDefaultModel = titleTargetProfile?.model || titleTargetPreset?.defaultModel || settings.model;

  const instrFiles = settings.instructionFiles ?? [];
  const enabledInstrCount = instrFiles.filter((f) => f.enabled).length;

  const navItems: Array<{ id: SectionId; zh: string; en: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'providers', zh: '模型服务商', en: 'Providers', icon: Cpu },
    { id: 'runtime', zh: '推理与标题', en: 'Inference', icon: Sliders },
    { id: 'profile', zh: '个人档案', en: 'Profile', icon: User },
    { id: 'language', zh: '语言与外观', en: 'Appearance', icon: Globe },
    { id: 'network', zh: '网络与代理', en: 'Network & Proxy', icon: Network },
    { id: 'instructions', zh: '全局指令', en: 'Instructions', icon: FileCode2 },
    { id: 'knowledge', zh: '知识与检索', en: 'Knowledge', icon: Database },
    { id: 'eval', zh: '能力评测', en: 'Evaluate', icon: FlaskConical },
  ];

  return (
    <div className="h-full flex overflow-hidden bg-[var(--bg-canvas)]">
      {/* 极简扁平 6 项设置侧栏 */}
      <aside className="w-[208px] shrink-0 hairline-r bg-[var(--bg-surface)] flex flex-col">
        <div className="h-12 px-4 flex items-center justify-between shrink-0 hairline-b">
          <div className="flex items-center gap-2">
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
            <span className="text-[14px] font-semibold">{bi('设置', 'Settings')}</span>
          </div>
        </div>

        <nav className="flex-1 p-2.5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  if (item.id === 'providers') setEditingProviderId(null);
                }}
                className={`w-full px-3 py-2 rounded-xl text-left text-[13px] flex items-center justify-between gap-2 transition btn-press cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0 opacity-75" />
                  <span className="truncate">{bi(item.zh, item.en)}</span>
                </span>
                {item.id === 'instructions' && enabledInstrCount > 0 && (
                  <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{enabledInstrCount}</span>
                )}
                {item.id === 'network' && networkStatus?.active && (
                  <span className="w-2 h-2 rounded-full bg-[var(--accent-ok)] shrink-0" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-2.5 hairline-t">
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="w-full px-3 py-2 rounded-xl text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 transition"
            title={bi('访问 GitHub 开源仓库', 'View GitHub repository')}
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <GitHubIcon className="w-3.5 h-3.5 shrink-0" />
              <span className="font-mono-tech truncate">{GITHUB_REPO_SLUG}</span>
            </span>
          </a>
        </div>
      </aside>

      {/* 右侧主画布 */}
      {section === 'eval' ? (
        <div className="flex-1 min-w-0 h-full overflow-hidden bg-[var(--bg-canvas)]">
          <EvalDiffPage
            sidebarOpen={true}
            initialDiffPair={initialDiffPair}
            onRefreshHealth={onRefreshHealth}
          />
        </div>
      ) : section === 'knowledge' && knowledgeTab !== 'vectors' ? (
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)]">
          <div className="px-6 pt-5 pb-3 hairline-b flex items-center justify-between gap-4 shrink-0">
            <h1 className="text-[19px] font-semibold">{bi('知识与检索', 'Knowledge & Retrieval')}</h1>
            <div className="inline-flex p-1 rounded-xl bg-[var(--bg-recessed)] text-[12.5px]">
              {(
                [
                  { id: 'rag', zh: '知识库', en: 'Documents' },
                  { id: 'memory', zh: '长期记忆', en: 'Memory' },
                  { id: 'vectors', zh: '向量与嵌入', en: 'Vectors' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setKnowledgeTab(t.id)}
                  className={`px-3 py-1 rounded-lg transition cursor-pointer ${
                    knowledgeTab === t.id
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium shadow-xs'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {bi(t.zh, t.en)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-hidden">
            {knowledgeTab === 'rag' ? (
              <RagLabPage onRefreshHealth={onRefreshHealth} />
            ) : (
              <MemoryCortexPage onRefreshHealth={onRefreshHealth} />
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-6 sm:p-8 bg-[var(--bg-canvas)]">
          <div className="max-w-3xl mx-auto space-y-6 animate-view-in">
            {feedback && (
              <div className="px-4 py-2.5 rounded-xl bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] text-[13px] flex items-center gap-2 animate-popover-in">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{feedback}</span>
              </div>
            )}

            {/* ========= 1. 模型服务商（卡片宫格 / 详情编辑） ========= */}
            {section === 'providers' && !editingProviderId && (
              <div className="space-y-6">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <h1 className="text-[20px] font-semibold">{bi('模型服务商', 'Model Providers')}</h1>
                  <button
                    type="button"
                    onClick={() => setShowAddCustom(true)}
                    className="px-3.5 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 inline-flex items-center gap-1.5 btn-press cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> {bi('自定义服务商', 'Custom Provider')}
                  </button>
                </div>

                {/* 已配置快捷切换条 */}
                {profiles.length > 0 && (
                  <div className="surface-card rounded-2xl p-4 space-y-2.5">
                    <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                      {bi('已配置', 'Configured')}
                    </div>
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {profiles.map((p) => {
                        const isLive = p.id === activeProviderId;
                        return (
                          <div key={p.id} className="py-2.5 first:pt-0.5 last:pb-0.5 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="w-8 h-8 rounded-xl bg-[var(--bg-recessed)] flex items-center justify-center shrink-0">
                                <ProviderLogo id={p.id} size={18} />
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-[13.5px] font-semibold truncate">{p.name}</span>
                                  {isLive && (
                                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] font-medium">
                                      {bi('使用中', 'Active')}
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono-tech text-[11.5px] text-[var(--ink-muted)] truncate">
                                  {p.model}
                                  {p.temperature != null ? ` · T=${p.temperature}` : ''}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => openProviderEditor(p.id, profiles, settings)}
                                className="text-[12px] px-3 py-1.5 rounded-lg bg-[var(--bg-recessed)] hover:bg-[var(--bg-hover)] cursor-pointer"
                              >
                                {bi('配置', 'Edit')}
                              </button>
                              {!isLive && (
                                <button
                                  type="button"
                                  onClick={() => handleQuickActivate(p)}
                                  className="text-[12px] px-3 py-1.5 rounded-lg bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium cursor-pointer"
                                >
                                  {bi('启用', 'Use')}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 合并后的云端服务商统一网格（海外优先，无海内外小字分类） */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {cloudPresets.map((preset) => {
                    const isLive = preset.id === activeProviderId;
                    const saved = profileById.get(preset.id);
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => openProviderEditor(preset.id, profiles, settings)}
                        className={`text-left surface-card rounded-2xl p-4 hover:border-[var(--border-strong)] transition btn-press cursor-pointer flex flex-col justify-between gap-3 ${
                          isLive ? 'border-[var(--accent-ok)]/50' : ''
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-9 h-9 rounded-xl bg-[var(--bg-recessed)] flex items-center justify-center shrink-0">
                              <ProviderLogo id={preset.id} size={20} />
                            </span>
                            <div className="min-w-0">
                              <div className="text-[14px] font-semibold truncate">
                                {bi(preset.name, preset.nameEn)}
                              </div>
                              <div className="font-mono-tech text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
                                {saved?.model || preset.defaultModel}
                              </div>
                            </div>
                          </div>
                          {isLive ? (
                            <span className="w-2 h-2 rounded-full bg-[var(--accent-ok)] shrink-0 mt-1.5" />
                          ) : saved ? (
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-recessed)] text-[var(--ink-secondary)] shrink-0">
                              {bi('已存', 'Saved')}
                            </span>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}

                  {/* 自定义服务商条目 */}
                  {customProfiles.map((cp) => {
                    const isLive = cp.id === activeProviderId;
                    return (
                      <button
                        key={cp.id}
                        type="button"
                        onClick={() => openProviderEditor(cp.id, profiles, settings)}
                        className={`text-left surface-card rounded-2xl p-4 hover:border-[var(--border-strong)] transition btn-press cursor-pointer flex items-start justify-between gap-2 ${
                          isLive ? 'border-[var(--accent-ok)]/50' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-9 h-9 rounded-xl bg-[var(--bg-recessed)] flex items-center justify-center shrink-0">
                            <ProviderLogo id={cp.id} size={20} />
                          </span>
                          <div className="min-w-0">
                            <div className="text-[14px] font-semibold truncate">{cp.name}</div>
                            <div className="font-mono-tech text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
                              {cp.model}
                            </div>
                          </div>
                        </div>
                        {isLive && <span className="w-2 h-2 rounded-full bg-[var(--accent-ok)] shrink-0 mt-1.5" />}
                      </button>
                    );
                  })}
                </div>

                {/* 本地与离线运行 */}
                <div className="pt-2 space-y-2.5">
                  <div className="text-[12px] font-medium text-[var(--ink-muted)]">
                    {bi('本地与离线', 'Local & Offline')}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {localPresets.map((preset) => {
                      const isLive = preset.id === activeProviderId;
                      const saved = profileById.get(preset.id);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => openProviderEditor(preset.id, profiles, settings)}
                          className={`text-left surface-card rounded-2xl p-4 hover:border-[var(--border-strong)] transition btn-press cursor-pointer flex items-start justify-between gap-2 ${
                            isLive ? 'border-[var(--accent-ok)]/50' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-9 h-9 rounded-xl bg-[var(--bg-recessed)] flex items-center justify-center shrink-0">
                              <ProviderLogo id={preset.id} size={20} />
                            </span>
                            <div className="min-w-0">
                              <div className="text-[13.5px] font-semibold truncate">
                                {bi(preset.name, preset.nameEn)}
                              </div>
                              <div className="font-mono-tech text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
                                {saved?.model || preset.defaultModel}
                              </div>
                            </div>
                          </div>
                          {isLive && <span className="w-2 h-2 rounded-full bg-[var(--accent-ok)] shrink-0 mt-1.5" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ========= 1b. 模型服务商详情编辑器 ========= */}
            {section === 'providers' && editingProviderId && (
              <div className="space-y-5 animate-view-in">
                <button
                  type="button"
                  onClick={() => setEditingProviderId(null)}
                  className="inline-flex items-center gap-1.5 text-[13px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" /> {bi('返回服务商列表', 'All Providers')}
                </button>

                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-10 h-10 rounded-xl bg-[var(--bg-recessed)] flex items-center justify-center shrink-0">
                      <ProviderLogo id={editingProviderId} size={22} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h1 className="text-[20px] font-semibold truncate">
                          {currentPreset ? bi(currentPreset.name, currentPreset.nameEn) : draftName || editingProviderId}
                        </h1>
                        {editingProviderId === activeProviderId && (
                          <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] font-medium">
                            {bi('使用中', 'Active')}
                          </span>
                        )}
                      </div>
                      {currentPreset && (
                        <div className="text-[12.5px] text-[var(--ink-muted)]">
                          {bi(currentPreset.note, currentPreset.noteEn)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={testing}
                      className="px-3.5 py-2 rounded-xl text-[13px] font-medium border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                    >
                      <Activity className={`w-3.5 h-3.5 ${testing ? 'animate-pulse text-[var(--accent-primary)]' : ''}`} />
                      {testing ? bi('测试中...', 'Testing...') : bi('测试连接', 'Test')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveProfile(false)}
                      className="px-3.5 py-2 rounded-xl text-[13px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-recessed)] hover:border-[var(--border-strong)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" /> {bi('存储配置', 'Save')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveProfile(true)}
                      className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 inline-flex items-center gap-1.5 btn-press cursor-pointer"
                    >
                      <Check className="w-4 h-4" /> {bi('保存并启用', 'Save & Use')}
                    </button>
                  </div>
                </div>

                {testResult && (
                  <div
                    className={`px-4 py-3 rounded-xl text-[13px] flex items-start gap-2.5 border ${
                      testResult.ok
                        ? 'bg-[var(--accent-ok-soft)] border-[var(--accent-ok)]/30 text-[var(--accent-ok)]'
                        : 'bg-[var(--accent-danger-soft)] border-[var(--accent-danger)]/30 text-[var(--accent-danger)]'
                    }`}
                  >
                    {testResult.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <XCircle className="w-4 h-4 shrink-0 mt-0.5" />}
                    <div className="min-w-0">
                      <div className="font-medium">
                        {testResult.ok
                          ? `${bi('连接成功', 'Connected')} (${testResult.latencyMs}ms)`
                          : `${bi('连接失败', 'Connection failed')}${testResult.latencyMs > 0 ? ` (${testResult.latencyMs}ms)` : ''}`}
                      </div>
                      {testResult.ok && testResult.contextWindow && (
                        <div className="font-mono-tech text-[12px] opacity-90 mt-0.5">
                          {tf(
                            '已自动同步上下文窗口：{short}（{tokens} tokens · {src}）',
                            'Auto-filled context window: {short} ({tokens} tokens · {src})',
                            {
                              short: formatContextWindowShort(testResult.contextWindow),
                              tokens: testResult.contextWindow.toLocaleString(),
                              src:
                                testResult.contextWindowSource === 'api'
                                  ? bi('接口实测', 'Live API')
                                  : bi('模型参考', 'Catalog'),
                            }
                          )}
                        </div>
                      )}
                      {testResult.error && (
                        <div className="font-mono-tech text-[12px] break-all opacity-90 mt-0.5">{testResult.error}</div>
                      )}
                    </div>
                  </div>
                )}

                <div className="surface-card rounded-2xl p-6 space-y-5">
                  {isCustomDraft && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">{bi('配置名称', 'Name')}</label>
                        <input
                          type="text"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">{bi('接口协议', 'Protocol')}</label>
                        <select
                          value={draftProtocol}
                          onChange={(e) => setDraftProtocol(e.target.value as ProviderType)}
                          className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                        >
                          <option value="openai">OpenAI Compatible</option>
                          <option value="anthropic">Anthropic Messages</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {draftProtocol !== 'demo' && (
                    <>
                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">
                          API Key
                          <span className="font-normal text-[12px] text-[var(--ink-muted)] ml-2">
                            {currentPreset && !currentPreset.requiresKey
                              ? bi('可选', 'Optional')
                              : currentSavedProfile?.apiKeyConfigured || draftApiKey === '********'
                                ? bi('已存储', 'Saved')
                                : bi('必填', 'Required')}
                          </span>
                        </label>
                        <div className="relative">
                          <input
                            type={showKey ? 'text' : 'password'}
                            value={draftApiKey}
                            onChange={(e) => setDraftApiKey(e.target.value)}
                            placeholder={bi('输入 API Key', 'Enter API Key')}
                            className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none font-mono-tech text-[13px]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowKey((v) => !v)}
                            className="absolute right-3 top-2.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[13px] font-medium mb-1.5">{bi('接口地址', 'Base URL')}</label>
                        <input
                          type="text"
                          value={draftApiBase}
                          onChange={(e) => setDraftApiBase(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none font-mono-tech text-[13px]"
                        />
                      </div>
                    </>
                  )}

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[13px] font-medium">{bi('模型 ID', 'Model ID')}</label>
                      {draftProtocol !== 'demo' && (
                        <button
                          type="button"
                          onClick={handleSyncLiveModels}
                          disabled={syncingModels}
                          className="inline-flex items-center gap-1 text-[12px] text-[var(--accent-primary)] hover:opacity-80 disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${syncingModels ? 'animate-spin' : ''}`} />
                          {syncingModels ? bi('同步中...', 'Syncing...') : bi('拉取最新模型', 'Fetch Models')}
                        </button>
                      )}
                    </div>

                    <input
                      type="text"
                      value={draftModel}
                      onChange={(e) => setDraftModel(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none font-mono-tech text-[13px]"
                    />

                    {syncMessage && <div className="text-[12px] text-[var(--ink-secondary)]">{syncMessage}</div>}

                    {modelChoices.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5 max-h-32 overflow-y-auto">
                        {modelChoices.map((m) => {
                          const meta = editingProviderId ? fetchedModelMeta[editingProviderId]?.[m] : undefined;
                          return (
                            <button
                              key={m}
                              type="button"
                              onClick={() => {
                                setDraftModel(m);
                                if (meta?.contextWindow) {
                                  const clamped = Math.max(4096, Math.min(2_000_000, Math.round(meta.contextWindow)));
                                  setDraftCtx(clamped);
                                  setAutoFilledCtxInfo({ tokens: clamped, source: meta.source });
                                }
                              }}
                              className={`font-mono-tech text-[12px] px-2.5 py-1 rounded-lg border transition cursor-pointer inline-flex items-center gap-1.5 ${
                                draftModel === m
                                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                              }`}
                            >
                              <span>{m}</span>
                              {meta?.contextWindow && (
                                <span className="text-[10px] opacity-65">
                                  {formatContextWindowShort(meta.contextWindow)}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* 服务商独立推理参数 */}
                  <div className="pt-4 hairline-t space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium">
                        {bi('独立推理参数（可选）', 'Per-Provider Inference')}
                      </span>
                      {(draftTemp !== null || draftCtx !== null || draftSteps !== null) && (
                        <button
                          type="button"
                          onClick={() => {
                            setDraftTemp(null);
                            setDraftCtx(null);
                            setDraftSteps(null);
                          }}
                          className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          {bi('跟随全局', 'Reset')}
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                          {bi('采样温度', 'Temperature')}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={2}
                          step={0.1}
                          placeholder={`${settings.temperature}`}
                          value={draftTemp ?? ''}
                          onChange={(e) =>
                            setDraftTemp(e.target.value === '' ? null : Math.max(0, Math.min(2, Number(e.target.value))))
                          }
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                        />
                        <div className="flex gap-1 mt-1.5">
                          {[0.2, 0.7, 1.0].map((v) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => setDraftTemp(v)}
                              className={`font-mono-tech text-[11px] px-2 py-0.5 rounded-md border cursor-pointer ${
                                draftTemp === v
                                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                                  : 'border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                              }`}
                            >
                              {v}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                          {bi('上下文窗口', 'Context Window')}
                        </label>
                        <input
                          type="number"
                          min={4096}
                          max={2000000}
                          step={4096}
                          placeholder={`${settings.maxContextTokens}`}
                          value={draftCtx ?? ''}
                          onChange={(e) => {
                            setAutoFilledCtxInfo(null);
                            setDraftCtx(e.target.value === '' ? null : Math.max(4096, Number(e.target.value) || 128000));
                          }}
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                        />
                        {autoFilledCtxInfo && draftCtx === autoFilledCtxInfo.tokens && (
                          <div className="font-mono-tech text-[11px] text-[var(--accent-ok)] mt-1.5 truncate">
                            {formatContextWindowShort(autoFilledCtxInfo.tokens)} ·{' '}
                            {autoFilledCtxInfo.source === 'api'
                              ? bi('接口实测', 'Live API')
                              : bi('模型参考', 'Catalog')}
                          </div>
                        )}
                      </div>

                      <div>
                        <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                          {bi('最大步数', 'Max Steps')}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={500}
                          placeholder={`${settings.defaultMaxSteps}`}
                          value={draftSteps ?? ''}
                          onChange={(e) =>
                            setDraftSteps(e.target.value === '' ? null : Math.max(1, Number(e.target.value) || 16))
                          }
                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                        />
                      </div>
                    </div>
                  </div>

                  {currentSavedProfile && (
                    <div className="pt-3 hairline-t flex justify-end">
                      <button
                        type="button"
                        onClick={handleDeleteSavedProfile}
                        className="inline-flex items-center gap-1 text-[12.5px] text-[var(--accent-danger)] hover:underline cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {isCustomDraft ? bi('删除此服务商', 'Delete Provider') : bi('清除已存配置', 'Clear Saved')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ========= 2. 推理与标题（含自动生成对话标题） ========= */}
            {section === 'runtime' && (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4">
                  <h1 className="text-[20px] font-semibold">{bi('推理与标题', 'Inference & Titles')}</h1>
                  <button
                    type="button"
                    onClick={() =>
                      persistSettings(
                        {
                          temperature: settings.temperature,
                          defaultMaxSteps: settings.defaultMaxSteps,
                          maxContextTokens: settings.maxContextTokens,
                          ragTokenBudget: settings.ragTokenBudget,
                          memoryGateThreshold: settings.memoryGateThreshold,
                          strictPolicy: settings.strictPolicy,
                          autoRecordMemory: settings.autoRecordMemory,
                          enableObservationMasking: settings.enableObservationMasking ?? true,
                          artifactOffloadChars: settings.artifactOffloadChars ?? 1400,
                          deferredToolLoading: settings.deferredToolLoading ?? false,
                          shareBrowserContext: settings.shareBrowserContext ?? true,
                        },
                        bi('已保存推理参数', 'Saved')
                      )
                    }
                    className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                  >
                    <Save className="w-4 h-4" /> {bi('保存', 'Save')}
                  </button>
                </div>

                {/* 自动生成对话标题（迁移至推理类别） */}
                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[13.5px] font-medium">
                        {bi('自动生成对话标题', 'Auto-Generate Chat Titles')}
                      </div>
                      <div className="text-[12px] text-[var(--ink-muted)] mt-0.5">
                        {bi('首轮对话结束后由模型提炼简短标题', 'Summarize the first turn into a concise title')}
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={settings.titleGenEnabled ?? true}
                      label={bi('自动生成对话标题', 'Auto-Generate Chat Titles')}
                      onChange={(next) =>
                        persistSettings({ titleGenEnabled: next }, bi('已更新标题开关', 'Updated'))
                      }
                    />
                  </div>

                  {(settings.titleGenEnabled ?? true) && (
                    <div className="space-y-3 pt-1">
                      <div className="grid grid-cols-2 gap-2.5">
                        {(
                          [
                            { id: 'current', zh: '跟随当前对话模型', en: 'Use Active Model' },
                            { id: 'custom', zh: '另选轻量小模型', en: 'Use Dedicated Model' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              persistSettings({ titleGenMode: opt.id }, bi('已切换标题模型策略', 'Updated'))
                            }
                            className={`p-2.5 rounded-xl border text-[12.5px] font-medium transition btn-press cursor-pointer ${
                              (settings.titleGenMode ?? 'current') === opt.id
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                            }`}
                          >
                            {bi(opt.zh, opt.en)}
                          </button>
                        ))}
                      </div>

                      {(settings.titleGenMode ?? 'current') === 'custom' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                          <div>
                            <label className="block text-[12px] text-[var(--ink-secondary)] mb-1.5">
                              {bi('选用服务商', 'Provider')}
                            </label>
                            <select
                              value={settings.titleGenProviderId ?? ''}
                              onChange={(e) =>
                                persistSettings(
                                  { titleGenProviderId: e.target.value, titleGenModel: '' },
                                  bi('已更新服务商', 'Updated')
                                )
                              }
                              className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[12.5px]"
                            >
                              <option value="">{bi('复用当前服务商', 'Reuse active provider')}</option>
                              {profiles.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.model})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <div className="flex items-center justify-between gap-2 mb-1.5">
                              <label className="text-[12px] text-[var(--ink-secondary)]">
                                {bi('选择模型', 'Model')}
                              </label>
                              {titleTargetProtocol !== 'demo' && (
                                <button
                                  type="button"
                                  onClick={handleSyncTitleModels}
                                  disabled={syncingTitleModels}
                                  className="inline-flex items-center gap-1 text-[11.5px] text-[var(--accent-primary)] hover:opacity-80 disabled:opacity-50 cursor-pointer"
                                >
                                  <RefreshCw className={`w-3 h-3 ${syncingTitleModels ? 'animate-spin' : ''}`} />
                                  {syncingTitleModels ? bi('拉取中...', 'Syncing...') : bi('拉取列表', 'Sync')}
                                </button>
                              )}
                            </div>
                            <select
                              value={settings.titleGenModel ?? ''}
                              onChange={(e) =>
                                persistSettings({ titleGenModel: e.target.value }, bi('已更新标题模型', 'Updated'))
                              }
                              className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                            >
                              <option value="">
                                {tf('默认（{model}）', 'Default ({model})', { model: titleTargetDefaultModel })}
                              </option>
                              {titleModelChoices.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 核心推理参数 */}
                <div className="surface-card rounded-2xl p-6 space-y-5">
                  <div>
                    <div className="flex justify-between text-[13px] mb-1.5">
                      <span className="font-medium">{bi('采样温度', 'Temperature')}</span>
                      <span className="font-mono-tech text-[var(--accent-primary)]">{settings.temperature.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={settings.temperature}
                      onChange={(e) => setSettings({ ...settings, temperature: Number(e.target.value) })}
                      className="w-full"
                    />
                  </div>

                  <div className="pt-4 hairline-t space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[13px] font-medium">{bi('最大执行步数', 'Max Steps')}</label>
                      <span className="text-[12px] text-[var(--ink-muted)]">{bi('推荐 12–50', '12–50 typical')}</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={settings.defaultMaxSteps}
                        onChange={(e) =>
                          setSettings({ ...settings, defaultMaxSteps: Math.max(1, Number(e.target.value) || 1) })
                        }
                        className="w-28 px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                      {STEP_PRESETS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setSettings({ ...settings, defaultMaxSteps: n })}
                          className={`font-mono-tech text-[12px] px-2.5 py-1.5 rounded-lg border transition cursor-pointer ${
                            settings.defaultMaxSteps === n
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)]'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="pt-4 hairline-t space-y-2">
                    <label className="block text-[13px] font-medium">{bi('上下文窗口', 'Context Window')}</label>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="number"
                        min={4096}
                        max={2000000}
                        step={4096}
                        value={settings.maxContextTokens}
                        onChange={(e) =>
                          setSettings({ ...settings, maxContextTokens: Math.max(4096, Number(e.target.value) || 128000) })
                        }
                        className="w-36 px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                      {CONTEXT_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => setSettings({ ...settings, maxContextTokens: p.value })}
                          className={`font-mono-tech text-[12px] px-2.5 py-1.5 rounded-lg border transition cursor-pointer ${
                            settings.maxContextTokens === p.value
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)]'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 hairline-t">
                    <div>
                      <label className="block text-[13px] font-medium mb-1.5">
                        {bi('检索 Token 预算', 'Retrieval Budget')}
                      </label>
                      <input
                        type="number"
                        min={200}
                        max={128000}
                        step={500}
                        value={settings.ragTokenBudget}
                        onChange={(e) => setSettings({ ...settings, ragTokenBudget: Number(e.target.value) })}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[13px] mb-1.5">
                        <span className="font-medium">{bi('记忆准入阈值', 'Memory Threshold')}</span>
                        <span className="font-mono-tech text-[var(--accent-ok)]">
                          {Math.round(settings.memoryGateThreshold * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.35}
                        max={0.85}
                        step={0.01}
                        value={settings.memoryGateThreshold}
                        onChange={(e) => setSettings({ ...settings, memoryGateThreshold: Number(e.target.value) })}
                        className="w-full mt-2"
                      />
                    </div>
                  </div>

                  {/* 全部拨动开关 */}
                  <div className="space-y-3.5 pt-4 hairline-t">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-[13px] font-medium">{bi('写入与外部操作前人工审批', 'Approve Before Mutations')}</span>
                      <ToggleSwitch
                        checked={settings.strictPolicy}
                        label={bi('写入与外部操作前人工审批', 'Approve Before Mutations')}
                        onChange={(next) => setSettings({ ...settings, strictPolicy: next })}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-[13px] font-medium">{bi('任务完成后自动记录记忆', 'Auto-Record Memory')}</span>
                      <ToggleSwitch
                        checked={settings.autoRecordMemory}
                        label={bi('任务完成后自动记录记忆', 'Auto-Record Memory')}
                        onChange={(next) => setSettings({ ...settings, autoRecordMemory: next })}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-[13px] font-medium">{bi('历史工具输出自动折叠', 'Observation Masking')}</span>
                      <ToggleSwitch
                        checked={settings.enableObservationMasking ?? true}
                        label={bi('历史工具输出自动折叠', 'Observation Masking')}
                        onChange={(next) => setSettings({ ...settings, enableObservationMasking: next })}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-[13px] font-medium">{bi('按需加载 MCP 工具定义', 'Deferred Tool Loading')}</span>
                      <ToggleSwitch
                        checked={settings.deferredToolLoading ?? false}
                        label={bi('按需加载 MCP 工具定义', 'Deferred Tool Loading')}
                        onChange={(next) => setSettings({ ...settings, deferredToolLoading: next })}
                      />
                    </div>
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-1 min-w-0">
                        <div className="text-[13px] font-medium">
                          {bi('共享浏览器与诊断上下文', 'Share Browser Diagnostic Context')}
                        </div>
                        <div className="text-[11.5px] text-[var(--ink-muted)]">
                          {bi(
                            '随对话附带视口尺寸、时区、主题、网络与最近前端报错（已自动脱敏令牌）',
                            'Include viewport, timezone, theme, connectivity & recent client errors (tokens scrubbed)'
                          )}
                        </div>
                        {(settings.shareBrowserContext ?? true) && (() => {
                          const snap = captureClientContext({ theme, activeView: 'settings' });
                          return (
                            <div className="font-mono-tech text-[11px] text-[var(--ink-muted)] pt-0.5 truncate">
                              {snap.viewport.width}×{snap.viewport.height} · {snap.timezone} · {snap.theme} ·{' '}
                              {tf('{count} 条近期异常', '{count} recent error(s)', {
                                count: snap.recentDiagnostics?.length ?? 0,
                              })}
                            </div>
                          );
                        })()}
                      </div>
                      <ToggleSwitch
                        checked={settings.shareBrowserContext ?? true}
                        label={bi('共享浏览器与诊断上下文', 'Share Browser Diagnostic Context')}
                        onChange={(next) => {
                          setSettings({ ...settings, shareBrowserContext: next });
                          void persistSettings({ shareBrowserContext: next }, bi('已更新浏览器上下文开关', 'Updated'));
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4 pt-1">
                      <span className="text-[13px] font-medium">{bi('大输出归档字符阈值', 'Disk Offload Threshold')}</span>
                      <input
                        type="number"
                        min={400}
                        max={32000}
                        step={200}
                        value={settings.artifactOffloadChars ?? 1400}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            artifactOffloadChars: Math.max(400, Number(e.target.value) || 1400),
                          })
                        }
                        className="w-28 px-3 py-1.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ========= 3. 个人档案 ========= */}
            {section === 'profile' && (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <h1 className="text-[20px] font-semibold">{bi('个人档案', 'Profile')}</h1>
                  <div className="flex items-center gap-2">
                    {onRestartOnboarding && (
                      <button
                        type="button"
                        onClick={onRestartOnboarding}
                        className="px-3.5 py-2 rounded-xl text-[13px] font-medium border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                      >
                        <Wand2 className="w-3.5 h-3.5" /> {bi('重新引导', 'Run Setup')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        persistSettings(
                          {
                            userName: (settings.userName || '').trim(),
                            userRole: (settings.userRole || '').trim(),
                            primaryUseCases: settings.primaryUseCases ?? [],
                            useCaseNote: (settings.useCaseNote || '').trim(),
                          },
                          bi('已保存档案', 'Saved')
                        )
                      }
                      className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                    >
                      <Save className="w-4 h-4" /> {bi('保存', 'Save')}
                    </button>
                  </div>
                </div>

                <div className="surface-card rounded-2xl p-6 space-y-5">
                  <div>
                    <label className="block text-[13px] font-medium mb-1.5">{bi('称呼 / 名字', 'Name')}</label>
                    <input
                      type="text"
                      value={settings.userName ?? ''}
                      onChange={(e) => setSettings({ ...settings, userName: e.target.value })}
                      placeholder={bi('例如：林深 / Alex', 'e.g. Alex')}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[13px] font-medium">{bi('身份角色', 'Role')}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {ROLE_PRESETS.map((r) => {
                        const label = bi(r.zh, r.en);
                        const active = (settings.userRole ?? '') === label;
                        return (
                          <button
                            key={r.zh}
                            type="button"
                            onClick={() => setSettings({ ...settings, userRole: label })}
                            className={`px-2.5 py-1 rounded-lg text-[12px] border transition cursor-pointer ${
                              active
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)]'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      type="text"
                      value={settings.userRole ?? ''}
                      onChange={(e) => setSettings({ ...settings, userRole: e.target.value })}
                      placeholder={bi('自定义角色', 'Custom role')}
                      className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                    />
                  </div>

                  <div className="pt-4 hairline-t space-y-2.5">
                    <label className="block text-[13px] font-medium">{bi('常用任务', 'Use Cases')}</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {USE_CASE_OPTIONS.map((opt) => {
                        const list = settings.primaryUseCases ?? [];
                        const selected = list.includes(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              const next = selected ? list.filter((x) => x !== opt.id) : [...list, opt.id];
                              setSettings({ ...settings, primaryUseCases: next });
                            }}
                            className={`text-left p-3 rounded-xl border transition cursor-pointer flex items-center justify-between gap-2 ${
                              selected
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                            }`}
                          >
                            <span className="text-[13px] font-medium">{bi(opt.zh, opt.en)}</span>
                            {selected && <Check className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pt-4 hairline-t">
                    <label className="block text-[13px] font-medium mb-1.5">{bi('任务备注（可选）', 'Focus Note')}</label>
                    <input
                      type="text"
                      value={settings.useCaseNote ?? ''}
                      onChange={(e) => setSettings({ ...settings, useCaseNote: e.target.value })}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* ========= 4. 语言与外观 ========= */}
            {section === 'language' && (
              <div className="space-y-5">
                <h1 className="text-[20px] font-semibold">{bi('语言与外观', 'Language & Appearance')}</h1>

                <div className="surface-card rounded-2xl p-6 space-y-5">
                  <div>
                    <label className="block text-[13px] font-medium mb-1.5">{bi('界面语言', 'Interface Language')}</label>
                    <select
                      value={settings.uiLanguage}
                      onChange={(e) => {
                        const code = e.target.value as UiLanguage;
                        const opt = SUPPORTED_LANGUAGES.find((l) => l.code === code);
                        void persistSettings(
                          { uiLanguage: code },
                          translateFormat(code, '已切换为 {lang}', 'Switched to {lang}', {
                            lang: opt?.nativeName ?? code,
                          })
                        );
                      }}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px] cursor-pointer"
                    >
                      {SUPPORTED_LANGUAGES.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.nativeName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="pt-4 hairline-t">
                    <label className="block text-[13px] font-medium mb-1.5">
                      {bi('Agent 回复语言', 'Agent Reply Language')}
                    </label>
                    <select
                      value={settings.replyLanguage}
                      onChange={(e) =>
                        persistSettings({ replyLanguage: e.target.value as ReplyLanguage }, bi('已更新', 'Updated'))
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                    >
                      <option value="auto">{bi('跟随提问语言', 'Match user prompt')}</option>
                      {SUPPORTED_LANGUAGES.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.nativeName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="pt-4 hairline-t">
                    <label className="block text-[13px] font-medium mb-2">{bi('主题外观', 'Theme')}</label>
                    <div className="grid grid-cols-2 gap-3">
                      {(
                        [
                          { id: 'paper', zh: '浅色纸面', en: 'Light Paper' },
                          { id: 'obsidian', zh: '深色曜石', en: 'Obsidian Dark' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onThemeChange(opt.id)}
                          className={`p-3 rounded-xl border text-[13.5px] font-medium transition btn-press cursor-pointer ${
                            theme === opt.id
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)]'
                          }`}
                        >
                          {bi(opt.zh, opt.en)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ========= 4b. 网络与代理 ========= */}
            {section === 'network' && (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <h1 className="text-[20px] font-semibold">{bi('网络与代理', 'Network & Proxy')}</h1>
                  <button
                    type="button"
                    onClick={handleSaveNetworkProxy}
                    disabled={savingProxy}
                    className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 btn-press cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    {savingProxy ? bi('保存中...', 'Saving...') : bi('保存并生效', 'Save & Apply')}
                  </button>
                </div>

                {/* 当前生效状态与路由模式 */}
                <div className="surface-card rounded-2xl p-6 space-y-5">
                  <div className="flex items-center justify-between gap-3 flex-wrap px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)]">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          networkStatus?.active ? 'bg-[var(--accent-ok)]' : 'bg-[var(--ink-muted)]'
                        }`}
                      />
                      <span className="text-[13px] font-medium truncate">
                        {networkStatus?.active && networkStatus.displayProxyUrl
                          ? tf('当前生效：代理 {url}', 'Active: Proxy {url}', {
                              url: networkStatus.displayProxyUrl,
                            })
                          : bi('当前生效：直连', 'Active: Direct')}
                      </span>
                      {networkStatus && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-surface)] text-[var(--ink-secondary)] border border-[var(--border-subtle)] shrink-0">
                          {networkStatus.source === 'direct'
                            ? bi('直连', 'Direct')
                            : networkStatus.source === 'custom'
                              ? bi('自定义', 'Custom')
                              : networkStatus.source === 'env'
                                ? bi('环境变量', 'Environment')
                                : networkStatus.source === 'windows'
                                  ? bi('Windows 系统代理', 'Windows System Proxy')
                                  : networkStatus.source === 'macos'
                                    ? bi('macOS 系统代理', 'macOS System Proxy')
                                    : bi('未检测到系统代理（已回退直连）', 'No system proxy detected (direct fallback)')}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleRefreshNetworkStatus}
                      disabled={refreshingProxy}
                      title={bi('重新检测系统代理', 'Re-detect system proxy')}
                      className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshingProxy ? 'animate-spin' : ''}`} />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(
                      [
                        {
                          id: 'direct',
                          zh: '直连',
                          en: 'Direct',
                          descZh: '忽略系统与环境代理',
                          descEn: 'Bypass system & env proxies',
                        },
                        {
                          id: 'system',
                          zh: '跟随系统',
                          en: 'System Proxy',
                          descZh: '自动读取系统或环境变量',
                          descEn: 'Use OS or environment proxy',
                        },
                        {
                          id: 'custom',
                          zh: '自定义代理',
                          en: 'Custom Proxy',
                          descZh: '指定 HTTP/HTTPS 代理地址',
                          descEn: 'Specify HTTP/HTTPS proxy URL',
                        },
                      ] as Array<{
                        id: ProxyMode;
                        zh: string;
                        en: string;
                        descZh: string;
                        descEn: string;
                      }>
                    ).map((opt) => {
                      const selected = draftProxyMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setDraftProxyMode(opt.id);
                            setProxySaveError(null);
                            setProxyTestResult(null);
                            if (
                              opt.id === 'custom' &&
                              !draftProxyUrl.trim() &&
                              networkStatus?.detectedSystemProxy.displayUrl &&
                              !networkStatus.detectedSystemProxy.displayUrl.includes('****')
                            ) {
                              setDraftProxyUrl(networkStatus.detectedSystemProxy.displayUrl);
                            }
                          }}
                          className={`text-left p-3.5 rounded-xl border transition btn-press cursor-pointer space-y-1 ${
                            selected
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <div
                            className={`text-[13.5px] font-semibold ${
                              selected ? 'text-[var(--accent-primary)]' : 'text-[var(--ink-primary)]'
                            }`}
                          >
                            {bi(opt.zh, opt.en)}
                          </div>
                          <div className="text-[11.5px] text-[var(--ink-muted)] leading-snug">
                            {bi(opt.descZh, opt.descEn)}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {draftProxyMode === 'system' && (
                    <div className="pt-4 hairline-t text-[12.5px] text-[var(--ink-secondary)]">
                      {networkStatus?.detectedSystemProxy.displayUrl ? (
                        <div className="flex items-center gap-2 flex-wrap">
                          <CheckCircle2 className="w-4 h-4 text-[var(--accent-ok)] shrink-0" />
                          <span className="font-mono-tech">
                            {tf('已检测到系统代理：{url}', 'Detected system proxy: {url}', {
                              url: networkStatus.detectedSystemProxy.displayUrl,
                            })}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[var(--ink-muted)]">
                          {bi(
                            '未检测到已启用的系统代理或环境变量，当前将自动直连。',
                            'No active system or environment proxy detected; traffic will connect directly.'
                          )}
                        </span>
                      )}
                    </div>
                  )}

                  {draftProxyMode === 'custom' && (
                    <div className="pt-4 hairline-t space-y-2.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <label className="text-[13px] font-medium">{bi('代理地址', 'Proxy URL')}</label>
                        <div className="flex items-center gap-1.5">
                          {['http://127.0.0.1:7890', 'http://127.0.0.1:7897', 'http://127.0.0.1:10809'].map(
                            (presetUrl) => (
                              <button
                                key={presetUrl}
                                type="button"
                                onClick={() => {
                                  setDraftProxyUrl(presetUrl);
                                  setProxySaveError(null);
                                }}
                                className="font-mono-tech text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-recessed)] hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)] cursor-pointer transition"
                              >
                                :{presetUrl.split(':').pop()}
                              </button>
                            )
                          )}
                        </div>
                      </div>
                      <input
                        type="text"
                        value={draftProxyUrl}
                        onChange={(e) => {
                          setDraftProxyUrl(e.target.value);
                          setProxySaveError(null);
                        }}
                        placeholder="http://127.0.0.1:7890"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                      <div className="text-[11.5px] text-[var(--ink-muted)]">
                        {bi(
                          '支持 http:// 与 https://；Clash / v2rayN 等请填写混合端口的 http:// 地址',
                          'Supports http:// and https://; use the HTTP mixed port for Clash or v2rayN'
                        )}
                      </div>
                    </div>
                  )}

                  {draftProxyMode !== 'direct' && (
                    <div className="pt-4 hairline-t space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <label className="text-[13px] font-medium">
                          {bi('直连绕过列表（NO_PROXY）', 'Bypass List (NO_PROXY)')}
                        </label>
                        <button
                          type="button"
                          onClick={handleAppendCnBypass}
                          className="text-[11.5px] px-2.5 py-1 rounded-lg bg-[var(--bg-recessed)] hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)] cursor-pointer transition"
                        >
                          + {bi('追加国内常用直连域', 'Add CN APIs')}
                        </button>
                      </div>
                      <input
                        type="text"
                        value={draftProxyBypass}
                        onChange={(e) => setDraftProxyBypass(e.target.value)}
                        placeholder="localhost,127.0.0.1,::1,local.shoken.app,api.deepseek.com"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                      />
                      <div className="text-[11.5px] text-[var(--ink-muted)]">
                        {bi(
                          '逗号分隔的域名或 IP 将跳过代理，直接连接',
                          'Comma-separated hosts or IPs that connect directly'
                        )}
                      </div>
                    </div>
                  )}

                  {proxySaveError && (
                    <div className="px-3.5 py-2.5 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[12.5px] flex items-center gap-2">
                      <XCircle className="w-4 h-4 shrink-0" />
                      <span>{proxySaveError}</span>
                    </div>
                  )}
                </div>

                {/* 连通性测试 */}
                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span className="text-[14px] font-semibold">{bi('连通性测试', 'Connectivity Test')}</span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {['https://api.github.com', 'https://api.openai.com', 'https://export.arxiv.org'].map(
                        (target) => (
                          <button
                            key={target}
                            type="button"
                            onClick={() => setProxyTestTarget(target)}
                            className={`font-mono-tech text-[11px] px-2 py-0.5 rounded-md cursor-pointer transition ${
                              proxyTestTarget === target
                                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                                : 'bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {target.replace(/^https?:\/\//, '')}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={proxyTestTarget}
                      onChange={(e) => setProxyTestTarget(e.target.value)}
                      placeholder="https://api.github.com"
                      className="flex-1 min-w-0 px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                    />
                    <button
                      type="button"
                      onClick={handleTestNetworkProxy}
                      disabled={testingProxy}
                      className="px-3.5 py-2 rounded-xl text-[12.5px] font-medium border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 shrink-0 btn-press cursor-pointer disabled:opacity-50"
                    >
                      <Activity className={`w-3.5 h-3.5 ${testingProxy ? 'animate-pulse' : ''}`} />
                      {testingProxy ? bi('测试中...', 'Testing...') : bi('测试连接', 'Test Connection')}
                    </button>
                  </div>

                  {proxyTestResult && (
                    <div
                      className={`px-3.5 py-2.5 rounded-xl text-[12.5px] flex items-center gap-2 ${
                        proxyTestResult.ok
                          ? 'bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]'
                          : 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                      }`}
                    >
                      {proxyTestResult.ok ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 shrink-0" />
                      )}
                      <span className="break-all">
                        {proxyTestResult.ok
                          ? proxyTestResult.viaProxy && proxyTestResult.proxyDisplayUrl
                            ? tf(
                                '连接成功 · HTTP {status} · {ms}ms · 经由代理 {proxy}',
                                'Connected · HTTP {status} · {ms}ms · via {proxy}',
                                {
                                  status: proxyTestResult.statusCode ?? 200,
                                  ms: proxyTestResult.latencyMs,
                                  proxy: proxyTestResult.proxyDisplayUrl,
                                }
                              )
                            : tf(
                                '连接成功 · HTTP {status} · {ms}ms · 直连',
                                'Connected · HTTP {status} · {ms}ms · direct',
                                {
                                  status: proxyTestResult.statusCode ?? 200,
                                  ms: proxyTestResult.latencyMs,
                                }
                              )
                          : tf(
                              '连接失败 ({ms}ms)：{err}',
                              'Connection failed ({ms}ms): {err}',
                              {
                                ms: proxyTestResult.latencyMs,
                                err: proxyTestResult.error || bi('连接失败', 'Connection failed'),
                              }
                            )}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ========= 5. 全局指令 ========= */}
            {section === 'instructions' && (
              <div className="space-y-5">
                <h1 className="text-[20px] font-semibold">{bi('全局指令', 'Global Instructions')}</h1>

                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <input
                    ref={instrFileInputRef}
                    type="file"
                    multiple
                    accept=".md,.markdown,.txt,.prompt,.instructions"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) handleImportInstructionFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <div
                    onClick={() => instrFileInputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDraggingInstr(true);
                    }}
                    onDragLeave={() => setDraggingInstr(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDraggingInstr(false);
                      if (e.dataTransfer.files?.length) handleImportInstructionFiles(e.dataTransfer.files);
                    }}
                    className={`rounded-2xl border-2 border-dashed p-6 text-center transition cursor-pointer space-y-1.5 ${
                      draggingInstr
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                        : 'border-[var(--border-strong)] bg-[var(--bg-recessed)]/50 hover:border-[var(--accent-primary)]'
                    }`}
                  >
                    <FileUp className="w-6 h-6 mx-auto text-[var(--accent-primary)]" />
                    <div className="text-[13.5px] font-medium">
                      {bi('拖入或点击上传 AGENTS.md / CLAUDE.md 指令文件', 'Drop or upload AGENTS.md / CLAUDE.md files')}
                    </div>
                  </div>

                  {instrFiles.length > 0 && (
                    <div className="space-y-2">
                      {instrFiles.map((f) => {
                        const open = previewInstrId === f.id;
                        return (
                          <div key={f.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden">
                            <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <ToggleSwitch
                                  size="sm"
                                  checked={f.enabled}
                                  label={f.filename}
                                  onChange={() => toggleInstructionFile(f.id)}
                                />
                                <FileText className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                                <button
                                  type="button"
                                  onClick={() => setPreviewInstrId(open ? null : f.id)}
                                  className="text-[13.5px] font-medium truncate hover:underline cursor-pointer text-left"
                                >
                                  {f.filename}
                                </button>
                                <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] shrink-0">
                                  {(f.content.length / 1024).toFixed(1)} KB
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setPreviewInstrId(open ? null : f.id)}
                                  className="text-[12px] px-2 py-1 rounded-lg bg-[var(--bg-recessed)] text-[var(--ink-secondary)] cursor-pointer"
                                >
                                  {open ? bi('收起', 'Hide') : bi('预览', 'View')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeInstructionFile(f.id)}
                                  className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                            {open && (
                              <div className="px-3.5 py-3 hairline-t bg-[var(--bg-recessed)]">
                                <pre className="font-mono-tech text-[12px] whitespace-pre-wrap break-words max-h-56 overflow-y-auto m-0 leading-relaxed">
                                  {f.content}
                                </pre>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="surface-card rounded-2xl p-6 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-medium">{bi('补充指令', 'Inline Instructions')}</span>
                    <button
                      type="button"
                      onClick={() =>
                        persistSettings({ customSystemPrompt: settings.customSystemPrompt }, bi('已保存', 'Saved'))
                      }
                      className="px-3.5 py-1.5 rounded-xl text-[12.5px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] btn-press cursor-pointer"
                    >
                      {bi('保存', 'Save')}
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={settings.customSystemPrompt}
                    onChange={(e) => setSettings({ ...settings, customSystemPrompt: e.target.value })}
                    placeholder={bi('输入简短偏好或规则...', 'Short instructions...')}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                  />
                </div>
              </div>
            )}

            {/* ========= 6. 向量与嵌入（知识与检索子视图） ========= */}
            {section === 'knowledge' && knowledgeTab === 'vectors' && (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <h1 className="text-[20px] font-semibold">{bi('知识与检索', 'Knowledge & Retrieval')}</h1>
                  <div className="inline-flex p-1 rounded-xl bg-[var(--bg-recessed)] text-[12.5px]">
                    {(
                      [
                        { id: 'rag', zh: '知识库', en: 'Documents' },
                        { id: 'memory', zh: '长期记忆', en: 'Memory' },
                        { id: 'vectors', zh: '向量与嵌入', en: 'Vectors' },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setKnowledgeTab(t.id)}
                        className={`px-3 py-1 rounded-lg transition cursor-pointer ${
                          knowledgeTab === t.id
                            ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium shadow-xs'
                            : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {bi(t.zh, t.en)}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 向量数据库引擎 */}
                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[14px] font-semibold">{bi('向量存储引擎', 'Vector Engine')}</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleTestVector}
                        disabled={testingVector}
                        className="px-3 py-1.5 rounded-xl text-[12.5px] border border-[var(--border-strong)] bg-[var(--bg-canvas)] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Activity className={`w-3.5 h-3.5 ${testingVector ? 'animate-pulse' : ''}`} />
                        {bi('测试', 'Test')}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          persistSettings(
                            {
                              vectorBackend: settings.vectorBackend,
                              qdrantUrl: settings.qdrantUrl,
                              qdrantApiKey: settings.qdrantApiKey,
                              qdrantCollection: settings.qdrantCollection,
                            },
                            bi('已保存', 'Saved')
                          )
                        }
                        className="px-3.5 py-1.5 rounded-xl text-[12.5px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] cursor-pointer"
                      >
                        {bi('保存', 'Save')}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {(
                      [
                        { id: 'sqlite', zh: 'SQLite 本地向量', en: 'SQLite Embedded' },
                        { id: 'qdrant', zh: 'Qdrant 向量数据库', en: 'Qdrant HNSW' },
                      ] as Array<{ id: VectorBackendType; zh: string; en: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSettings({ ...settings, vectorBackend: opt.id })}
                        className={`p-3.5 rounded-xl border text-left text-[13.5px] font-medium transition cursor-pointer ${
                          settings.vectorBackend === opt.id
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-secondary)]'
                        }`}
                      >
                        {bi(opt.zh, opt.en)}
                      </button>
                    ))}
                  </div>

                  {vectorHealth && (
                    <div
                      className={`px-3.5 py-2.5 rounded-xl text-[12.5px] flex items-center gap-2 ${
                        vectorHealth.ok
                          ? 'bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]'
                          : 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                      }`}
                    >
                      {vectorHealth.ok ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                      <span>
                        {vectorHealth.detail} ({vectorHealth.latencyMs}ms)
                      </span>
                    </div>
                  )}

                  {settings.vectorBackend === 'qdrant' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 hairline-t">
                      <input
                        type="text"
                        value={settings.qdrantUrl}
                        onChange={(e) => setSettings({ ...settings, qdrantUrl: e.target.value })}
                        placeholder="http://127.0.0.1:6333"
                        className="px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                      />
                      <input
                        type="text"
                        value={settings.qdrantCollection}
                        onChange={(e) => setSettings({ ...settings, qdrantCollection: e.target.value })}
                        placeholder="shoken_rag"
                        className="px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                      />
                      <input
                        type="password"
                        value={settings.qdrantApiKey}
                        onChange={(e) => setSettings({ ...settings, qdrantApiKey: e.target.value })}
                        placeholder={bi('Qdrant API Key（可选）', 'Qdrant API Key (Optional)')}
                        className="sm:col-span-2 px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                      />
                    </div>
                  )}
                </div>

                {/* Embedding 模型 */}
                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[14px] font-semibold">{bi('Embedding 模型', 'Embedding Model')}</span>
                    <button
                      type="button"
                      onClick={handleReindexNow}
                      disabled={reindexing}
                      className="px-3.5 py-1.5 rounded-xl text-[12.5px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reindexing ? 'animate-spin' : ''}`} />
                      {reindexing ? bi('重建中...', 'Re-indexing...') : bi('保存并重建索引', 'Save & Re-index')}
                    </button>
                  </div>
                  <div className="space-y-3">
                    <input
                      type="text"
                      value={settings.embedModel}
                      onChange={(e) => setSettings({ ...settings, embedModel: e.target.value })}
                      placeholder="text-embedding-v3 / text-embedding-3-small"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                    />
                    <input
                      type="text"
                      value={settings.embedApiBase}
                      onChange={(e) => setSettings({ ...settings, embedApiBase: e.target.value })}
                      placeholder={bi('Embedding Base URL（留空复用当前主接口）', 'Base URL (blank reuses active)')}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                    />
                    <input
                      type="password"
                      value={settings.embedApiKey}
                      onChange={(e) => setSettings({ ...settings, embedApiKey: e.target.value })}
                      placeholder={bi('Embedding API Key（留空复用主 Key）', 'API Key (blank reuses active)')}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 新建自定义 Provider 弹窗 */}
      {showAddCustom && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-backdrop-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddCustom(false);
          }}
        >
          <div className="popover-surface rounded-2xl w-full max-w-md p-5 space-y-4 animate-modal-in">
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold">{bi('新增自定义服务商', 'New Custom Provider')}</h3>
              <button onClick={() => setShowAddCustom(false)} className="text-[var(--ink-muted)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1">{bi('显示名称', 'Name')}</label>
                <input
                  type="text"
                  placeholder={bi('例如：内部网关 / NewAPI', 'e.g. Internal Relay')}
                  value={customNameInput}
                  onChange={(e) => setCustomNameInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                />
              </div>
              <div>
                <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1">{bi('标识 ID', 'ID')}</label>
                <input
                  type="text"
                  placeholder="my-relay"
                  value={customIdInput}
                  onChange={(e) => setCustomIdInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12.5px] text-[var(--ink-secondary)] mb-1">{bi('协议', 'Protocol')}</label>
                <select
                  value={customProtocolInput}
                  onChange={(e) => setCustomProtocolInput(e.target.value as 'openai' | 'anthropic')}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                >
                  <option value="openai">OpenAI Compatible</option>
                  <option value="anthropic">Anthropic Messages</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowAddCustom(false)}
                className="px-4 py-2 rounded-xl text-[13px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] cursor-pointer"
              >
                {bi('取消', 'Cancel')}
              </button>
              <button
                onClick={handleCreateCustom}
                disabled={!customIdInput.trim() || !customNameInput.trim()}
                className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] disabled:opacity-40 cursor-pointer"
              >
                {bi('下一步', 'Continue')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

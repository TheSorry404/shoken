import React, { useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Layers,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { SUPPORTED_LANGUAGES, detectBrowserLanguage, useI18n } from '../lib/i18n';
import { INSTRUCT_TEMPLATES, ROLE_PRESETS, USE_CASE_OPTIONS } from '../lib/onboarding';
import { PROVIDER_PRESETS } from '../lib/providers';
import { ProviderLogo } from './ProviderLogo';
import { ToggleSwitch } from './ToggleSwitch';
import { GITHUB_REPO_SLUG, GITHUB_REPO_URL, GitHubIcon } from './GitHubLink';
import type {
  InstructionFile,
  ProviderTestResult,
  ProviderType,
  ReplyLanguage,
  SavedProviderProfile,
  SettingsPayload,
  UiLanguage,
} from '../lib/types';

interface OnboardingWizardProps {
  initialSettings: SettingsPayload;
  initialProfiles: SavedProviderProfile[];
  onUiLanguageChange: (lang: UiLanguage) => void;
  onComplete: (nextSettings: SettingsPayload) => void;
  onSkip: () => void;
}

const FEATURED_PROVIDER_IDS = [
  'openai',
  'anthropic',
  'gemini',
  'deepseek',
  'qwen',
  'moonshot',
  'zhipu',
  'ollama',
  'demo',
];

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  initialSettings,
  initialProfiles,
  onUiLanguageChange,
  onComplete,
  onSkip,
}) => {
  const { lang, bi } = useI18n();
  const [step, setStep] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [saving, setSaving] = useState(false);

  // Step 1: Language (defaults to browser language on first-time onboarding)
  const [uiLang, setUiLang] = useState<UiLanguage>(() => {
    const stored =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem('shoken-lang') || localStorage.getItem('stratum-lang')
        : null;
    if (!initialSettings.onboardingCompleted && !stored) {
      return detectBrowserLanguage();
    }
    return lang || initialSettings.uiLanguage || detectBrowserLanguage();
  });
  const [replyLang, setReplyLang] = useState<ReplyLanguage>(initialSettings.replyLanguage || 'auto');

  // Step 2: Identity
  const [userName, setUserName] = useState(initialSettings.userName || '');
  const [userRole, setUserRole] = useState(initialSettings.userRole || '');

  // Step 2: Primary Tasks
  const [primaryUseCases, setPrimaryUseCases] = useState<string[]>(initialSettings.primaryUseCases ?? []);
  const [useCaseNote, setUseCaseNote] = useState(initialSettings.useCaseNote || '');

  // Step 3: Instructions
  const [instructionFiles, setInstructionFiles] = useState<InstructionFile[]>(initialSettings.instructionFiles ?? []);
  const [customSystemPrompt, setCustomSystemPrompt] = useState(initialSettings.customSystemPrompt || '');
  const [draggingFile, setDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 4: Model Service
  const [profiles, setProfiles] = useState<SavedProviderProfile[]>(initialProfiles);
  const initialActiveId =
    initialSettings.providerPreset ||
    initialProfiles.find((p) => p.model === initialSettings.model)?.id ||
    initialSettings.provider ||
    'demo';

  const resolvePreset = (id: string) => PROVIDER_PRESETS.find((p) => p.id === id) ?? null;
  const resolveSaved = (id: string) => profiles.find((p) => p.id === id) ?? null;

  const [selectedProviderId, setSelectedProviderId] = useState<string>(initialActiveId);
  const initSaved = resolveSaved(initialActiveId);
  const initPreset = resolvePreset(initialActiveId);

  const [draftProtocol, setDraftProtocol] = useState<ProviderType>(
    initSaved?.protocol ?? initPreset?.protocol ?? initialSettings.provider
  );
  const [draftApiBase, setDraftApiBase] = useState<string>(
    initSaved?.apiBase ?? initPreset?.apiBase ?? initialSettings.apiBase
  );
  const [draftApiKey, setDraftApiKey] = useState<string>(
    initSaved?.apiKey ?? (initialSettings.apiKeyConfigured ? '********' : '')
  );
  const [draftModel, setDraftModel] = useState<string>(
    initSaved?.model ?? initPreset?.defaultModel ?? initialSettings.model
  );
  const [showKey, setShowKey] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
  const [syncingModels, setSyncingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);

  const selectProvider = (id: string) => {
    setSelectedProviderId(id);
    setTestResult(null);
    const saved = resolveSaved(id);
    const preset = resolvePreset(id);
    if (saved) {
      setDraftProtocol(saved.protocol);
      setDraftApiBase(saved.apiBase);
      setDraftApiKey(saved.apiKey);
      setDraftModel(saved.model);
    } else if (preset) {
      setDraftProtocol(preset.protocol);
      setDraftApiBase(preset.apiBase);
      setDraftApiKey('');
      setDraftModel(preset.defaultModel);
    }
  };

  const toggleUseCase = (id: string) => {
    setPrimaryUseCases((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleImportFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    const next = [...instructionFiles];
    for (const f of files) {
      if (f.size > 1024 * 1024) continue;
      const content = await f.text();
      if (!content.trim()) continue;
      const idx = next.findIndex((x) => x.filename === f.name);
      const entry: InstructionFile = {
        id: idx >= 0 ? next[idx]!.id : `ins_${Date.now().toString(36)}_${next.length}`,
        filename: f.name,
        content,
        enabled: true,
        updatedAt: new Date().toISOString(),
      };
      if (idx >= 0) next[idx] = entry;
      else next.push(entry);
    }
    setInstructionFiles(next);
  };

  const handleSyncModels = async () => {
    if (syncingModels || draftProtocol === 'demo') return;
    setSyncingModels(true);
    try {
      const res = await api.fetchProviderModels({
        presetId: selectedProviderId,
        protocol: draftProtocol,
        apiBase: draftApiBase,
        apiKey: draftApiKey,
      });
      if (res.models.length > 0) {
        setFetchedModels((prev) => ({ ...prev, [selectedProviderId]: res.models }));
      }
    } catch {
      // ignore
    } finally {
      setSyncingModels(false);
    }
  };

  const handleTestConnection = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testProviderConnection({
        presetId: selectedProviderId,
        protocol: draftProtocol,
        apiBase: draftApiBase,
        apiKey: draftApiKey,
        model: draftModel,
      });
      setTestResult(res);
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

  const handleFinish = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const saved = resolveSaved(selectedProviderId);
      const preset = resolvePreset(selectedProviderId);
      if (draftModel.trim()) {
        const profRes = await api.saveProviderProfile(selectedProviderId, {
          name: saved?.name || (preset ? (uiLang === 'en-US' ? preset.nameEn : preset.name) : selectedProviderId),
          protocol: draftProtocol,
          apiBase: draftApiBase,
          apiKey: draftApiKey,
          model: draftModel.trim(),
          temperature: saved?.temperature ?? undefined,
          maxContextTokens: saved?.maxContextTokens ?? undefined,
          defaultMaxSteps: saved?.defaultMaxSteps ?? undefined,
          custom: saved?.custom ?? false,
          activate: true,
        });
        setProfiles(profRes.profiles);
      }

      const settingsRes = await api.updateSettings({
        uiLanguage: uiLang,
        replyLanguage: replyLang,
        userName: userName.trim(),
        userRole: userRole.trim(),
        primaryUseCases,
        useCaseNote: useCaseNote.trim(),
        instructionFiles,
        customSystemPrompt,
        onboardingCompleted: true,
      });
      onUiLanguageChange(uiLang);
      onComplete(settingsRes.settings);
    } finally {
      setSaving(false);
    }
  };

  const handleSkipNow = async () => {
    try {
      await api.updateSettings({ onboardingCompleted: true });
    } catch {
      // ignore
    }
    onSkip();
  };

  const activePreset = resolvePreset(selectedProviderId);
  const activeSaved = resolveSaved(selectedProviderId);
  const modelChoices = Array.from(
    new Set(
      [
        ...(fetchedModels[selectedProviderId] ?? []),
        ...(activePreset?.models ?? []),
        ...(activeSaved?.model ? [activeSaved.model] : []),
        ...(draftModel ? [draftModel] : []),
      ].filter(Boolean)
    )
  );

  const stepsMeta = [
    { id: 0 as const, zh: '语言', en: 'Language' },
    { id: 1 as const, zh: '身份', en: 'Profile' },
    { id: 2 as const, zh: '任务', en: 'Goals' },
    { id: 3 as const, zh: '指令', en: 'Instructions' },
    { id: 4 as const, zh: '模型', en: 'Model' },
  ];

  return (
    <div
      className="h-screen w-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* 极简全屏顶栏 */}
      <header className="h-16 px-6 sm:px-10 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <span className="w-7 h-7 rounded-lg bg-[var(--ink-primary)] text-[var(--bg-surface)] flex items-center justify-center">
            <Layers className="w-4 h-4" />
          </span>
          <span className="text-[15px] font-semibold tracking-tight">Shoken</span>
        </div>

        {/* 简洁四段式进度条 */}
        <nav className="flex items-center gap-2" aria-label="Setup steps">
          {stepsMeta.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id)}
              className={`px-3 py-1 rounded-full text-[12px] transition cursor-pointer ${
                step === s.id
                  ? 'bg-[var(--ink-primary)] text-[var(--bg-surface)] font-medium'
                  : step > s.id
                    ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {bi(s.zh, s.en)}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-3">
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition"
            title={bi('访问 GitHub 开源仓库', 'View GitHub repository')}
          >
            <GitHubIcon className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">GitHub</span>
          </a>
          <button
            type="button"
            onClick={handleSkipNow}
            className="text-[13px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition cursor-pointer"
          >
            {bi('跳过', 'Skip')}
          </button>
        </div>
      </header>

      {/* 全屏宽松主体：光学中心偏上布局（Optical Center） */}
      <main className="flex-1 overflow-y-auto px-6">
        <div className="w-full max-w-[580px] mx-auto pt-[9vh] pb-20 space-y-9">
          {/* ========= STEP 1: 语言选择（优先） ========= */}
          {step === 0 && (
            <div key="ob-0" className="space-y-8 animate-view-in">
              <div className="space-y-2">
                <h1 className="text-[28px] sm:text-[32px] font-semibold tracking-tight leading-tight">
                  {bi('选择你的语言', 'Choose Your Language')}
                </h1>
                <p className="text-[14px] text-[var(--ink-secondary)] m-0">
                  {bi(
                    '默认已跟随浏览器语言，你可以随时在此或设置中切换。',
                    'Matched to your browser language by default. You can change this anytime.'
                  )}
                </p>
              </div>

              <div className="space-y-5">
                <div>
                  <label className="block text-[13px] font-medium text-[var(--ink-secondary)] mb-2">
                    {bi('界面语言', 'Interface Language')}
                  </label>
                  <select
                    value={uiLang}
                    onChange={(e) => {
                      const next = e.target.value as UiLanguage;
                      setUiLang(next);
                      onUiLanguageChange(next);
                    }}
                    className="w-full px-4 py-3 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-[14.5px] cursor-pointer"
                  >
                    {SUPPORTED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.nativeName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[13px] font-medium text-[var(--ink-secondary)] mb-2">
                    {bi('默认回复语言', 'Reply Language')}
                  </label>
                  <select
                    value={replyLang}
                    onChange={(e) => setReplyLang(e.target.value as ReplyLanguage)}
                    className="w-full px-4 py-3 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-[14.5px] cursor-pointer"
                  >
                    <option value="auto">{bi('跟随提问语言', 'Match prompt')}</option>
                    {SUPPORTED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.nativeName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* ========= STEP 2: 身份 ========= */}
          {step === 1 && (
            <div key="ob-1" className="space-y-8 animate-view-in">
              <h1 className="text-[28px] sm:text-[32px] font-semibold tracking-tight leading-tight">
                {bi('怎么称呼你？', 'How should we address you?')}
              </h1>

              <div className="space-y-6">
                <div>
                  <label className="block text-[13px] font-medium text-[var(--ink-secondary)] mb-2">
                    {bi('名字或称呼', 'Name')}
                  </label>
                  <input
                    type="text"
                    autoFocus
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    placeholder={bi('例如：林深 / Alex', 'e.g. Alex')}
                    className="w-full px-4 py-3 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-[15px]"
                  />
                </div>

                <div className="space-y-2.5">
                  <label className="block text-[13px] font-medium text-[var(--ink-secondary)]">
                    {bi('身份角色', 'Role')}
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {ROLE_PRESETS.map((r) => {
                      const label = bi(r.zh, r.en);
                      const active = userRole === label;
                      return (
                        <button
                          key={r.zh}
                          type="button"
                          onClick={() => setUserRole(label)}
                          className={`px-3.5 py-2 rounded-xl text-[13px] border transition btn-press cursor-pointer ${
                            active
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <input
                    type="text"
                    value={userRole}
                    onChange={(e) => setUserRole(e.target.value)}
                    placeholder={bi('或输入其他角色...', 'Or type another role...')}
                    className="w-full px-4 py-2.5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-[14px]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* ========= STEP 3: 核心任务场景 ========= */}
          {step === 2 && (
            <div key="ob-2" className="space-y-8 animate-view-in">
              <h1 className="text-[28px] sm:text-[32px] font-semibold tracking-tight leading-tight">
                {bi('准备用 Shoken 做什么？', 'What will you work on?')}
              </h1>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {USE_CASE_OPTIONS.map((opt) => {
                  const selected = primaryUseCases.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => toggleUseCase(opt.id)}
                      className={`text-left p-4 rounded-2xl border transition btn-press cursor-pointer flex items-start justify-between gap-3 ${
                        selected
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
                          {bi(opt.zh, opt.en)}
                        </div>
                        <div className="text-[12.5px] text-[var(--ink-secondary)] leading-snug">
                          {bi(opt.descZh, opt.descEn)}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 mt-0.5 border ${
                          selected
                            ? 'bg-[var(--accent-primary)] border-[var(--accent-primary)] text-white'
                            : 'border-[var(--border-strong)]'
                        }`}
                      >
                        {selected && <Check className="w-3 h-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div>
                <label className="block text-[13px] font-medium text-[var(--ink-secondary)] mb-2">
                  {bi('具体方向（可选）', 'Specific Focus (Optional)')}
                </label>
                <input
                  type="text"
                  value={useCaseNote}
                  onChange={(e) => setUseCaseNote(e.target.value)}
                  placeholder={bi('例如：分布式系统排障、论文实验复盘...', 'e.g. Distributed systems, paper experiments...')}
                  className="w-full px-4 py-3 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-[14px]"
                />
              </div>
            </div>
          )}

          {/* ========= STEP 4: 全局指令 ========= */}
          {step === 3 && (
            <div key="ob-3" className="space-y-8 animate-view-in">
              <h1 className="text-[28px] sm:text-[32px] font-semibold tracking-tight leading-tight">
                {bi('全局指令与偏好', 'Global Instructions')}
              </h1>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".md,.markdown,.txt,.prompt,.instructions"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) handleImportFiles(e.target.files);
                  e.target.value = '';
                }}
              />

              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDraggingFile(true);
                }}
                onDragLeave={() => setDraggingFile(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDraggingFile(false);
                  if (e.dataTransfer.files?.length) handleImportFiles(e.dataTransfer.files);
                }}
                className={`rounded-2xl border-2 border-dashed p-6 text-center transition cursor-pointer space-y-1.5 ${
                  draggingFile
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                    : 'border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent-primary)]'
                }`}
              >
                <FileUp className="w-6 h-6 mx-auto text-[var(--accent-primary)]" />
                <div className="text-[14px] font-medium">
                  {bi('拖入或选择 AGENTS.md / CLAUDE.md 指令文件', 'Drop or browse AGENTS.md / CLAUDE.md files')}
                </div>
              </div>

              {instructionFiles.length > 0 && (
                <div className="space-y-2">
                  {instructionFiles.map((f) => (
                    <div
                      key={f.id}
                      className="px-4 py-2.5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ToggleSwitch
                          size="sm"
                          checked={f.enabled}
                          label={f.filename}
                          onChange={(next) =>
                            setInstructionFiles((prev) =>
                              prev.map((item) => (item.id === f.id ? { ...item, enabled: next } : item))
                            )
                          }
                        />
                        <FileText className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                        <span className="text-[13.5px] font-medium truncate">{f.filename}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setInstructionFiles((prev) => prev.filter((item) => item.id !== f.id))}
                        className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-[13px] font-medium text-[var(--ink-secondary)]">
                    {bi('协作风格（可选）', 'Inline Instructions')}
                  </label>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {INSTRUCT_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => setCustomSystemPrompt(bi(tpl.promptZh, tpl.promptEn))}
                        className="text-[12px] px-2.5 py-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent-primary)] text-[var(--ink-secondary)] hover:text-[var(--accent-primary)] transition cursor-pointer"
                      >
                        + {bi(tpl.zh, tpl.en)}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={4}
                  value={customSystemPrompt}
                  onChange={(e) => setCustomSystemPrompt(e.target.value)}
                  placeholder={bi('输入偏好的回答格式或规范要求...', 'Preferred style, format, or constraints...')}
                  className="w-full px-4 py-3 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-[13.5px] leading-relaxed"
                />
              </div>
            </div>
          )}

          {/* ========= STEP 5: 模型服务 ========= */}
          {step === 4 && (
            <div key="ob-4" className="space-y-7 animate-view-in">
              <h1 className="text-[28px] sm:text-[32px] font-semibold tracking-tight leading-tight">
                {bi('连接你的模型服务', 'Connect a Model Provider')}
              </h1>

              {profiles.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[12.5px] font-medium text-[var(--ink-secondary)]">
                    {bi('已保存的配置', 'Saved Profiles')}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {profiles.map((p) => {
                      const active = selectedProviderId === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => selectProvider(p.id)}
                          className={`text-left px-3.5 py-3 rounded-2xl border transition btn-press cursor-pointer flex items-center justify-between gap-2.5 ${
                            active
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ProviderLogo id={p.id} size={20} className="shrink-0" />
                            <div className="min-w-0">
                              <div className="text-[13.5px] font-semibold truncate">{p.name}</div>
                              <div className="font-mono-tech text-[11.5px] text-[var(--ink-muted)] truncate">{p.model}</div>
                            </div>
                          </div>
                          {active && <CheckCircle2 className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {FEATURED_PROVIDER_IDS.map((pid) => {
                  const preset = resolvePreset(pid);
                  if (!preset) return null;
                  const active = selectedProviderId === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => selectProvider(pid)}
                      className={`px-3 py-2.5 rounded-xl border text-[13px] inline-flex items-center gap-2 transition btn-press cursor-pointer ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <ProviderLogo id={pid} size={18} className="shrink-0" />
                      <span className="truncate">{bi(preset.name, preset.nameEn)}</span>
                    </button>
                  );
                })}
              </div>

              <div className="surface-card rounded-2xl p-5 space-y-4">
                {draftProtocol !== 'demo' ? (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-[12px] text-[var(--ink-secondary)] mb-1.5">API Key</label>
                        <div className="relative">
                          <input
                            type={showKey ? 'text' : 'password'}
                            value={draftApiKey}
                            onChange={(e) => setDraftApiKey(e.target.value)}
                            placeholder={
                              activePreset && !activePreset.requiresKey
                                ? bi('可留空', 'Optional')
                                : bi('输入 API Key', 'Enter API Key')
                            }
                            className="w-full pl-3.5 pr-9 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowKey((v) => !v)}
                            className="absolute right-2.5 top-2.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[12px] text-[var(--ink-secondary)] mb-1.5">
                          {bi('接口地址', 'Base URL')}
                        </label>
                        <input
                          type="text"
                          value={draftApiBase}
                          onChange={(e) => setDraftApiBase(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <label className="text-[12px] text-[var(--ink-secondary)]">{bi('模型', 'Model')}</label>
                        <button
                          type="button"
                          onClick={handleSyncModels}
                          disabled={syncingModels}
                          className="inline-flex items-center gap-1 text-[12px] text-[var(--accent-primary)] hover:opacity-80 disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${syncingModels ? 'animate-spin' : ''}`} />
                          {syncingModels ? bi('拉取中...', 'Syncing...') : bi('拉取列表', 'Fetch')}
                        </button>
                      </div>
                      <select
                        value={draftModel}
                        onChange={(e) => setDraftModel(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                      >
                        {modelChoices.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <div className="text-[13.5px] text-[var(--ink-secondary)]">
                    {bi('离线引擎模式无需填写 API Key，可直接开始使用。', 'Offline engine needs no API key.')}
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={testing}
                    className="px-3.5 py-2 rounded-xl text-[12.5px] font-medium border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                  >
                    <Activity className={`w-3.5 h-3.5 ${testing ? 'animate-pulse text-[var(--accent-primary)]' : ''}`} />
                    {testing ? bi('测试中...', 'Testing...') : bi('测试连接', 'Test Connection')}
                  </button>

                  {testResult && (
                    <span
                      className={`text-[12.5px] inline-flex items-center gap-1.5 ${
                        testResult.ok ? 'text-[var(--accent-ok)]' : 'text-[var(--accent-danger)]'
                      }`}
                    >
                      {testResult.ok ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                      <span className="truncate max-w-[300px]">
                        {testResult.ok
                          ? `${bi('连接成功', 'Connected')} (${testResult.latencyMs}ms)`
                          : testResult.error || bi('连接失败', 'Failed')}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 宽松页内底部动作条 */}
          <div className="flex items-center justify-between gap-4 pt-4">
            <div>
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2 | 3 | 4)}
                  className="px-4 py-2.5 rounded-xl text-[13.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" /> {bi('上一步', 'Back')}
                </button>
              )}
            </div>

            {step < 4 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s + 1) as 0 | 1 | 2 | 3 | 4)}
                className="px-6 py-2.5 rounded-xl text-[13.5px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 inline-flex items-center gap-1.5 btn-press cursor-pointer"
              >
                {bi('继续', 'Continue')} <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleFinish}
                disabled={saving}
                className="px-6 py-2.5 rounded-xl text-[13.5px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 btn-press cursor-pointer"
              >
                <Check className="w-4 h-4" />
                {saving ? bi('保存中...', 'Saving...') : bi('开始使用', 'Get Started')}
              </button>
            )}
          </div>

          <div className="pt-6 flex items-center justify-center">
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition"
            >
              <GitHubIcon className="w-3.5 h-3.5" />
              <span className="font-mono-tech">{GITHUB_REPO_SLUG}</span>
            </a>
          </div>
        </div>
      </main>
    </div>
  );
};

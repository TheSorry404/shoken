import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  ExternalLink,
  FileEdit,
  Globe,
  PanelLeft,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { SkillsPanel } from '../components/SkillsPanel';
import type {
  CustomToolRecord,
  CustomToolRuntime,
  McpServerStatus,
  McpToolSchema,
  PolicyAction,
  PolicyRule,
} from '../lib/types';

interface McpPreset {
  id: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  transport: 'http' | 'stdio';
  url?: string;
  requiresToken?: boolean;
  tokenHintZh?: string;
  tokenHintEn?: string;
  docsUrl?: string;
}

const MCP_PRESETS: McpPreset[] = [
  {
    id: 'mcd-cn',
    nameZh: '麦当劳中国',
    nameEn: 'McDonald’s China',
    descZh: '餐品营养查询、卡券中心、积分兑换与活动日历',
    descEn: 'Nutrition data, coupons, loyalty points, and campaigns',
    transport: 'http',
    url: 'https://mcp.mcd.cn',
    requiresToken: true,
    tokenHintZh: '填入麦当劳开放平台 MCP Token',
    tokenHintEn: 'MCP Token from open.mcd.cn/mcp',
    docsUrl: 'https://open.mcd.cn/mcp',
  },
  {
    id: 'context7',
    nameZh: 'Context7 文档',
    nameEn: 'Context7 Docs',
    descZh: '免密钥直连，实时检索主流开源库最新官方文档',
    descEn: 'Zero-key live lookup of latest open-source docs',
    transport: 'http',
    url: 'https://mcp.context7.com/mcp',
    requiresToken: false,
    docsUrl: 'https://context7.com',
  },
  {
    id: 'github',
    nameZh: 'GitHub',
    nameEn: 'GitHub',
    descZh: '检索仓库、Issue、Pull Request 与代码文件',
    descEn: 'Search repos, issues, pull requests, and files',
    transport: 'http',
    url: 'https://api.githubcopilot.com/mcp/',
    requiresToken: true,
    tokenHintZh: '填入 GitHub Personal Access Token',
    tokenHintEn: 'GitHub Personal Access Token',
    docsUrl: 'https://github.com/settings/tokens',
  },
];

const RULE_LABELS: Record<string, { zh: string; en: string; descZh: string; descEn: string }> = {
  'rule-allow-read': {
    zh: '读取与查询',
    en: 'Read & Search',
    descZh: '浏览文件、搜索文本、查询指标与读取网页',
    descEn: 'Browse files, search text, query metrics, read pages',
  },
  'rule-hitl-write': {
    zh: '写入本地文件',
    en: 'Write Workspace Files',
    descZh: '创建或修改本地工作区内的代码与文档',
    descEn: 'Create or modify files inside the workspace',
  },
  'rule-hitl-external': {
    zh: '调用外部服务',
    en: 'External Actions',
    descZh: '发送通知、触发 Webhook 或修改外部系统状态',
    descEn: 'Send alerts, call webhooks, or mutate external state',
  },
  'rule-deny-exec': {
    zh: '执行终端命令',
    en: 'Shell Execution',
    descZh: '运行系统命令或脚本',
    descEn: 'Run arbitrary system commands or scripts',
  },
};

interface SchemaProp {
  type?: string;
  description?: string;
  enum?: string[];
  default?: unknown;
}

type LeftSelection = { kind: 'server'; id: string } | { kind: 'add' } | { kind: 'skills' } | { kind: 'policy' };

export const McpPolicyPage: React.FC<{
  sidebarOpen?: boolean;
  onOpenSidebar?: () => void;
  onRefreshHealth: () => void;
}> = ({ sidebarOpen = true, onOpenSidebar, onRefreshHealth }) => {
  const { bi, tf } = useI18n();
  const [servers, setServers] = useState<McpServerStatus[]>([]);
  const [rules, setRules] = useState<PolicyRule[]>([]);
  const [customTools, setCustomTools] = useState<CustomToolRecord[]>([]);
  const [skillCount, setSkillCount] = useState<number>(0);
  const [selection, setSelection] = useState<LeftSelection>({ kind: 'server', id: 'workspace' });
  const [toast, setToast] = useState<string | null>(null);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);

  // Custom forged tool viewer & creator
  const [sourceOpenTool, setSourceOpenTool] = useState<string | null>(null);
  const [showNewCustomTool, setShowNewCustomTool] = useState(false);
  const [ctName, setCtName] = useState('');
  const [ctRuntime, setCtRuntime] = useState<CustomToolRuntime>('python');
  const [ctDesc, setCtDesc] = useState('');
  const [ctSchema, setCtSchema] = useState('{\n  "type": "object",\n  "properties": {\n    "text": { "type": "string" }\n  },\n  "required": ["text"]\n}');
  const [ctCode, setCtCode] = useState('def run(args: dict):\n    return {"echo": args.get("text", "")}\n');
  const [ctSaving, setCtSaving] = useState(false);
  const [ctError, setCtError] = useState<string | null>(null);

  // Inline tool try-it state
  const [openToolId, setOpenToolId] = useState<string | null>(null);
  const [modeByTool, setModeByTool] = useState<Record<string, 'form' | 'json'>>({});
  const [formByTool, setFormByTool] = useState<Record<string, Record<string, unknown>>>({});
  const [jsonByTool, setJsonByTool] = useState<Record<string, string>>({});
  const [resultByTool, setResultByTool] = useState<
    Record<string, { output: string; isError: boolean; latencyMs: number }>
  >({});
  const [callingTool, setCallingTool] = useState<string | null>(null);
  const [copiedTool, setCopiedTool] = useState<string | null>(null);

  // Add server form (directly on canvas)
  const [srvId, setSrvId] = useState('');
  const [srvName, setSrvName] = useState('');
  const [srvDesc, setSrvDesc] = useState('');
  const [srvTransport, setSrvTransport] = useState<'http' | 'stdio'>('http');
  const [srvUrl, setSrvUrl] = useState('');
  const [srvToken, setSrvToken] = useState('');
  const [srvCommand, setSrvCommand] = useState('');
  const [srvArgs, setSrvArgs] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2200);
  };

  const loadAll = async () => {
    const [mcpRes, polRes, sklRes, ctRes] = await Promise.all([
      api.listMcpServers(),
      api.listPolicyRules(),
      api.listSkills().catch(() => ({ skills: [], stats: { total: 0, enabled: 0, pinned: 0, quarantined: 0 } })),
      api.listCustomTools().catch(() => ({ tools: [] as CustomToolRecord[] })),
    ]);
    setServers(mcpRes.servers);
    setRules(polRes.rules);
    setSkillCount(sklRes.stats.enabled);
    setCustomTools(ctRes.tools);
    setSelection((prev) => {
      if (prev.kind === 'server' && !mcpRes.servers.some((s) => s.config.id === prev.id)) {
        const first = mcpRes.servers[0];
        return first ? { kind: 'server', id: first.config.id } : { kind: 'add' };
      }
      return prev;
    });
  };

  useEffect(() => {
    loadAll();
  }, []);

  const buildDefaultArgs = (tool: McpToolSchema): Record<string, unknown> => {
    const props = (tool.inputSchema?.properties ?? {}) as Record<string, SchemaProp>;
    const sample: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(props)) {
      if (def.default !== undefined) sample[k] = def.default;
      else if (def.enum && def.enum.length > 0) sample[k] = def.enum[0];
      else if (def.type === 'boolean') sample[k] = false;
      else if (def.type === 'number' || def.type === 'integer') sample[k] = k === 'max_results' ? 3 : 10;
      else if (k === 'subpath') sample[k] = '.';
      else sample[k] = '';
    }
    return sample;
  };

  const toggleToolRow = (tool: McpToolSchema) => {
    const qn = tool.qualifiedName;
    if (openToolId === qn) {
      setOpenToolId(null);
      return;
    }
    setOpenToolId(qn);
    if (!formByTool[qn]) {
      const defaults = buildDefaultArgs(tool);
      setFormByTool((prev) => ({ ...prev, [qn]: defaults }));
      setJsonByTool((prev) => ({ ...prev, [qn]: JSON.stringify(defaults, null, 2) }));
      const hasProps = Object.keys((tool.inputSchema?.properties ?? {}) as Record<string, unknown>).length > 0;
      setModeByTool((prev) => ({ ...prev, [qn]: hasProps ? 'form' : 'json' }));
    }
  };

  const updateToolField = (qn: string, key: string, value: unknown) => {
    setFormByTool((prev) => {
      const next = { ...(prev[qn] ?? {}), [key]: value };
      setJsonByTool((jPrev) => ({ ...jPrev, [qn]: JSON.stringify(next, null, 2) }));
      return { ...prev, [qn]: next };
    });
  };

  const runTool = async (tool: McpToolSchema) => {
    const qn = tool.qualifiedName;
    if (callingTool) return;
    const mode = modeByTool[qn] ?? 'form';
    let payload: Record<string, unknown>;
    if (mode === 'json') {
      try {
        payload = JSON.parse(jsonByTool[qn] || '{}');
      } catch {
        setResultByTool((prev) => ({
          ...prev,
          [qn]: { output: bi('JSON 格式有误', 'Invalid JSON'), isError: true, latencyMs: 0 },
        }));
        return;
      }
    } else {
      const req = new Set<string>(Array.isArray(tool.inputSchema?.required) ? (tool.inputSchema.required as string[]) : []);
      payload = {};
      for (const [k, v] of Object.entries(formByTool[qn] ?? {})) {
        if (v === '' && !req.has(k)) continue;
        payload[k] = v;
      }
    }

    setCallingTool(qn);
    try {
      const res = await api.callMcpTool(qn, payload);
      setResultByTool((prev) => ({ ...prev, [qn]: res }));
    } catch (err) {
      setResultByTool((prev) => ({
        ...prev,
        [qn]: { output: err instanceof Error ? err.message : bi('执行失败', 'Failed'), isError: true, latencyMs: 0 },
      }));
    } finally {
      setCallingTool(null);
    }
  };

  const handleAiRename = async (serverId?: string) => {
    if (renaming) return;
    setRenaming(true);
    try {
      const res = await api.renameMcpTools({ serverId, force: true });
      setServers(res.servers);
      flashToast(
        res.updated > 0
          ? tf('已由模型更新 {count} 个工具名称', 'Renamed {count} tools', { count: res.updated })
          : bi('工具名称已是最新', 'Tool names up to date')
      );
    } catch {
      flashToast(bi('命名请求失败，请检查模型配置', 'Failed to rename tools'));
    } finally {
      setRenaming(false);
    }
  };

  const handleReconnect = async (id: string) => {
    setReconnectingId(id);
    try {
      await api.reconnectMcpServer(id);
      await loadAll();
      onRefreshHealth();
      flashToast(bi('已刷新连接', 'Reconnected'));
    } finally {
      setReconnectingId(null);
    }
  };

  const handleDeleteServer = async (id: string) => {
    await api.deleteMcpServer(id);
    await loadAll();
    onRefreshHealth();
    flashToast(bi('已移除服务', 'Server removed'));
  };

  const fillPreset = (preset: McpPreset) => {
    setConnectError(null);
    setSrvId(preset.id);
    setSrvName(bi(preset.nameZh, preset.nameEn));
    setSrvDesc(bi(preset.descZh, preset.descEn));
    setSrvTransport(preset.transport);
    setSrvUrl(preset.url ?? '');
    setSrvToken('');
    setSrvCommand('');
    setSrvArgs('');
  };

  const handleRegisterServer = async () => {
    if (!srvId.trim() || !srvName.trim() || connecting) return;
    setConnecting(true);
    setConnectError(null);
    try {
      const cleanToken = srvToken.trim();
      const headers =
        srvTransport === 'http' && cleanToken
          ? { Authorization: cleanToken.startsWith('Bearer ') ? cleanToken : `Bearer ${cleanToken}` }
          : undefined;
      const res = await api.registerMcpServer({
        id: srvId.trim(),
        name: srvName.trim(),
        description: srvDesc.trim() || srvName.trim(),
        transport: srvTransport,
        command: srvTransport === 'stdio' ? srvCommand.trim() : undefined,
        args: srvTransport === 'stdio' ? srvArgs.trim().split(/\s+/).filter(Boolean) : undefined,
        url: srvTransport === 'http' ? srvUrl.trim() : undefined,
        headers,
        enabled: true,
      });
      await loadAll();
      onRefreshHealth();
      if (!res.server.connected && res.server.error) {
        setConnectError(res.server.error);
      } else {
        setSelection({ kind: 'server', id: srvId.trim() });
        setSrvId('');
        setSrvName('');
        setSrvDesc('');
        setSrvUrl('');
        setSrvToken('');
        flashToast(bi('已成功接入服务', 'Connected'));
      }
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : bi('连接失败', 'Connection failed'));
    } finally {
      setConnecting(false);
    }
  };

  const handleRuleChange = async (rule: PolicyRule, action: PolicyAction) => {
    await api.updatePolicyRule(rule.id, { action });
    await loadAll();
    flashToast(bi('已保存权限设置', 'Saved'));
  };

  const handleSaveCustomTool = async () => {
    if (!ctName.trim() || !ctDesc.trim() || !ctCode.trim() || ctSaving) return;
    setCtSaving(true);
    setCtError(null);
    try {
      let parsedSchema: Record<string, unknown> = { type: 'object', properties: {} };
      if (ctSchema.trim()) {
        try {
          parsedSchema = JSON.parse(ctSchema) as Record<string, unknown>;
        } catch {
          setCtError(bi('JSON 格式有误', 'Invalid JSON'));
          setCtSaving(false);
          return;
        }
      }
      await api.upsertCustomTool({
        name: ctName.trim(),
        description: ctDesc.trim(),
        runtime: ctRuntime,
        code: ctCode,
        inputSchema: parsedSchema,
      });
      await loadAll();
      onRefreshHealth();
      setShowNewCustomTool(false);
      setCtName('');
      setCtDesc('');
      flashToast(bi('自定义工具已保存并热加载', 'Custom tool saved'));
    } catch (err) {
      setCtError(err instanceof Error ? err.message : bi('保存失败', 'Failed to save'));
    } finally {
      setCtSaving(false);
    }
  };

  const handleDeleteCustomTool = async (name: string) => {
    await api.deleteCustomTool(name);
    if (sourceOpenTool === name) setSourceOpenTool(null);
    await loadAll();
    onRefreshHealth();
    flashToast(bi('已删除自定义工具', 'Custom tool deleted'));
  };

  const riskBadge = (tier: string) => {
    switch (tier) {
      case 'read':
        return { label: bi('只读', 'Read'), bg: 'bg-[var(--accent-ok-soft)]', color: 'text-[var(--accent-ok)]', Icon: Eye };
      case 'write':
        return { label: bi('写入', 'Write'), bg: 'bg-[var(--accent-warn-soft)]', color: 'text-[var(--accent-warn)]', Icon: FileEdit };
      case 'external':
        return { label: bi('外部', 'External'), bg: 'bg-[var(--accent-primary-soft)]', color: 'text-[var(--accent-primary)]', Icon: Globe };
      case 'exec':
        return { label: bi('命令', 'Exec'), bg: 'bg-[var(--accent-danger-soft)]', color: 'text-[var(--accent-danger)]', Icon: Terminal };
      default:
        return { label: tier, bg: 'bg-[var(--bg-recessed)]', color: 'text-[var(--ink-secondary)]', Icon: Wrench };
    }
  };

  const activeServer = selection.kind === 'server' ? servers.find((s) => s.config.id === selection.id) ?? null : null;

  // Order policy rules naturally: Read -> Write -> External -> Exec
  const orderedRules = [...rules].sort((a, b) => {
    const order: Record<string, number> = { read: 0, write: 1, external: 2, exec: 3 };
    return (order[a.riskTier] ?? 9) - (order[b.riskTier] ?? 9);
  });

  return (
    <div className="h-full flex overflow-hidden bg-[var(--bg-canvas)]">
      {/* 左侧主控列表：服务 + 添加 + 权限控制 */}
      <aside className="w-[244px] shrink-0 hairline-r bg-[var(--bg-surface)] flex flex-col">
        <div className="h-12 px-4 flex items-center gap-2 shrink-0 hairline-b">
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
          <span className="text-[14px] font-semibold truncate">
            {bi('工具、技能和权限', 'Tools, Skills & Permissions')}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
          <div className="space-y-1">
            <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)]">
              {bi('工具集', 'Services')}
            </div>
            {servers.map((srv) => {
              const active = selection.kind === 'server' && selection.id === srv.config.id;
              return (
                <button
                  key={srv.config.id}
                  type="button"
                  onClick={() => setSelection({ kind: 'server', id: srv.config.id })}
                  className={`w-full px-3 py-2 rounded-xl text-left text-[13px] flex items-center justify-between gap-2 transition btn-press cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: srv.connected ? 'var(--accent-ok)' : 'var(--accent-danger)' }}
                    />
                    <span className="truncate">{srv.config.name}</span>
                  </span>
                  <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] shrink-0">
                    {srv.tools.length}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setSelection({ kind: 'add' })}
              className={`w-full px-3 py-2 rounded-xl text-left text-[13px] flex items-center gap-2 transition btn-press cursor-pointer ${
                selection.kind === 'add'
                  ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                  : 'text-[var(--accent-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{bi('添加外部工具', 'Add Service')}</span>
            </button>
          </div>

          <div className="pt-3 hairline-t space-y-1">
            <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)]">
              {bi('能力扩展', 'Capabilities')}
            </div>
            <button
              type="button"
              onClick={() => setSelection({ kind: 'skills' })}
              className={`w-full px-3 py-2 rounded-xl text-left text-[13px] flex items-center justify-between gap-2 transition btn-press cursor-pointer ${
                selection.kind === 'skills'
                  ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <BookOpen className="w-4 h-4 opacity-75" />
                <span>{bi('技能库', 'Skill Library')}</span>
              </span>
              {skillCount > 0 && (
                <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{skillCount}</span>
              )}
            </button>
          </div>

          <div className="pt-3 hairline-t space-y-1">
            <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)]">
              {bi('安全', 'Safety')}
            </div>
            <button
              type="button"
              onClick={() => setSelection({ kind: 'policy' })}
              className={`w-full px-3 py-2 rounded-xl text-left text-[13px] flex items-center gap-2 transition btn-press cursor-pointer ${
                selection.kind === 'policy'
                  ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)] font-medium'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <ShieldCheck className="w-4 h-4 opacity-75" />
              <span>{bi('权限控制', 'Permissions')}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* 右侧主工作画布 */}
      <div className="flex-1 overflow-y-auto p-6 sm:p-8 bg-[var(--bg-canvas)]">
        <div className="max-w-3xl mx-auto space-y-6">
          {toast && (
            <div className="px-4 py-2.5 rounded-xl bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] text-[13px] flex items-center gap-2 animate-popover-in">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{toast}</span>
            </div>
          )}

          {/* ========= 视图 A: 某个工具集详情 ========= */}
          {selection.kind === 'server' && activeServer && (
            <div key={activeServer.config.id} className="space-y-5 animate-view-in">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2.5">
                    <h1 className="text-[20px] font-semibold">{activeServer.config.name}</h1>
                    <span
                      className={`text-[11.5px] px-2 py-0.5 rounded-full font-medium ${
                        activeServer.connected
                          ? 'bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]'
                          : 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                      }`}
                    >
                      {activeServer.connected ? bi('在线', 'Online') : bi('未连接', 'Offline')}
                    </span>
                  </div>
                  <p className="text-[13px] text-[var(--ink-secondary)] m-0">{activeServer.config.description}</p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {activeServer.config.id === 'custom' && (
                    <button
                      type="button"
                      onClick={() => {
                        setCtError(null);
                        setShowNewCustomTool(true);
                      }}
                      className="px-3 py-1.5 rounded-xl text-[12.5px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 inline-flex items-center gap-1.5 btn-press cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {bi('新建工具', 'New Tool')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleAiRename(activeServer.config.id)}
                    disabled={renaming}
                    className="px-3 py-1.5 rounded-xl text-[12.5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1.5 btn-press cursor-pointer"
                  >
                    <Sparkles className={`w-3.5 h-3.5 text-[var(--accent-primary)] ${renaming ? 'animate-pulse' : ''}`} />
                    {renaming ? bi('命名中...', 'Naming...') : bi('AI 重命名', 'AI Rename')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleReconnect(activeServer.config.id)}
                    disabled={reconnectingId === activeServer.config.id}
                    className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[var(--ink-secondary)] cursor-pointer"
                    title={bi('刷新连接', 'Reconnect')}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${reconnectingId === activeServer.config.id ? 'animate-spin' : ''}`} />
                  </button>
                  {!activeServer.config.builtin && (
                    <button
                      type="button"
                      onClick={() => handleDeleteServer(activeServer.config.id)}
                      className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:text-[var(--accent-danger)] text-[var(--ink-muted)] cursor-pointer"
                      title={bi('移除服务', 'Remove')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {activeServer.error && !activeServer.connected && (
                <div className="px-4 py-3 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[12.5px] break-all">
                  {activeServer.error}
                </div>
              )}

              {/* 清爽单列工具列表：中文友好名在最前，点击即展开试用 */}
              {activeServer.config.id === 'custom' && activeServer.tools.length === 0 && (
                <div className="surface-card rounded-2xl p-6 text-center text-[13px] text-[var(--ink-secondary)]">
                  {bi(
                    '暂未锻造自定义工具。你可以直接在对话中让模型为你编写 Python/Node/Shell 工具，或点击上方「新建工具」手动添加。',
                    'No custom tools forged yet. Ask the agent in chat to forge a Python/Node/Shell tool, or click New Tool above.'
                  )}
                </div>
              )}

              <div className="space-y-2.5">
                {activeServer.tools.map((t) => {
                  const qn = t.qualifiedName;
                  const isOpen = openToolId === qn;
                  const rb = riskBadge(t.riskTier);
                  const mode = modeByTool[qn] ?? 'form';
                  const props = Object.entries((t.inputSchema?.properties ?? {}) as Record<string, SchemaProp>);
                  const reqSet = new Set<string>(
                    Array.isArray(t.inputSchema?.required) ? (t.inputSchema.required as string[]) : []
                  );
                  const formVals = formByTool[qn] ?? {};
                  const res = resultByTool[qn];
                  const customMeta =
                    activeServer.config.id === 'custom'
                      ? customTools.find((ct) => ct.name === t.name) ?? null
                      : null;
                  const isSourceOpen = customMeta ? sourceOpenTool === customMeta.name : false;

                  return (
                    <div key={qn} className="surface-card rounded-2xl overflow-hidden">
                      <div
                        onClick={() => toggleToolRow(t)}
                        className="px-5 py-4 flex items-center justify-between gap-4 cursor-pointer hover:bg-[var(--bg-hover)]/45 transition"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <span className="text-[15px] font-semibold text-[var(--ink-primary)]">
                              {t.displayName || t.name}
                            </span>
                            <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${rb.bg} ${rb.color}`}>
                              {rb.label}
                            </span>
                            {customMeta && (
                              <span className="font-mono-tech text-[10.5px] px-2 py-0.5 rounded-full bg-[var(--bg-recessed)] text-[var(--ink-secondary)]">
                                {customMeta.runtime}
                              </span>
                            )}
                            {customMeta?.author === 'llm' && (
                              <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-medium">
                                {bi('AI 锻造', 'Agent Forged')}
                              </span>
                            )}
                          </div>
                          <div className="text-[13px] text-[var(--ink-secondary)]">
                            {t.friendlySummary || t.description}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {customMeta && (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSourceOpenTool(isSourceOpen ? null : customMeta.name);
                                }}
                                className="px-2 py-1 rounded-lg text-[12px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                              >
                                {isSourceOpen ? bi('收起源码', 'Hide Source') : bi('源码', 'View Source')}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteCustomTool(customMeta.name);
                                }}
                                title={bi('删除', 'Delete')}
                                className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          <span className="text-[12.5px] text-[var(--ink-muted)]">
                            {isOpen ? bi('收起', 'Close') : bi('试用', 'Test')}
                          </span>
                          <ChevronRight
                            className={`w-4 h-4 text-[var(--ink-muted)] transition-transform duration-200 ${
                              isOpen ? 'rotate-90' : ''
                            }`}
                          />
                        </div>
                      </div>

                      {customMeta && isSourceOpen && (
                        <div className="px-5 py-3.5 hairline-t bg-[var(--bg-recessed)]/70">
                          <pre className="font-mono-tech text-[12px] leading-relaxed whitespace-pre-wrap break-words max-h-64 overflow-auto m-0">
                            {customMeta.code}
                          </pre>
                        </div>
                      )}

                      <div className="accordion-grid" data-open={isOpen ? 'true' : 'false'}>
                        <div>
                          <div className="px-5 py-4 hairline-t bg-[var(--bg-canvas)]/70 space-y-4">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono-tech text-[11.5px] text-[var(--ink-muted)]">{t.name}</span>
                              <div className="inline-flex rounded-lg p-0.5 bg-[var(--bg-recessed)] text-[11.5px]">
                                <button
                                  type="button"
                                  onClick={() => setModeByTool((p) => ({ ...p, [qn]: 'form' }))}
                                  className={`px-2 py-0.5 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                                    mode === 'form' ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium' : 'text-[var(--ink-muted)]'
                                  }`}
                                >
                                  <Sliders className="w-3 h-3" /> {bi('表单', 'Form')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setModeByTool((p) => ({ ...p, [qn]: 'json' }))}
                                  className={`px-2 py-0.5 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                                    mode === 'json' ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium' : 'text-[var(--ink-muted)]'
                                  }`}
                                >
                                  <Code2 className="w-3 h-3" /> JSON
                                </button>
                              </div>
                            </div>

                            {mode === 'form' ? (
                              props.length > 0 ? (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                  {props.map(([k, def]) => (
                                    <div
                                      key={k}
                                      className={
                                        k === 'content' || k === 'code' || k === 'command'
                                          ? 'sm:col-span-2 space-y-1'
                                          : 'space-y-1'
                                      }
                                    >
                                      <label className="block text-[12px] font-medium text-[var(--ink-secondary)]">
                                        {k}
                                        {reqSet.has(k) && <span className="text-[var(--accent-danger)] ml-1">*</span>}
                                      </label>
                                      {def.type === 'boolean' ? (
                                        <ToggleSwitch
                                          size="sm"
                                          checked={Boolean(formVals[k])}
                                          onChange={(next) => updateToolField(qn, k, next)}
                                          label={k}
                                        />
                                      ) : def.type === 'number' || def.type === 'integer' ? (
                                        <input
                                          type="number"
                                          value={formVals[k] === undefined ? '' : Number(formVals[k])}
                                          onChange={(e) =>
                                            updateToolField(qn, k, e.target.value === '' ? '' : Number(e.target.value))
                                          }
                                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                                        />
                                      ) : k === 'content' || k === 'code' || k === 'command' ? (
                                        <textarea
                                          rows={k === 'code' ? 5 : 3}
                                          value={String(formVals[k] ?? '')}
                                          placeholder={def.description || k}
                                          onChange={(e) => updateToolField(qn, k, e.target.value)}
                                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tech text-[12px]"
                                        />
                                      ) : (
                                        <input
                                          type="text"
                                          value={String(formVals[k] ?? '')}
                                          placeholder={def.description || k}
                                          onChange={(e) => updateToolField(qn, k, e.target.value)}
                                          className="w-full px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12.5px]"
                                        />
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ) : null
                            ) : (
                              <textarea
                                rows={4}
                                value={jsonByTool[qn] ?? '{}'}
                                onChange={(e) => setJsonByTool((p) => ({ ...p, [qn]: e.target.value }))}
                                className="w-full p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tech text-[12px]"
                              />
                            )}

                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => runTool(t)}
                                disabled={callingTool === qn}
                                className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 btn-press cursor-pointer"
                              >
                                <Play className="w-3.5 h-3.5 fill-current" />
                                {callingTool === qn ? bi('运行中...', 'Running...') : bi('运行', 'Run')}
                              </button>
                              {res && (
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`text-[12px] font-medium inline-flex items-center gap-1 ${
                                      res.isError ? 'text-[var(--accent-danger)]' : 'text-[var(--accent-ok)]'
                                    }`}
                                  >
                                    {res.isError ? <XCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                                    {res.isError ? bi('失败', 'Error') : bi('成功', 'OK')}
                                    {res.latencyMs > 0 ? ` · ${res.latencyMs}ms` : ''}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      navigator.clipboard?.writeText(res.output).catch(() => {});
                                      setCopiedTool(qn);
                                      setTimeout(() => setCopiedTool(null), 1400);
                                    }}
                                    className="p-1 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                                  >
                                    {copiedTool === qn ? <Check className="w-3.5 h-3.5 text-[var(--accent-ok)]" /> : <Copy className="w-3.5 h-3.5" />}
                                  </button>
                                </div>
                              )}
                            </div>

                            {res && (
                              <pre className="p-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tech text-[12px] leading-relaxed max-h-64 overflow-auto whitespace-pre-wrap break-words m-0">
                                {res.output}
                              </pre>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ========= 视图 B: 添加外部工具 ========= */}
          {selection.kind === 'add' && (
            <div key="add-srv" className="space-y-6 animate-view-in">
              <h1 className="text-[20px] font-semibold">{bi('添加外部工具', 'Add External Service')}</h1>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {MCP_PRESETS.map((preset) => {
                  const installed = servers.find((s) => s.config.id === preset.id);
                  return (
                    <div key={preset.id} className="surface-card rounded-2xl p-4 flex flex-col justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14.5px] font-semibold">{bi(preset.nameZh, preset.nameEn)}</span>
                          {installed && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]">
                              {bi('已添加', 'Added')}
                            </span>
                          )}
                        </div>
                        <p className="text-[12.5px] text-[var(--ink-secondary)] leading-relaxed m-0">
                          {bi(preset.descZh, preset.descEn)}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        {preset.docsUrl ? (
                          <a
                            href={preset.docsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1"
                          >
                            {bi('文档', 'Docs')} <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          onClick={() => fillPreset(preset)}
                          className="text-[12px] px-3 py-1.5 rounded-lg bg-[var(--bg-recessed)] hover:bg-[var(--bg-hover)] font-medium cursor-pointer"
                        >
                          {bi('选用', 'Select')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="surface-card rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-[14.5px] font-semibold">{bi('连接配置', 'Connection')}</span>
                  <div className="inline-flex p-1 rounded-xl bg-[var(--bg-recessed)] text-[12px]">
                    {(
                      [
                        { id: 'http', zh: '远程地址', en: 'Remote HTTP' },
                        { id: 'stdio', zh: '本地命令', en: 'Local Command' },
                      ] as const
                    ).map((tr) => (
                      <button
                        key={tr.id}
                        type="button"
                        onClick={() => setSrvTransport(tr.id)}
                        className={`px-3 py-1 rounded-lg transition cursor-pointer ${
                          srvTransport === tr.id
                            ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium shadow-xs'
                            : 'text-[var(--ink-secondary)]'
                        }`}
                      >
                        {bi(tr.zh, tr.en)}
                      </button>
                    ))}
                  </div>
                </div>

                {connectError && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[12.5px] break-all">
                    {connectError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">{bi('服务标识', 'ID')}</label>
                    <input
                      type="text"
                      placeholder="mcd-cn"
                      value={srvId}
                      onChange={(e) => setSrvId(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">{bi('显示名称', 'Name')}</label>
                    <input
                      type="text"
                      placeholder={bi('如：麦当劳中国', 'e.g. McDonald’s China')}
                      value={srvName}
                      onChange={(e) => setSrvName(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                    />
                  </div>
                </div>

                {srvTransport === 'http' ? (
                  <div className="space-y-3.5">
                    <div>
                      <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">{bi('服务地址', 'URL')}</label>
                      <input
                        type="text"
                        placeholder="https://mcp.mcd.cn"
                        value={srvUrl}
                        onChange={(e) => setSrvUrl(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                        {bi('访问凭证（可选）', 'Bearer Token (Optional)')}
                      </label>
                      <input
                        type="password"
                        placeholder="Bearer ..."
                        value={srvToken}
                        onChange={(e) => setSrvToken(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">{bi('启动命令', 'Command')}</label>
                      <input
                        type="text"
                        placeholder="npx / node"
                        value={srvCommand}
                        onChange={(e) => setSrvCommand(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">{bi('参数', 'Args')}</label>
                      <input
                        type="text"
                        placeholder="-y @modelcontextprotocol/..."
                        value={srvArgs}
                        onChange={(e) => setSrvArgs(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                      />
                    </div>
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={handleRegisterServer}
                    disabled={connecting || !srvId.trim() || !srvName.trim()}
                    className="px-5 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] disabled:opacity-45 btn-press cursor-pointer"
                  >
                    {connecting ? bi('连接中...', 'Connecting...') : bi('保存并连接', 'Connect')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ========= 视图 S: 技能库 ========= */}
          {selection.kind === 'skills' && (
            <SkillsPanel
              onRefreshHealth={() => {
                onRefreshHealth();
                api
                  .listSkills()
                  .then((r) => setSkillCount(r.stats.enabled))
                  .catch(() => null);
              }}
              onNotify={flashToast}
            />
          )}

          {/* ========= 视图 C: 权限控制 ========= */}
          {selection.kind === 'policy' && (
            <div key="policy-view" className="space-y-5 animate-view-in">
              <h1 className="text-[20px] font-semibold">{bi('权限控制', 'Permissions')}</h1>

              <div className="surface-card rounded-2xl divide-y divide-[var(--border-subtle)]">
                {orderedRules.map((r) => {
                  const meta = RULE_LABELS[r.id];
                  const rb = riskBadge(r.riskTier);
                  const RiskIcon = rb.Icon;
                  return (
                    <div key={r.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-start gap-3.5 min-w-0">
                        <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${rb.bg} ${rb.color}`}>
                          <RiskIcon className="w-4 h-4" />
                        </span>
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-[14.5px] font-semibold">
                            {meta ? bi(meta.zh, meta.en) : r.name}
                          </div>
                          <div className="text-[12.5px] text-[var(--ink-secondary)]">
                            {meta ? bi(meta.descZh, meta.descEn) : r.description}
                          </div>
                        </div>
                      </div>

                      <div className="inline-flex rounded-xl p-1 bg-[var(--bg-recessed)] text-[12.5px] shrink-0 self-start sm:self-center">
                        {(
                          [
                            { id: 'allow', zh: '允许', en: 'Allow' },
                            { id: 'require_approval', zh: '先问我', en: 'Ask' },
                            { id: 'deny', zh: '禁止', en: 'Deny' },
                          ] as const
                        ).map((act) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => handleRuleChange(r, act.id)}
                            className={`px-3 py-1.5 rounded-lg transition btn-press cursor-pointer ${
                              r.action === act.id
                                ? act.id === 'allow'
                                  ? 'bg-[var(--accent-ok)] text-white font-medium'
                                  : act.id === 'require_approval'
                                    ? 'bg-[var(--accent-warn)] text-white font-medium'
                                    : 'bg-[var(--accent-danger)] text-white font-medium'
                                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                            }`}
                          >
                            {bi(act.zh, act.en)}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {showNewCustomTool && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-backdrop-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowNewCustomTool(false);
          }}
        >
          <div className="popover-surface rounded-2xl w-full max-w-2xl p-6 space-y-4 animate-modal-in max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-semibold">{bi('新建自定义工具', 'Create Custom Tool')}</h3>
              <button
                type="button"
                onClick={() => setShowNewCustomTool(false)}
                className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer text-[13px]"
              >
                {bi('关闭', 'Close')}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                  {bi('工具标识名', 'Tool Slug')}
                </label>
                <input
                  type="text"
                  value={ctName}
                  onChange={(e) => setCtName(e.target.value)}
                  placeholder="parse_metrics_csv"
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                  {bi('运行时', 'Runtime')}
                </label>
                <select
                  value={ctRuntime}
                  onChange={(e) => {
                    const next = e.target.value as CustomToolRuntime;
                    setCtRuntime(next);
                    if (next === 'node') {
                      setCtCode('export default async function run(args) {\n  return { echo: args.text ?? "" };\n}\n');
                    } else if (next === 'shell') {
                      setCtCode('echo "Args: $SHOKEN_TOOL_ARGS"\n');
                    } else {
                      setCtCode('def run(args: dict):\n    return {"echo": args.get("text", "")}\n');
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
                >
                  <option value="python">Python</option>
                  <option value="node">Node.js (ESM)</option>
                  <option value="shell">Shell</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                {bi('功能描述', 'Description')}
              </label>
              <input
                type="text"
                value={ctDesc}
                onChange={(e) => setCtDesc(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13px]"
              />
            </div>

            <div>
              <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">JSON Schema</label>
              <textarea
                rows={4}
                value={ctSchema}
                onChange={(e) => setCtSchema(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12px]"
              />
            </div>

            <div>
              <label className="block text-[12px] text-[var(--ink-secondary)] mb-1">
                {bi('实现源码', 'Source Code')}
              </label>
              <textarea
                rows={7}
                value={ctCode}
                onChange={(e) => setCtCode(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12px]"
              />
            </div>

            {ctError && (
              <div className="px-3.5 py-2.5 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[12.5px]">
                {ctError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewCustomTool(false)}
                className="px-4 py-2 rounded-xl text-[13px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] cursor-pointer"
              >
                {bi('取消', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={handleSaveCustomTool}
                disabled={ctSaving || !ctName.trim() || !ctDesc.trim() || !ctCode.trim()}
                className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] disabled:opacity-40 cursor-pointer"
              >
                {ctSaving ? bi('保存中...', 'Saving...') : bi('保存并热加载', 'Save Tool')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

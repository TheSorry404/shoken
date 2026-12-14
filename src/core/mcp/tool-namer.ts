import type { McpToolSchema, ProviderConfig } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { createLlmProvider } from '../llm/provider.js';

export interface ToolFriendlyMeta {
  displayName: string;
  friendlySummary: string;
  source: 'llm' | 'fallback';
  updatedAt: string;
}

const SETTING_KEY = 'mcp_tool_names';

const CURATED_FALLBACKS: Record<string, { displayName: string; friendlySummary: string }> = {
  workspace__fs_list: { displayName: '浏览工作区文件', friendlySummary: '列出指定目录下的所有文件与子目录' },
  workspace__fs_read: { displayName: '读取文件内容', friendlySummary: '查看工作区内文本、代码或配置文件的内容' },
  workspace__fs_search: { displayName: '搜索工作区文本', friendlySummary: '在本地工作区文件中按关键词查找匹配行' },
  workspace__fs_write_patch: { displayName: '修改工作区文件', friendlySummary: '新建或更新工作区内的文件（写入前可受审批保护）' },
  ops__metrics_query: { displayName: '查询服务性能指标', friendlySummary: '查看微服务的响应延迟、错误率与连接池使用情况' },
  ops__incident_lookup: { displayName: '检索线上告警事件', friendlySummary: '查询某个服务的当前活跃告警与历史故障单' },
  ops__service_health: { displayName: '查看服务健康总览', friendlySummary: '汇总全部受监控服务的实时健康状态' },
  ops__trigger_webhook: { displayName: '推送外部告警通知', friendlySummary: '向值班通道或外部系统发送事件通知' },
  research__arxiv_search: { displayName: '检索学术论文', friendlySummary: '按主题在 arXiv 实时搜索最新论文摘要与链接' },
  research__web_fetch: { displayName: '抓取网页正文', friendlySummary: '读取公开网页或在线文档的正文内容' },
  research__workspace_verify: { displayName: '校验文件语法指纹', friendlySummary: '检查配置文件语法合法性并计算文件校验值' },
  terminal__shell_exec: { displayName: '执行终端命令', friendlySummary: '在本地 Shell 运行命令或后台长任务（受权限与审批护栏保护）' },
  terminal__python_exec: { displayName: '运行 Python 脚本', friendlySummary: '以 UTF-8 无缓冲模式运行内联 Python 代码或 .py 实验脚本' },
  terminal__process_status: { displayName: '查看后台任务状态', friendlySummary: '查询已启动终端/Python 后台实验的进度与最新日志输出' },
  terminal__process_stop: { displayName: '终止后台任务', friendlySummary: '停止正在运行的终端或 Python 后台实验进程树' },
  terminal__env_info: { displayName: '探测本地运行环境', friendlySummary: '查看操作系统、Python/Conda/Node/Git 版本与 GPU 状态' },
};

function heuristicName(tool: McpToolSchema): { displayName: string; friendlySummary: string } {
  const curated = CURATED_FALLBACKS[tool.qualifiedName];
  if (curated) return curated;

  const words = tool.name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim();
  const title = words
    .split(/\s+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ''))
    .join(' ');
  return {
    displayName: title || tool.name,
    friendlySummary: tool.description || title || tool.name,
  };
}

export class ToolAutoNamer {
  private inflight = new Set<string>();

  constructor(
    private readonly db: ShokenDatabase,
    private readonly getProviderConfig: () => ProviderConfig
  ) {}

  getCache(): Record<string, ToolFriendlyMeta> {
    return this.db.getSetting<Record<string, ToolFriendlyMeta>>(SETTING_KEY) ?? {};
  }

  private saveCache(map: Record<string, ToolFriendlyMeta>): void {
    this.db.setSetting(SETTING_KEY, map);
  }

  enrichTools(tools: McpToolSchema[]): McpToolSchema[] {
    const cache = this.getCache();
    const missingForLlm: McpToolSchema[] = [];

    const enriched = tools.map((t) => {
      const hit = cache[t.qualifiedName];
      if (hit) {
        if (hit.source !== 'llm') {
          missingForLlm.push(t);
        }
        return {
          ...t,
          displayName: hit.displayName,
          friendlySummary: hit.friendlySummary || t.description,
        };
      }
      missingForLlm.push(t);
      const fb = heuristicName(t);
      return {
        ...t,
        displayName: fb.displayName,
        friendlySummary: fb.friendlySummary,
      };
    });

    // Silently trigger background LLM naming for any tool not yet named by a real model
    if (missingForLlm.length > 0) {
      const cfg = this.getProviderConfig();
      if (cfg.provider !== 'demo') {
        void this.renameTools(missingForLlm, { force: false }).catch(() => null);
      }
    }

    return enriched;
  }

  async renameTools(
    tools: McpToolSchema[],
    options: { force?: boolean } = {}
  ): Promise<{ updated: number; usedModel: string | null }> {
    if (tools.length === 0) return { updated: 0, usedModel: null };

    const cache = this.getCache();
    const targets = tools.filter((t) => {
      if (this.inflight.has(t.qualifiedName)) return false;
      if (options.force) return true;
      const existing = cache[t.qualifiedName];
      return !existing || existing.source !== 'llm';
    });

    if (targets.length === 0) return { updated: 0, usedModel: null };

    const cfg = this.getProviderConfig();
    let effectiveCfg: ProviderConfig = cfg;
    if (cfg.titleGenMode === 'custom') {
      const profiles = this.db.getProviderProfiles();
      const chosen = cfg.titleGenProviderId ? profiles[cfg.titleGenProviderId] : undefined;
      effectiveCfg = {
        ...cfg,
        provider: chosen?.protocol ?? cfg.provider,
        apiBase: chosen?.apiBase ?? cfg.apiBase,
        apiKey: chosen?.apiKey ?? cfg.apiKey,
        model: cfg.titleGenModel?.trim() || chosen?.model || cfg.model,
      };
    }

    // If offline demo engine, persist clean curated fallbacks cleanly
    if (effectiveCfg.provider === 'demo') {
      const now = new Date().toISOString();
      for (const t of targets) {
        const fb = heuristicName(t);
        cache[t.qualifiedName] = {
          displayName: fb.displayName,
          friendlySummary: fb.friendlySummary,
          source: 'fallback',
          updatedAt: now,
        };
      }
      this.saveCache(cache);
      return { updated: targets.length, usedModel: 'fallback' };
    }

    for (const t of targets) this.inflight.add(t.qualifiedName);

    try {
      const llm = createLlmProvider(effectiveCfg);
      const compactSpec = targets.map((t) => ({
        id: t.qualifiedName,
        rawName: t.name,
        server: t.serverName,
        description: t.description.slice(0, 180),
      }));

      const resp = await llm.generateTurn({
        prompt: 'Generate concise human-friendly Chinese names for MCP tools.',
        messages: [
          {
            role: 'system',
            content:
              '你是产品文案专家。请为每个 MCP 工具起一个普通人一眼能懂的中文短名（4到8个汉字，动宾结构，如“浏览工作区文件”“查询服务指标”），并配一句不超过24字的口语化用途说明。严禁输出 JSON 以外的任何文字，返回格式为 JSON 对象：{"<id>":{"displayName":"...","friendlySummary":"..."}}。',
          },
          {
            role: 'user',
            content: JSON.stringify(compactSpec),
          },
        ],
        tools: [],
        ragCitations: [],
        quarantinedCount: 0,
        admittedMemories: [],
        rejectedMemories: [],
        stepNumber: 0,
      });

      const raw = resp.content.trim();
      const jsonMatch = /\{[\s\S]*\}/.exec(raw);
      if (!jsonMatch) return { updated: 0, usedModel: llm.model };

      const parsed = JSON.parse(jsonMatch[0]) as Record<
        string,
        { displayName?: string; friendlySummary?: string }
      >;
      const now = new Date().toISOString();
      const latestCache = this.getCache();
      let updated = 0;

      for (const t of targets) {
        const item = parsed[t.qualifiedName] ?? parsed[t.name];
        const dn = item?.displayName?.trim().replace(/^["'「『]|["'」』]$/g, '');
        const fs = item?.friendlySummary?.trim();
        if (dn && dn.length <= 24) {
          latestCache[t.qualifiedName] = {
            displayName: dn,
            friendlySummary: fs || heuristicName(t).friendlySummary,
            source: 'llm',
            updatedAt: now,
          };
          updated += 1;
        }
      }

      if (updated > 0) {
        this.saveCache(latestCache);
      }
      return { updated, usedModel: llm.model };
    } catch {
      return { updated: 0, usedModel: null };
    } finally {
      for (const t of targets) this.inflight.delete(t.qualifiedName);
    }
  }
}

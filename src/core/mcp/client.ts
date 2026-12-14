import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import type { McpServerConfig, McpServerStatus, McpToolSchema, RiskTier } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { inferRiskTier } from '../policy/engine.js';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class StdioMcpConnection {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  public connected = false;
  public lastError: string | null = null;
  public latencyMs: number | null = null;

  constructor(
    private readonly config: McpServerConfig,
    private readonly extraEnv: Record<string, string> = {},
    private readonly envFactory?: () => NodeJS.ProcessEnv
  ) {}

  async connect(): Promise<void> {
    if (this.connected && this.proc && !this.proc.killed) return;
    if (!this.config.command) {
      throw new Error(`MCP server "${this.config.name}" missing command for stdio transport`);
    }

    const start = performance.now();
    const baseEnv = this.envFactory ? this.envFactory() : { ...process.env };
    this.proc = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd || process.cwd(),
      env: { ...baseEnv, ...this.extraEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.proc.on('exit', (code) => {
      this.connected = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP server ${this.config.name} exited (code ${code ?? 'null'})`));
      }
      this.pending.clear();
    });

    this.proc.on('error', (err) => {
      this.connected = false;
      this.lastError = err.message;
    });

    const rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as {
          id?: number;
          result?: unknown;
          error?: { code: number; message: string };
        };
        if (typeof msg.id === 'number') {
          const slot = this.pending.get(msg.id);
          if (slot) {
            clearTimeout(slot.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
              slot.reject(new Error(`MCP Error ${msg.error.code}: ${msg.error.message}`));
            } else {
              slot.resolve(msg.result);
            }
          }
        }
      } catch {
        // Ignore non-JSON log lines
      }
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'shoken-harness', version: '0.1.0' },
    });

    this.notify('notifications/initialized', {});
    this.connected = true;
    this.lastError = null;
    this.latencyMs = Math.round(performance.now() - start);
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc || this.proc.killed) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async request(method: string, params: Record<string, unknown>, timeoutMs = 12_000): Promise<unknown> {
    if (!this.proc || this.proc.killed) {
      throw new Error(`MCP stdio process for "${this.config.name}" is not running`);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  close(): void {
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('MCP connection closed'));
    }
    this.pending.clear();
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
  }
}

class HttpMcpConnection {
  public connected = false;
  public lastError: string | null = null;
  public latencyMs: number | null = null;
  private nextId = 1;
  private sessionId: string | null = null;

  constructor(private readonly config: McpServerConfig) {}

  async connect(): Promise<void> {
    if (!this.config.url) throw new Error(`MCP HTTP server "${this.config.name}" missing url`);
    const start = performance.now();
    this.sessionId = null;
    await this.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'shoken-harness', version: '0.2.0' },
    });
    // Send Streamable HTTP initialized notification (best-effort; some servers return 202/204/405)
    await this.notify('notifications/initialized', {}).catch(() => null);
    this.connected = true;
    this.lastError = null;
    this.latencyMs = Math.round(performance.now() - start);
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.config.headers ?? {}),
    };
    if (this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }
    return headers;
  }

  private async notify(method: string, params: Record<string, unknown>): Promise<void> {
    await fetch(this.config.url!, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', method, params }),
      signal: AbortSignal.timeout(8_000),
    });
  }

  private parseSseRpc(rawText: string, expectedId: number): { result?: unknown; error?: { code: number; message: string } } {
    const dataLines = rawText
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter((l) => l && l !== '[DONE]');

    let fallback: { result?: unknown; error?: { code: number; message: string } } | null = null;
    for (const payload of dataLines) {
      try {
        const parsed = JSON.parse(payload) as {
          id?: number;
          result?: unknown;
          error?: { code: number; message: string };
        };
        if (parsed.id === expectedId) return parsed;
        if (parsed.result !== undefined || parsed.error !== undefined) fallback = parsed;
      } catch {
        // Ignore partial SSE comment/heartbeat frames
      }
    }
    if (fallback) return fallback;
    throw new Error(`Invalid SSE MCP payload: ${rawText.slice(0, 180)}`);
  }

  async request(method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> {
    const id = this.nextId++;
    const res = await fetch(this.config.url!, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const sid = res.headers.get('mcp-session-id') || res.headers.get('Mcp-Session-Id');
    if (sid) this.sessionId = sid;

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`MCP HTTP ${res.status}: ${txt.slice(0, 220)}`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const body = contentType.includes('text/event-stream')
      ? this.parseSseRpc(await res.text(), id)
      : ((await res.json()) as { result?: unknown; error?: { code: number; message: string } });

    if (body.error) {
      throw new Error(`MCP Error ${body.error.code}: ${body.error.message}`);
    }
    return body.result;
  }

  close(): void {
    this.connected = false;
    this.sessionId = null;
  }
}

export class McpHub {
  private connections = new Map<string, StdioMcpConnection | HttpMcpConnection>();
  private toolCache = new Map<string, McpToolSchema[]>();
  private errors = new Map<string, string | null>();

  constructor(
    private readonly db: ShokenDatabase,
    private readonly workspaceDir: string,
    private readonly envFactory?: () => NodeJS.ProcessEnv
  ) {}

  ensureBuiltinServers(serverScripts: {
    workspaceScript: string;
    opsScript: string;
    researchScript?: string;
  }): void {
    const now = new Date().toISOString();
    const builtins: McpServerConfig[] = [
      {
        id: 'workspace',
        name: '工作区文件系统',
        description: '受沙箱保护的本地文件浏览、全文检索与审批写入服务。',
        transport: 'stdio',
        command: process.execPath,
        args: [serverScripts.workspaceScript],
        enabled: true,
        builtin: true,
        createdAt: now,
      },
      ...(serverScripts.researchScript
        ? [
            {
              id: 'research',
              name: '学术检索与网页抓取',
              description: '实时检索 arXiv 论文、抓取公开网页正文并校验本地文件指纹。',
              transport: 'stdio' as const,
              command: process.execPath,
              args: [serverScripts.researchScript],
              enabled: true,
              builtin: true,
              createdAt: now,
            },
          ]
        : []),
      {
        id: 'ops',
        name: '服务监控与事件台',
        description: '查询微服务延迟、连接池指标、线上告警事件与值班通知。',
        transport: 'stdio',
        command: process.execPath,
        args: [serverScripts.opsScript],
        enabled: true,
        builtin: true,
        createdAt: now,
      },
    ];

    for (const b of builtins) {
      this.db.upsertMcpServer(b);
    }
  }

  async reconnectStdioServers(): Promise<void> {
    const configs = this.db.listMcpServers().filter((c) => c.enabled && c.transport === 'stdio');
    for (const cfg of configs) {
      if (!this.connections.has(cfg.id)) continue;
      try {
        await this.connectServer(cfg);
      } catch {
        // Non-fatal: server error is recorded on status
      }
    }
  }

  async connectAll(): Promise<McpServerStatus[]> {
    const configs = this.db.listMcpServers();
    const statuses: McpServerStatus[] = [];
    for (const cfg of configs) {
      if (cfg.enabled) {
        statuses.push(await this.connectServer(cfg));
      } else {
        statuses.push({
          config: cfg,
          connected: false,
          latencyMs: null,
          toolCount: 0,
          tools: [],
          error: null,
        });
      }
    }
    return statuses;
  }

  async connectServer(cfg: McpServerConfig): Promise<McpServerStatus> {
    this.disconnectServer(cfg.id);
    const conn =
      cfg.transport === 'stdio'
        ? new StdioMcpConnection(cfg, { SHOKEN_WORKSPACE_DIR: this.workspaceDir }, this.envFactory)
        : new HttpMcpConnection(cfg);
    this.connections.set(cfg.id, conn);

    try {
      await conn.connect();
      const rawToolsRes = (await conn.request('tools/list', {})) as {
        tools?: Array<{
          name: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
          annotations?: { riskTier?: RiskTier };
        }>;
      };

      const tools: McpToolSchema[] = (rawToolsRes.tools ?? []).map((t) => {
        const qualifiedName = `${cfg.id}__${t.name}`;
        return {
          name: t.name,
          qualifiedName,
          serverId: cfg.id,
          serverName: cfg.name,
          description: t.description ?? '',
          inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
          riskTier: inferRiskTier(t.name, t.annotations?.riskTier),
        };
      });

      this.toolCache.set(cfg.id, tools);
      this.errors.set(cfg.id, null);

      return {
        config: cfg,
        connected: true,
        latencyMs: conn.latencyMs,
        toolCount: tools.length,
        tools,
        error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.errors.set(cfg.id, msg);
      this.toolCache.set(cfg.id, []);
      return {
        config: cfg,
        connected: false,
        latencyMs: null,
        toolCount: 0,
        tools: [],
        error: msg,
      };
    }
  }

  disconnectServer(serverId: string): void {
    const existing = this.connections.get(serverId);
    if (existing) {
      existing.close();
      this.connections.delete(serverId);
    }
  }

  listStatuses(): McpServerStatus[] {
    return this.db.listMcpServers().map((cfg) => {
      const conn = this.connections.get(cfg.id);
      const tools = this.toolCache.get(cfg.id) ?? [];
      return {
        config: cfg,
        connected: Boolean(conn?.connected),
        latencyMs: conn?.latencyMs ?? null,
        toolCount: tools.length,
        tools,
        error: this.errors.get(cfg.id) ?? conn?.lastError ?? null,
      };
    });
  }

  listAllTools(): McpToolSchema[] {
    const out: McpToolSchema[] = [];
    for (const status of this.listStatuses()) {
      if (status.config.enabled && status.connected) {
        out.push(...status.tools);
      }
    }
    return out;
  }

  findTool(qualifiedName: string): McpToolSchema | null {
    return this.listAllTools().find((t) => t.qualifiedName === qualifiedName) ?? null;
  }

  async callTool(
    qualifiedName: string,
    args: Record<string, unknown>
  ): Promise<{ output: string; isError: boolean; latencyMs: number }> {
    const start = performance.now();
    const sepIdx = qualifiedName.indexOf('__');
    if (sepIdx === -1) {
      return {
        output: `Invalid qualified tool name "${qualifiedName}". Expected "<serverId>__<toolName>".`,
        isError: true,
        latencyMs: 0,
      };
    }

    const serverId = qualifiedName.slice(0, sepIdx);
    const toolName = qualifiedName.slice(sepIdx + 2);
    let conn = this.connections.get(serverId);

    if (!conn || !conn.connected) {
      const cfg = this.db.listMcpServers().find((s) => s.id === serverId);
      if (!cfg || !cfg.enabled) {
        return {
          output: `MCP server "${serverId}" is not enabled or configured.`,
          isError: true,
          latencyMs: Math.round(performance.now() - start),
        };
      }
      await this.connectServer(cfg);
      conn = this.connections.get(serverId);
    }

    if (!conn || !conn.connected) {
      return {
        output: `MCP server "${serverId}" failed to connect.`,
        isError: true,
        latencyMs: Math.round(performance.now() - start),
      };
    }

    try {
      const res = (await conn.request('tools/call', { name: toolName, arguments: args })) as {
        content?: Array<{ type: string; text?: string }>;
        isError?: boolean;
      };
      const text = (res.content ?? [])
        .map((c) => c.text ?? JSON.stringify(c))
        .join('\n');
      return {
        output: text || '{}',
        isError: Boolean(res.isError),
        latencyMs: Math.round(performance.now() - start),
      };
    } catch (err) {
      return {
        output: err instanceof Error ? err.message : String(err),
        isError: true,
        latencyMs: Math.round(performance.now() - start),
      };
    }
  }

  async registerServer(input: Omit<McpServerConfig, 'createdAt' | 'builtin'>): Promise<McpServerStatus> {
    const cfg: McpServerConfig = {
      ...input,
      builtin: false,
      createdAt: new Date().toISOString(),
    };
    this.db.upsertMcpServer(cfg);
    if (cfg.enabled) {
      return this.connectServer(cfg);
    }
    return {
      config: cfg,
      connected: false,
      latencyMs: null,
      toolCount: 0,
      tools: [],
      error: null,
    };
  }

  removeServer(id: string): void {
    this.disconnectServer(id);
    this.toolCache.delete(id);
    this.db.deleteMcpServer(id);
  }

  closeAll(): void {
    for (const [id] of this.connections) {
      this.disconnectServer(id);
    }
  }
}

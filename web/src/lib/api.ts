import { buildApiUrl, buildAuthHeaders } from './connection';
import { recordHttpDiagnosticError } from './client-context';
import type {
  ApprovalRecord,
  ClientContextSnapshot,
  CustomToolRecord,
  CustomToolRuntime,
  EvalCase,
  EvalRunRecord,
  FindingRecord,
  FreeformMemoryIngestResult,
  HealthResponse,
  LedgerKind,
  LlmWireExchange,
  McpServerStatus,
  MemoryConflictPair,
  MemoryEntry,
  MemoryGateEvaluation,
  MemoryTier,
  ModelContextMetadata,
  NetworkProxyStatus,
  NetworkProxyTestResult,
  PolicyAction,
  PolicyRule,
  ProviderTestResult,
  ProxyMode,
  RagDocument,
  RagIngestResult,
  RagSearchResponse,
  ResearchLedgerEntry,
  RunDiffSummary,
  RunOptions,
  RunRecord,
  SavedProviderProfile,
  SessionRecord,
  SettingsPayload,
  SkillDirectoryStatus,
  SkillMatchResult,
  SkillRecord,
  SkillWatcherStatus,
  SubagentRunRecord,
  TaskPlanSnapshot,
  TrajectoryStep,
  UiLanguage,
  VectorBackendType,
  VectorStoreHealth,
} from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(buildApiUrl(url), {
    headers: {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(),
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as { error?: string }).error || `Request failed (${res.status})`;
    recordHttpDiagnosticError(url, res.status, msg);
    const err = new Error(msg) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),

  // Sessions & Runs
  listSessions: () => request<{ sessions: SessionRecord[] }>('/api/sessions'),
  createSession: (title?: string) =>
    request<{ session: SessionRecord }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  renameSession: (id: string, title: string) =>
    request<{ session: SessionRecord }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  updateSession: (id: string, patch: { title?: string; archived?: boolean }) =>
    request<{ session: SessionRecord }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteSession: (id: string) =>
    request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getSessionThread: (id: string) =>
    request<{
      session: SessionRecord;
      items: Array<{
        run: RunRecord;
        steps: TrajectoryStep[];
        checkpoints: Array<{ stepIndex: number; createdAt: string }>;
        approvals: ApprovalRecord[];
        plan: TaskPlanSnapshot | null;
      }>;
      ledger: ResearchLedgerEntry[];
      findings: FindingRecord[];
    }>(`/api/sessions/${encodeURIComponent(id)}/thread`),
  uploadSessionAttachments: (
    sessionId: string,
    files: Array<{ filename: string; content: string; mimeType?: string }>
  ) =>
    request<{ count: number; entries: ResearchLedgerEntry[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/attachments`,
      { method: 'POST', body: JSON.stringify({ files }) }
    ),
  uploadSessionFiles: async (sessionId: string, files: File[]) => {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f, f.name);
    }
    const res = await fetch(buildApiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/attachments`), {
      method: 'POST',
      headers: { ...buildAuthHeaders() },
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data as { error?: string }).error || `Upload failed (${res.status})`;
      recordHttpDiagnosticError(`/api/sessions/${sessionId}/attachments`, res.status, msg);
      throw new Error(msg);
    }
    return data as {
      count: number;
      entries: ResearchLedgerEntry[];
      files?: Array<{ filename: string; category: string; summaryNote: string; sizeBytes: number }>;
    };
  },
  listSessionLedger: (sessionId: string) =>
    request<{ entries: ResearchLedgerEntry[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/ledger`),
  upsertSessionLedger: (
    sessionId: string,
    body: {
      kind: LedgerKind;
      key: string;
      title: string;
      summary: string;
      status?: 'active' | 'resolved' | 'failed' | 'superseded';
      metrics?: Record<string, string | number | boolean>;
      pinned?: boolean;
    }
  ) =>
    request<{ entry: ResearchLedgerEntry }>(`/api/sessions/${encodeURIComponent(sessionId)}/ledger`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteSessionLedger: (sessionId: string, entryId: string) =>
    request<{ ok: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/ledger/${encodeURIComponent(entryId)}`,
      { method: 'DELETE' }
    ),
  getSessionProceedings: (sessionId: string) =>
    request<{ findings: FindingRecord[]; plans: TaskPlanSnapshot[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/proceedings`
    ),
  listSessionWire: (sessionId: string) =>
    request<{ exchanges: LlmWireExchange[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/wire`
    ),
  listRunWire: (runId: string) =>
    request<{ exchanges: LlmWireExchange[] }>(
      `/api/runs/${encodeURIComponent(runId)}/wire`
    ),
  handoffSession: (id: string) =>
    request<{
      newSession: SessionRecord;
      handoffMarkdown: string;
      artifactId: string | null;
      compressedRuns: number;
    }>(`/api/sessions/${encodeURIComponent(id)}/handoff`, { method: 'POST' }),
  getArtifact: (id: string, offset = 0, limit = 4000) =>
    request<{
      meta: Record<string, unknown> | null;
      slice: { ok: boolean; content: string; totalChars: number };
    }>(`/api/artifacts/${encodeURIComponent(id)}?offset=${offset}&limit=${limit}`),

  listRuns: (sessionId?: string) =>
    request<{ runs: RunRecord[] }>(sessionId ? `/api/runs?sessionId=${encodeURIComponent(sessionId)}` : '/api/runs'),
  createRun: (input: {
    sessionId?: string;
    prompt: string;
    options?: Partial<RunOptions>;
    clientContext?: ClientContextSnapshot;
  }) =>
    request<{ run: RunRecord }>('/api/runs', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  cancelRun: (runId: string) =>
    request<{ run: RunRecord }>(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    }),
  getRunDetail: (runId: string) =>
    request<{
      run: RunRecord;
      steps: TrajectoryStep[];
      checkpoints: Array<{ stepIndex: number; createdAt: string }>;
      approvals: ApprovalRecord[];
    }>(`/api/runs/${encodeURIComponent(runId)}`),

  forkRun: (
    runId: string,
    input: {
      stepIndex: number;
      forkNote?: string;
      injectedObservation?: string;
      optionsOverride?: Partial<RunOptions>;
    }
  ) =>
    request<{ run: RunRecord }>(`/api/runs/${encodeURIComponent(runId)}/fork`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  diffRuns: (a: string, b: string) =>
    request<{ diff: RunDiffSummary }>(`/api/diff?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`),

  // Approvals
  resolveApproval: (
    approvalId: string,
    body: { approved: boolean; editedArgs?: Record<string, unknown>; note?: string }
  ) =>
    request<{ approval: ApprovalRecord }>(`/api/approvals/${encodeURIComponent(approvalId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Hybrid RAG & Vector Store
  listRagDocuments: () =>
    request<{
      documents: RagDocument[];
      vectorBackend: VectorBackendType;
      embedModel: string;
      remoteEmbedConfigured: boolean;
    }>('/api/rag/documents'),
  ingestRagDocument: (body: {
    title: string;
    sourcePath?: string;
    content: string;
    maxChunkTokens?: number;
    overlapLines?: number;
  }) =>
    request<RagIngestResult>('/api/rag/documents', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadRagFiles: (body: {
    files: Array<{ filename: string; content: string; mimeType?: string }>;
    maxChunkTokens?: number;
    overlapLines?: number;
  }) =>
    request<{ count: number; results: RagIngestResult[] }>('/api/rag/upload', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadRagBinaryFiles: async (
    files: File[],
    options: { maxChunkTokens?: number; overlapLines?: number } = {}
  ) => {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f, f.name);
    }
    if (options.maxChunkTokens) form.append('maxChunkTokens', String(options.maxChunkTokens));
    if (options.overlapLines !== undefined) form.append('overlapLines', String(options.overlapLines));
    const res = await fetch(buildApiUrl('/api/rag/upload'), {
      method: 'POST',
      headers: { ...buildAuthHeaders() },
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data as { error?: string }).error || `Upload failed (${res.status})`;
      recordHttpDiagnosticError('/api/rag/upload', res.status, msg);
      throw new Error(msg);
    }
    return data as { count: number; results: RagIngestResult[] };
  },
  reindexRag: () =>
    request<{
      documentCount: number;
      chunkCount: number;
      embeddingBackend: 'remote' | 'local-hash';
      embeddingDim: number;
      vectorBackend: VectorBackendType;
      latencyMs: number;
    }>('/api/rag/reindex', { method: 'POST' }),
  testVectorStore: (body?: {
    vectorBackend?: VectorBackendType;
    qdrantUrl?: string;
    qdrantApiKey?: string;
    qdrantCollection?: string;
  }) =>
    request<VectorStoreHealth>('/api/rag/vector-test', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  deleteRagDocument: (id: string) =>
    request<{ ok: boolean }>(`/api/rag/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  searchRag: (body: { query: string; mode?: 'hybrid' | 'bm25' | 'vector'; topK?: number; tokenBudget?: number }) =>
    request<RagSearchResponse>('/api/rag/search', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Memory
  listMemories: (tier?: MemoryTier) =>
    request<{ memories: MemoryEntry[] }>(tier ? `/api/memory?tier=${tier}` : '/api/memory'),
  createMemory: (body: {
    tier: MemoryTier;
    title: string;
    content: string;
    tags: string[];
    confidence: number;
    pinned: boolean;
    stale: boolean;
  }) =>
    request<{ memory: MemoryEntry }>('/api/memory', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateMemory: (id: string, patch: Partial<Pick<MemoryEntry, 'pinned' | 'stale' | 'confidence'>>) =>
    request<{ memory: MemoryEntry }>(`/api/memory/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  simulateMemoryGate: (query: string, admitThreshold?: number) =>
    request<{
      threshold: number;
      admitted: MemoryGateEvaluation[];
      allEvaluations: MemoryGateEvaluation[];
    }>('/api/memory/simulate-gate', {
      method: 'POST',
      body: JSON.stringify({ query, admitThreshold }),
    }),
  ingestFreeformMemory: (body: { rawText: string; defaultPinned?: boolean; tags?: string[] }) =>
    request<FreeformMemoryIngestResult>('/api/memory/ingest-freeform', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listMemoryConflicts: () => request<{ conflicts: MemoryConflictPair[] }>('/api/memory/conflicts'),
  resolveMemoryConflict: (body: {
    memoryAId: string;
    memoryBId: string;
    action: 'keep_a' | 'keep_b' | 'merge' | 'dismiss';
    mergedTitle?: string;
    mergedContent?: string;
  }) =>
    request<{ ok: boolean; kept?: MemoryEntry; archivedId?: string }>('/api/memory/conflicts/resolve', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // MCP & Policy
  listMcpServers: () => request<{ servers: McpServerStatus[] }>('/api/mcp/servers'),
  renameMcpTools: (body?: { serverId?: string; force?: boolean }) =>
    request<{ updated: number; usedModel: string | null; servers: McpServerStatus[] }>('/api/mcp/tools/rename', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  registerMcpServer: (body: {
    id: string;
    name: string;
    description: string;
    transport: 'stdio' | 'http';
    command?: string;
    args?: string[];
    url?: string;
    headers?: Record<string, string>;
    enabled: boolean;
  }) =>
    request<{ server: McpServerStatus }>('/api/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reconnectMcpServer: (id: string) =>
    request<{ server: McpServerStatus }>(`/api/mcp/servers/${encodeURIComponent(id)}/reconnect`, {
      method: 'POST',
    }),
  deleteMcpServer: (id: string) =>
    request<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  callMcpTool: (qualifiedName: string, args: Record<string, unknown>) =>
    request<{ output: string; isError: boolean; latencyMs: number }>('/api/mcp/tools/call', {
      method: 'POST',
      body: JSON.stringify({ qualifiedName, arguments: args }),
    }),

  listPolicyRules: () => request<{ rules: PolicyRule[] }>('/api/policy/rules'),
  updatePolicyRule: (id: string, body: { action?: PolicyAction; enabled?: boolean }) =>
    request<{ rule: PolicyRule }>(`/api/policy/rules/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  // Self-Evolving Custom Forged Tools
  listCustomTools: () => request<{ tools: CustomToolRecord[] }>('/api/custom-tools'),
  upsertCustomTool: (body: {
    name: string;
    description: string;
    runtime: CustomToolRuntime;
    code: string;
    inputSchema?: Record<string, unknown>;
    riskTier?: 'read' | 'write' | 'external' | 'exec';
    timeoutSeconds?: number;
    enabled?: boolean;
  }) =>
    request<{ tool: CustomToolRecord; tools: CustomToolRecord[] }>('/api/custom-tools', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteCustomTool: (name: string) =>
    request<{ ok: boolean; name: string; tools: CustomToolRecord[] }>(
      `/api/custom-tools/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    ),

  // Skills (SKILL.md Progressive Disclosure & Mid-Reasoning Retrieval)
  listSkills: (lang?: UiLanguage) =>
    request<{
      skills: SkillRecord[];
      directories?: SkillDirectoryStatus[];
      watcher?: SkillWatcherStatus;
      stats: { total: number; enabled: number; pinned: number; quarantined: number };
    }>(lang ? `/api/skills?lang=${encodeURIComponent(lang)}` : '/api/skills'),
  importSkillFromGit: (url: string) =>
    request<{ skill: SkillRecord; resolvedUrl: string }>('/api/skills/import-git', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  // Isolated Sub-Agent Workspace Sandboxes
  listSubagents: (sessionId?: string) =>
    request<{ subagents: SubagentRunRecord[] }>(
      sessionId ? `/api/subagents?sessionId=${encodeURIComponent(sessionId)}` : '/api/subagents'
    ),
  spawnSubagent: (body: {
    sessionId: string;
    parentRunId?: string | null;
    title?: string;
    prompt: string;
    maxSteps?: number;
  }) =>
    request<{ subagent: SubagentRunRecord }>('/api/subagents', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  applySubagent: (id: string) =>
    request<{ ok: boolean; appliedFiles: string[]; record?: SubagentRunRecord }>(
      `/api/subagents/${encodeURIComponent(id)}/apply`,
      { method: 'POST' }
    ),
  discardSubagent: (id: string) =>
    request<{ ok: boolean; record?: SubagentRunRecord }>(
      `/api/subagents/${encodeURIComponent(id)}/discard`,
      { method: 'POST' }
    ),
  renameSkills: (body: { lang?: UiLanguage; force?: boolean; limit?: number } = {}) =>
    request<{
      updated: number;
      remaining: number;
      usedModel: string | null;
      skills: SkillRecord[];
    }>('/api/skills/rename', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createOrImportSkill: (body: {
    rawMarkdown?: string;
    name?: string;
    description?: string;
    body?: string;
    triggers?: string[];
    tags?: string[];
    enabled?: boolean;
    pinned?: boolean;
  }) =>
    request<{ skill: SkillRecord }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateSkill: (
    name: string,
    patch: Partial<{
      description: string;
      body: string;
      triggers: string[];
      tags: string[];
      enabled: boolean;
      pinned: boolean;
    }>
  ) =>
    request<{ skill: SkillRecord }>(`/api/skills/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteSkill: (name: string) =>
    request<{ ok: boolean }>(`/api/skills/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  searchSkills: (body: { query: string; contextHint?: string; topK?: number; includeDisabled?: boolean }) =>
    request<{ query: string; latencyMs: number; matches: SkillMatchResult[] }>('/api/skills/search', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reloadSkills: () =>
    request<{ skills: SkillRecord[]; directories?: SkillDirectoryStatus[]; count: number }>(
      '/api/skills/reload',
      { method: 'POST' }
    ),
  readSkillResource: (name: string, resourcePath: string) =>
    request<{ name: string; resourcePath: string; content: string }>(
      `/api/skills/${encodeURIComponent(name)}/resource?path=${encodeURIComponent(resourcePath)}`
    ),

  // Eval
  listEvalCases: () => request<{ cases: EvalCase[] }>('/api/eval/cases'),
  listEvalRuns: () => request<{ runs: EvalRunRecord[] }>('/api/eval/runs'),
  runEvalSuite: (caseIds?: string[], suite: 'all' | 'core' | 'long_horizon' = 'all') =>
    request<{ evalRun: EvalRunRecord }>('/api/eval/run', {
      method: 'POST',
      body: JSON.stringify({ caseIds, suite }),
    }),

  // Settings & Per-Provider Profiles
  getSettings: () =>
    request<{
      settings: SettingsPayload;
      profiles: SavedProviderProfile[];
      networkStatus?: NetworkProxyStatus;
    }>('/api/settings'),
  updateSettings: (patch: Partial<SettingsPayload>) =>
    request<{
      settings: SettingsPayload;
      profiles: SavedProviderProfile[];
      networkStatus?: NetworkProxyStatus;
    }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  getNetworkProxyStatus: () => request<{ networkStatus: NetworkProxyStatus }>('/api/network/proxy'),
  testNetworkProxy: (body: {
    proxyMode?: ProxyMode;
    proxyUrl?: string;
    proxyBypass?: string;
    targetUrl?: string;
  }) =>
    request<NetworkProxyTestResult>('/api/network/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  saveProviderProfile: (
    id: string,
    body: {
      name: string;
      protocol: 'demo' | 'openai' | 'anthropic';
      apiBase: string;
      apiKey: string;
      model: string;
      temperature?: number | null;
      maxContextTokens?: number | null;
      defaultMaxSteps?: number | null;
      embedModel?: string;
      embedApiBase?: string;
      embedApiKey?: string;
      custom?: boolean;
      activate?: boolean;
    }
  ) =>
    request<{
      profile: SavedProviderProfile;
      profiles: SavedProviderProfile[];
      settings: SettingsPayload;
    }>(`/api/providers/profiles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteProviderProfile: (id: string) =>
    request<{ ok: boolean; profiles: SavedProviderProfile[] }>(
      `/api/providers/profiles/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  testProviderConnection: (body: {
    presetId?: string;
    protocol: 'demo' | 'openai' | 'anthropic';
    apiBase: string;
    apiKey: string;
    model: string;
  }) =>
    request<ProviderTestResult>('/api/providers/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  fetchProviderModels: (body: {
    presetId?: string;
    protocol: 'demo' | 'openai' | 'anthropic';
    apiBase: string;
    apiKey: string;
  }) =>
    request<{ models: string[]; modelMeta?: Record<string, ModelContextMetadata> }>('/api/providers/models', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

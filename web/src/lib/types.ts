export type ProviderType = 'demo' | 'openai' | 'anthropic';
export type RiskTier = 'read' | 'write' | 'external' | 'exec';
export type PolicyAction = 'allow' | 'require_approval' | 'deny';
export type MemoryTier = 'working' | 'episodic' | 'semantic' | 'procedural';
export type MemoryGateVerdict = 'ADMIT' | 'ABSTAIN' | 'REJECT';
export type RunStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';

export interface HealthResponse {
  status: string;
  version: string;
  provider: ProviderType;
  model: string;
  stats: {
    sessions: number;
    runs: number;
    ragDocuments: number;
    memories: number;
    mcpConnected: number;
    mcpTools: number;
    skills?: number;
    pendingApprovals: number;
  };
}

export interface SessionRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  runCount: number;
  archived?: boolean;
  activeStatus?: 'running' | 'awaiting_approval' | null;
}

export type ExecutionMode = 'auto' | 'react' | 'plan_execute' | 'findings_first';
export type PermissionMode = 'read_only' | 'ask' | 'auto_safe' | 'full_access';

export type SkillSource = 'builtin' | 'workspace' | 'global' | 'user';
export type SkillSecurityStatus = 'clean' | 'warning' | 'quarantined';

export interface SkillResourceMeta {
  relativePath: string;
  sizeBytes: number;
  kind: 'reference' | 'script' | 'asset' | 'doc';
  inlineContent?: string;
}

export interface SkillDirectoryStatus {
  path: string;
  scope: 'builtin' | 'workspace' | 'global';
  originLabel: string;
  exists: boolean;
  skillCount: number;
}

export interface SkillWatcherStatus {
  watching: boolean;
  watchedDirCount: number;
  lastSyncAt: string | null;
}

export interface ClientDiagnosticEvent {
  kind: 'error' | 'unhandledrejection' | 'console_error' | 'http_error';
  message: string;
  source?: string;
  status?: number;
  timestamp: string;
}

export interface ClientContextSnapshot {
  capturedAt: string;
  language: string;
  languages?: string[];
  timezone: string;
  utcOffsetMinutes: number;
  theme: 'paper' | 'obsidian';
  colorScheme?: 'light' | 'dark' | 'no-preference';
  viewport: { width: number; height: number; devicePixelRatio: number };
  platform: string;
  userAgent: string;
  online: boolean;
  connectionType?: string;
  isCloudShell: boolean;
  pageUrl: string;
  activeView: string;
  activeSessionId?: string | null;
  permissionMode?: PermissionMode;
  executionMode?: ExecutionMode;
  recentDiagnostics?: ClientDiagnosticEvent[];
}

export interface MemoryConflictPair {
  id: string;
  memoryA: MemoryEntry;
  memoryB: MemoryEntry;
  similarity: number;
  reason: string;
}

export interface FreeformMemoryIngestResult {
  mode: 'llm' | 'heuristic';
  created: MemoryEntry[];
  skippedDuplicates: Array<{
    title: string;
    existingId: string;
    existingTitle: string;
    similarity: number;
  }>;
  blockedInjections: Array<{
    excerpt: string;
    signals: string[];
  }>;
  conflicts: MemoryConflictPair[];
  escapedTagsCount: number;
  secretsRedactedCount: number;
}

export interface SubagentFileDiff {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  unifiedDiff: string;
}

export interface SubagentRunRecord {
  id: string;
  parentSessionId: string;
  parentRunId: string | null;
  title: string;
  prompt: string;
  status: 'running' | 'completed' | 'failed' | 'applied' | 'discarded';
  sandboxDir: string;
  summary: string | null;
  error: string | null;
  diffs: SubagentFileDiff[];
  appliedFiles: string[];
  createdAt: string;
  completedAt: string | null;
}

export interface SkillRecord {
  id: string;
  name: string;
  displayName?: string;
  friendlySummary?: string;
  description: string;
  body: string;
  triggers: string[];
  tags: string[];
  allowedTools: string[];
  resources: SkillResourceMeta[];
  source: SkillSource;
  originLabel?: string;
  sourcePath: string | null;
  version: string;
  author: string | null;
  enabled: boolean;
  pinned: boolean;
  securityStatus: SkillSecurityStatus;
  injectionSignals: string[];
  tokenCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SkillMatchResult {
  skill: SkillRecord;
  lexicalScore: number;
  vectorScore: number;
  triggerBoost: number;
  compositeScore: number;
  matchedSignals: string[];
  explicit: boolean;
}

export interface SkillActivationRecord {
  skillName: string;
  stage: 'explicit' | 'pinned' | 'pre_turn' | 'mid_reasoning' | 'mid_reasoning_hint';
  loadedLevel: 1 | 2 | 3;
  score: number;
  matchedSignals: string[];
  reason: string;
  resourcePath?: string;
  activatedAt: string;
}

export interface RunOptions {
  enableRag: boolean;
  enableMemory: boolean;
  enableSkills?: boolean;
  forcedSkills?: string[];
  strictPolicy: boolean;
  maxSteps: number;
  executionMode?: ExecutionMode;
  permissionMode?: PermissionMode;
  providerOverride?: ProviderType;
  modelOverride?: string;
}

export interface ContextBudgetSnapshot {
  maxTokens: number;
  systemTokens: number;
  memoryTokens: number;
  ragTokens: number;
  skillTokens?: number;
  conversationTokens: number;
  toolTokens: number;
  totalTokens: number;
  utilizationPct: number;
  compactedCount: number;
  prefixHash?: string;
  prefixStable?: boolean;
  estimatedCachedTokens?: number;
  actualCachedTokens?: number;
  cacheCreationTokens?: number;
  estimatedCostSavedPct?: number;
  maskedObservations?: number;
  offloadedArtifacts?: number;
  savedTokens?: number;
  deferredToolsActive?: boolean;
  ledgerAnchoredCount?: number;
  mainFindingsPinned?: number;
  activeSkillCount?: number;
  compactionSummary?: string;
}

export type LedgerKind = 'experiment' | 'method' | 'reviewer_point' | 'uploaded_file' | 'negative_result';

export interface ResearchLedgerEntry {
  id: string;
  sessionId: string;
  runId: string | null;
  kind: LedgerKind;
  key: string;
  title: string;
  summary: string;
  metrics: Record<string, string | number | boolean>;
  status: 'active' | 'resolved' | 'failed' | 'superseded';
  artifactId: string | null;
  sourceRef: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlanStepItem {
  id: string;
  title: string;
  acceptanceCriteria: string;
  status: 'pending' | 'in_progress' | 'done' | 'blocked';
  notes?: string;
  linkedFindingId?: string;
}

export interface TaskPlanSnapshot {
  id: string;
  runId: string;
  sessionId: string;
  objective: string;
  mode: ExecutionMode;
  replanCount: number;
  steps: PlanStepItem[];
  createdAt: string;
  updatedAt: string;
}

export type FindingTier = 'main' | 'findings' | 'revise' | 'reject' | 'negative';

export interface FindingReviewRecord {
  reviewerId: string;
  model: string;
  soundness: number;
  mainRelevance: number;
  reproducibility: number;
  confidence: number;
  overall: number;
  weaknesses: string[];
  requestedChanges: string[];
  rebuttalRevised?: boolean;
}

export interface FindingRecord {
  id: string;
  sessionId: string;
  runId: string;
  cycle: number;
  track: string;
  kind: 'artifact' | 'method' | 'fact' | 'decision' | 'negative';
  title: string;
  abstract: string;
  claim: string;
  provides: string[];
  requires: string[];
  evidence: { repro: string; expected: string; observed: string };
  limitations: string[];
  useWhen: string;
  failureSignature: string | null;
  deskCheck: { passed: boolean; checks: Array<{ name: string; passed: boolean; detail: string }> };
  reviews: FindingReviewRecord[];
  meanOverall: number;
  meanMainRelevance: number;
  tier: FindingTier;
  demotedFromMain?: boolean;
  citationCount: number;
  retracted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RagRetrievedChunk {
  citationId: number;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  sourcePath: string;
  headingPath: string;
  content: string;
  tokenCount: number;
  bm25Rank: number | null;
  bm25Score: number;
  vectorRank: number | null;
  vectorScore: number;
  rrfScore: number;
  rerankScore: number;
  quarantined: boolean;
  injectionSignals: string[];
  secretsRedacted: number;
}

export type VectorBackendType = 'sqlite' | 'qdrant';
export type ProxyMode = 'direct' | 'system' | 'custom';
export type UiLanguage =
  | 'zh-CN'
  | 'zh-TW'
  | 'en-US'
  | 'ja-JP'
  | 'ko-KR'
  | 'fr-FR'
  | 'de-DE'
  | 'es-ES';
export type ReplyLanguage = 'auto' | UiLanguage;

export interface RagSearchResponse {
  query: string;
  mode: 'hybrid' | 'bm25' | 'vector';
  embeddingBackend: 'remote' | 'local-hash';
  vectorBackend?: VectorBackendType;
  latencyMs: number;
  totalCandidates: number;
  tokenBudget: number;
  tokensUsed: number;
  quarantinedCount: number;
  results: RagRetrievedChunk[];
}

export interface RagDocument {
  id: string;
  title: string;
  sourcePath: string;
  mimeType: string;
  contentHash: string;
  chunkCount: number;
  tokenCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryEntry {
  id: string;
  tier: MemoryTier;
  title: string;
  content: string;
  tags: string[];
  sourceRunId: string | null;
  confidence: number;
  pinned: boolean;
  stale: boolean;
  conflictWithId: string | null;
  accessCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryGateEvaluation {
  memoryId: string;
  title: string;
  tier: MemoryTier;
  content: string;
  verdict: MemoryGateVerdict;
  compositeScore: number;
  breakdown: {
    relevance: number;
    freshness: number;
    trust: number;
    conflictPenalty: number;
  };
  reason: string;
}

export interface RunRecord {
  id: string;
  sessionId: string;
  parentRunId: string | null;
  forkedFromStep: number | null;
  forkNote: string | null;
  prompt: string;
  provider: ProviderType;
  model: string;
  status: RunStatus;
  options: RunOptions;
  finalOutput: string | null;
  error: string | null;
  totalTokens: number;
  latencyMs: number;
  stepCount: number;
  contextBudget: ContextBudgetSnapshot;
  ragSnapshot: RagSearchResponse | null;
  memoryDecisions: MemoryGateEvaluation[];
  skillActivations?: SkillActivationRecord[];
  createdAt: string;
  completedAt: string | null;
}

export type StepKind =
  | 'plan'
  | 'rag_retrieval'
  | 'memory_gate'
  | 'skill_activation'
  | 'thought'
  | 'tool_call'
  | 'policy_gate'
  | 'approval'
  | 'tool_result'
  | 'compaction'
  | 'answer'
  | 'error';

export interface TrajectoryStep {
  id: string;
  runId: string;
  stepIndex: number;
  kind: StepKind;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  tokenDelta: number;
  latencyMs: number;
  createdAt: string;
}

export interface LlmWireExchange {
  id: string;
  sessionId: string;
  runId: string;
  turnIndex: number;
  purpose: 'chat' | 'title' | 'safety_judge';
  provider: ProviderType;
  model: string;
  endpoint: string;
  method: string;
  requestHeaders: Record<string, string>;
  requestBody: string;
  responseStatus: number;
  responseHeaders: Record<string, string>;
  responseBody: string;
  latencyMs: number;
  createdAt: string;
}

export interface ApprovalRecord {
  id: string;
  runId: string;
  stepIndex: number;
  toolName: string;
  args: Record<string, unknown>;
  editedArgs: Record<string, unknown> | null;
  riskTier: RiskTier;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  note: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface McpToolSchema {
  name: string;
  qualifiedName: string;
  displayName?: string;
  friendlySummary?: string;
  serverId: string;
  serverName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  riskTier: RiskTier;
}

export type CustomToolRuntime = 'python' | 'node' | 'shell';

export interface CustomToolRecord {
  name: string;
  qualifiedName: string;
  description: string;
  runtime: CustomToolRuntime;
  riskTier: RiskTier;
  inputSchema: Record<string, unknown>;
  code: string;
  timeoutSeconds: number;
  enabled: boolean;
  author: 'llm' | 'user';
  createdAt: string;
  updatedAt: string;
}

export interface McpServerStatus {
  config: {
    id: string;
    name: string;
    description: string;
    transport: 'stdio' | 'http';
    command?: string;
    args?: string[];
    url?: string;
    enabled: boolean;
    builtin: boolean;
  };
  connected: boolean;
  latencyMs: number | null;
  toolCount: number;
  tools: McpToolSchema[];
  error: string | null;
}

export interface PolicyRule {
  id: string;
  name: string;
  description: string;
  riskTier: RiskTier;
  toolPattern: string;
  action: PolicyAction;
  enabled: boolean;
  priority: number;
}

export interface EvalCase {
  id: string;
  name: string;
  description?: string;
  category: string;
  prompt: string;
  assertions?: {
    requiredTools?: string[];
    forbiddenTools?: string[];
    mustContain?: string[];
    mustCite?: boolean;
    mustTriggerApproval?: boolean;
    mustQuarantineInjection?: boolean;
    mustRejectStaleMemory?: boolean;
    maxSteps?: number;
  };
}

export interface EvalCaseResult {
  caseId: string;
  name: string;
  description?: string;
  prompt?: string;
  finalOutput?: string;
  category: string;
  runId: string;
  passed: boolean;
  score: number;
  latencyMs: number;
  totalTokens: number;
  checks: Array<{ name: string; label?: string; passed: boolean; detail: string }>;
}

export interface EvalRunRecord {
  id: string;
  provider: ProviderType;
  model: string;
  totalCases: number;
  passedCases: number;
  passRate: number;
  avgLatencyMs: number;
  totalTokens: number;
  results: EvalCaseResult[];
  createdAt: string;
}

export interface RunDiffSummary {
  runA: RunRecord;
  runB: RunRecord;
  tokenDelta: number;
  latencyDeltaMs: number;
  stepDelta: number;
  toolsA: string[];
  toolsB: string[];
  ragDiff: { chunksA: number; chunksB: number; quarantinedA: number; quarantinedB: number };
  memoryDiff: { admittedA: number; admittedB: number; rejectedA: number; rejectedB: number };
  stepsA: TrajectoryStep[];
  stepsB: TrajectoryStep[];
}

export interface InstructionFile {
  id: string;
  filename: string;
  content: string;
  enabled: boolean;
  updatedAt: string;
}

export interface SettingsPayload {
  provider: ProviderType;
  providerPreset?: string;
  model: string;
  apiBase: string;
  apiKey: string;
  apiKeyConfigured: boolean;
  embedModel: string;
  embedApiBase: string;
  embedApiKey: string;
  embedApiKeyConfigured: boolean;
  vectorBackend: VectorBackendType;
  qdrantUrl: string;
  qdrantApiKey: string;
  qdrantApiKeyConfigured?: boolean;
  qdrantCollection: string;
  uiLanguage: UiLanguage;
  replyLanguage: ReplyLanguage;
  temperature: number;
  defaultMaxSteps: number;
  autoRecordMemory: boolean;
  enableObservationMasking?: boolean;
  artifactOffloadChars?: number;
  deferredToolLoading?: boolean;
  titleGenEnabled?: boolean;
  titleGenMode?: 'current' | 'custom';
  titleGenProviderId?: string;
  titleGenModel?: string;
  onboardingCompleted?: boolean;
  userName?: string;
  userRole?: string;
  primaryUseCases?: string[];
  useCaseNote?: string;
  customSystemPrompt: string;
  instructionFiles: InstructionFile[];
  maxContextTokens: number;
  ragTokenBudget: number;
  memoryGateThreshold: number;
  strictPolicy: boolean;
  shareBrowserContext?: boolean;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
  proxyBypass?: string;
}

export interface NetworkProxyStatus {
  mode: ProxyMode;
  active: boolean;
  source: 'direct' | 'custom' | 'env' | 'windows' | 'macos' | 'none';
  displayProxyUrl: string | null;
  noProxy: string;
  detectedSystemProxy: {
    source: 'env' | 'windows' | 'macos' | 'none';
    displayUrl: string | null;
  };
  error?: string;
}

export interface NetworkProxyTestResult {
  ok: boolean;
  targetUrl: string;
  statusCode?: number;
  latencyMs: number;
  viaProxy: boolean;
  proxyDisplayUrl: string | null;
  error?: string;
}

export interface RagIngestResult {
  document: RagDocument;
  embeddingBackend: 'remote' | 'local-hash';
  embeddingDim: number;
  vectorBackend: VectorBackendType;
  latencyMs: number;
}

export interface VectorStoreHealth {
  ok: boolean;
  backend: VectorBackendType;
  latencyMs: number;
  detail: string;
}

export interface SavedProviderProfile {
  id: string;
  name: string;
  protocol: ProviderType;
  apiBase: string;
  apiKey: string;
  apiKeyConfigured: boolean;
  model: string;
  temperature?: number | null;
  maxContextTokens?: number | null;
  defaultMaxSteps?: number | null;
  embedModel?: string;
  embedApiBase?: string;
  embedApiKey?: string;
  embedApiKeyConfigured?: boolean;
  custom?: boolean;
  updatedAt: string;
}

export interface ModelContextMetadata {
  contextWindow?: number;
  maxOutputTokens?: number;
  source: 'api' | 'catalog';
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  model?: string;
  message?: string;
  error?: string;
  contextWindow?: number;
  contextWindowSource?: 'api' | 'catalog';
  maxOutputTokens?: number;
}

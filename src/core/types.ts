import { z } from 'zod';

export type ProviderType = 'demo' | 'openai' | 'anthropic';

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

export interface InstructionFile {
  id: string;
  filename: string;
  content: string;
  enabled: boolean;
  updatedAt: string;
}

export interface ProviderConfig {
  provider: ProviderType;
  providerPreset?: string;
  model: string;
  apiBase: string;
  apiKey: string;
  embedModel: string;
  embedApiBase: string;
  embedApiKey: string;
  vectorBackend: VectorBackendType;
  qdrantUrl: string;
  qdrantApiKey: string;
  qdrantCollection: string;
  uiLanguage: UiLanguage;
  replyLanguage: ReplyLanguage;
  temperature: number;
  defaultMaxSteps: number;
  autoRecordMemory: boolean;
  enableObservationMasking: boolean;
  artifactOffloadChars: number;
  deferredToolLoading: boolean;
  titleGenEnabled: boolean;
  titleGenMode: 'current' | 'custom';
  titleGenProviderId?: string;
  titleGenModel?: string;
  onboardingCompleted: boolean;
  userName: string;
  userRole: string;
  primaryUseCases: string[];
  useCaseNote: string;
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

export interface SavedProviderProfile {
  id: string;
  name: string;
  protocol: ProviderType;
  apiBase: string;
  apiKey: string;
  model: string;
  temperature?: number;
  maxContextTokens?: number;
  defaultMaxSteps?: number;
  embedModel?: string;
  embedApiBase?: string;
  embedApiKey?: string;
  custom?: boolean;
  updatedAt: string;
}

export type RiskTier = 'read' | 'write' | 'external' | 'exec';
export type PolicyAction = 'allow' | 'require_approval' | 'deny';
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

export interface PolicyRule {
  id: string;
  name: string;
  description: string;
  riskTier: RiskTier;
  toolPattern: string; // glob or exact match, e.g. "*__fs_write*" or "*"
  action: PolicyAction;
  enabled: boolean;
  priority: number;
}

export interface PolicyDecision {
  action: PolicyAction;
  riskTier: RiskTier;
  matchedRuleId: string;
  matchedRuleName: string;
  reason: string;
  redactedArgs?: Record<string, unknown>;
}

export interface SecurityScanResult {
  safe: boolean;
  injectionDetected: boolean;
  injectionSignals: string[];
  secretsRedacted: number;
  sanitizedText: string;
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

export interface RagChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  sourcePath: string;
  chunkIndex: number;
  headingPath: string;
  content: string;
  tokenCount: number;
  embedding: number[];
  lineStart: number;
  lineEnd: number;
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

export interface RagSearchResponse {
  query: string;
  mode: 'hybrid' | 'bm25' | 'vector';
  embeddingBackend: 'remote' | 'local-hash';
  vectorBackend: VectorBackendType;
  latencyMs: number;
  totalCandidates: number;
  tokenBudget: number;
  tokensUsed: number;
  quarantinedCount: number;
  results: RagRetrievedChunk[];
}

export type MemoryTier = 'working' | 'episodic' | 'semantic' | 'procedural';
export type MemoryGateVerdict = 'ADMIT' | 'ABSTAIN' | 'REJECT';

export interface MemoryEntry {
  id: string;
  tier: MemoryTier;
  title: string;
  content: string;
  tags: string[];
  sourceRunId: string | null;
  confidence: number; // 0..1
  pinned: boolean;
  stale: boolean;
  conflictWithId: string | null;
  accessCount: number;
  embedding: number[];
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

export type McpTransport = 'stdio' | 'http';

export interface McpServerConfig {
  id: string;
  name: string;
  description: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
  builtin: boolean;
  createdAt: string;
}

export interface McpToolSchema {
  name: string;
  qualifiedName: string; // serverId__toolName
  displayName?: string;
  friendlySummary?: string;
  serverId: string;
  serverName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  riskTier: RiskTier;
}

export interface McpServerStatus {
  config: McpServerConfig;
  connected: boolean;
  latencyMs: number | null;
  toolCount: number;
  tools: McpToolSchema[];
  error: string | null;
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

export type RunStatus =
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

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
  viewport: {
    width: number;
    height: number;
    devicePixelRatio: number;
  };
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

export type LedgerKind =
  | 'experiment'
  | 'method'
  | 'reviewer_point'
  | 'uploaded_file'
  | 'negative_result';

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

export type PlanStepStatus = 'pending' | 'in_progress' | 'done' | 'blocked';

export interface PlanStepItem {
  id: string;
  title: string;
  acceptanceCriteria: string;
  status: PlanStepStatus;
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

export type FindingKind = 'artifact' | 'method' | 'fact' | 'decision' | 'negative';
export type FindingTier = 'main' | 'findings' | 'revise' | 'reject' | 'negative';

export interface FindingReviewRecord {
  reviewerId: string;
  model: string;
  soundness: number; // 1..5
  mainRelevance: number; // 1..5
  reproducibility: number; // 1..5
  confidence: number; // 1..5
  overall: number; // 1..5
  weaknesses: string[];
  requestedChanges: string[];
  rebuttalRevised?: boolean;
}

export interface DeskCheckResult {
  passed: boolean;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

export interface FindingRecord {
  id: string; // e.g. F-c1-t01-001
  sessionId: string;
  runId: string;
  cycle: number;
  track: string;
  kind: FindingKind;
  title: string;
  abstract: string; // Frozen <= 120 tokens
  claim: string;
  provides: string[];
  requires: string[];
  evidence: {
    repro: string;
    expected: string;
    observed: string;
  };
  limitations: string[];
  useWhen: string;
  failureSignature: string | null;
  deskCheck: DeskCheckResult;
  reviews: FindingReviewRecord[];
  meanOverall: number;
  meanMainRelevance: number;
  tier: FindingTier;
  demotedFromMain?: boolean;
  citationCount: number;
  retracted?: boolean;
  erratum?: string | null;
  createdAt: string;
  updatedAt: string;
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

export interface CheckpointRecord {
  id: string;
  runId: string;
  stepIndex: number;
  messagesJson: string;
  stateJson: string;
  createdAt: string;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface ApprovalRecord {
  id: string;
  runId: string;
  stepIndex: number;
  toolName: string;
  args: Record<string, unknown>;
  editedArgs: Record<string, unknown> | null;
  riskTier: RiskTier;
  reason: string;
  status: ApprovalStatus;
  note: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface EvalCase {
  id: string;
  name: string;
  description: string;
  category:
    | 'rag_grounding'
    | 'mcp_tools'
    | 'policy_hitl'
    | 'prompt_injection'
    | 'memory_gate'
    | 'long_horizon'
    | 'findings_review'
    | 'skill_retrieval';
  prompt: string;
  options: RunOptions;
  autoApproveHitl: boolean;
  assertions: {
    requiredTools?: string[];
    forbiddenTools?: string[];
    mustContain?: string[];
    mustCite?: boolean;
    mustTriggerApproval?: boolean;
    mustQuarantineInjection?: boolean;
    mustRejectStaleMemory?: boolean;
    mustActivateSkill?: string;
    maxSteps?: number;
  };
}

export interface EvalCaseResult {
  caseId: string;
  name: string;
  description?: string;
  prompt?: string;
  finalOutput?: string;
  category: EvalCase['category'];
  runId: string;
  passed: boolean;
  score: number;
  latencyMs: number;
  totalTokens: number;
  checks: Array<{
    name: string;
    label?: string;
    passed: boolean;
    detail: string;
  }>;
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

export interface LiveToolCallProgress {
  index: number;
  id: string;
  name: string;
  argBytes: number;
}

export interface LiveStreamState {
  content: string;
  thought: string;
  turn: number;
  seq: number;
  toolCalls?: LiveToolCallProgress[];
}

export interface HarnessStreamEvent {
  type:
    | 'run.started'
    | 'step.added'
    | 'token.delta'
    | 'thought.delta'
    | 'tool.delta'
    | 'rag.retrieved'
    | 'memory.gated'
    | 'skill.activated'
    | 'skill.suggested'
    | 'approval.requested'
    | 'approval.resolved'
    | 'budget.updated'
    | 'plan.updated'
    | 'ledger.updated'
    | 'proceedings.updated'
    | 'session.titled'
    | 'run.completed'
    | 'run.cancelled'
    | 'run.failed';
  runId: string;
  timestamp: string;
  payload: unknown;
}

export const ClientContextSchema = z
  .object({
    capturedAt: z.string().max(64),
    language: z.string().max(32),
    languages: z.array(z.string().max(32)).max(8).optional(),
    timezone: z.string().max(64),
    utcOffsetMinutes: z.number().int().min(-840).max(840),
    theme: z.enum(['paper', 'obsidian']),
    colorScheme: z.enum(['light', 'dark', 'no-preference']).optional(),
    viewport: z.object({
      width: z.number().int().min(0).max(16384),
      height: z.number().int().min(0).max(16384),
      devicePixelRatio: z.number().min(0.25).max(8),
    }),
    platform: z.string().max(80),
    userAgent: z.string().max(300),
    online: z.boolean(),
    connectionType: z.string().max(32).optional(),
    isCloudShell: z.boolean(),
    pageUrl: z.string().max(240),
    activeView: z.string().max(48),
    activeSessionId: z.string().max(64).nullable().optional(),
    permissionMode: z.enum(['read_only', 'ask', 'auto_safe', 'full_access']).optional(),
    executionMode: z.enum(['auto', 'react', 'plan_execute', 'findings_first']).optional(),
    recentDiagnostics: z
      .array(
        z.object({
          kind: z.enum(['error', 'unhandledrejection', 'console_error', 'http_error']),
          message: z.string().max(320),
          source: z.string().max(160).optional(),
          status: z.number().int().min(100).max(599).optional(),
          timestamp: z.string().max(64),
        })
      )
      .max(10)
      .optional(),
  })
  .optional();

export const CreateRunInputSchema = z.object({
  sessionId: z.string().optional(),
  prompt: z.string().min(1, 'Prompt is required'),
  clientContext: ClientContextSchema,
  options: z
    .object({
      enableRag: z.boolean().default(true),
      enableMemory: z.boolean().default(true),
      enableSkills: z.boolean().default(true),
      forcedSkills: z.array(z.string().min(1).max(80)).max(8).optional(),
      strictPolicy: z.boolean().default(true),
      maxSteps: z.number().int().min(1).max(500).optional(),
      executionMode: z.enum(['auto', 'react', 'plan_execute', 'findings_first']).optional(),
      permissionMode: z
        .enum(['read_only', 'ask', 'auto_safe', 'full_access', 'auto'])
        .transform((v): PermissionMode => (v === 'auto' ? 'auto_safe' : v))
        .optional(),
      providerOverride: z.enum(['demo', 'openai', 'anthropic']).optional(),
      modelOverride: z.string().optional(),
    })
    .optional(),
});

export const ForkRunInputSchema = z.object({
  stepIndex: z.number().int().min(0),
  forkNote: z.string().optional(),
  promptOverride: z.string().optional(),
  injectedObservation: z.string().optional(),
  optionsOverride: z
    .object({
      enableRag: z.boolean().optional(),
      enableMemory: z.boolean().optional(),
      enableSkills: z.boolean().optional(),
      forcedSkills: z.array(z.string().min(1).max(80)).max(8).optional(),
      strictPolicy: z.boolean().optional(),
      maxSteps: z.number().int().min(1).max(500).optional(),
      executionMode: z.enum(['auto', 'react', 'plan_execute', 'findings_first']).optional(),
      permissionMode: z
        .enum(['read_only', 'ask', 'auto_safe', 'full_access', 'auto'])
        .transform((v): PermissionMode => (v === 'auto' ? 'auto_safe' : v))
        .optional(),
      providerOverride: z.enum(['demo', 'openai', 'anthropic']).optional(),
      modelOverride: z.string().optional(),
    })
    .optional(),
});

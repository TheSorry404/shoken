import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProviderConfig } from './types.js';
import { ShokenDatabase } from './storage/db.js';
import { EmbeddingEngine } from './rag/embeddings.js';
import { PluggableVectorStore } from './rag/vector-store.js';
import { HybridRagEngine } from './rag/retriever.js';
import { MemoryManager } from './memory/manager.js';
import { PolicyEngine } from './policy/engine.js';
import { McpHub } from './mcp/client.js';
import { ToolAutoNamer } from './mcp/tool-namer.js';
import { SkillManager } from './skills/manager.js';
import { SkillAutoNamer } from './skills/skill-namer.js';
import { CustomToolManager } from './tools/custom-tools.js';
import { ArtifactStore } from './harness/artifacts.js';
import { ResearchLedgerManager } from './harness/ledger.js';
import { TaskPlanner } from './harness/planner.js';
import { FindingsProceedingsEngine } from './harness/proceedings.js';
import { SubagentWorkspaceManager } from './harness/subagent.js';
import { HarnessRuntime } from './harness/runtime.js';
import { EvalRunner } from './eval/runner.js';
import {
  DEFAULT_PROXY_BYPASS,
  applyGlobalNetworkProxy,
  buildChildProxyEnv,
  getEffectiveNetworkProxyStatus,
  type EffectiveNetworkProxyStatus,
} from './network/proxy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ShokenApp {
  rootDir: string;
  dataDir: string;
  workspaceDir: string;
  db: ShokenDatabase;
  embeddings: EmbeddingEngine;
  vectorStore: PluggableVectorStore;
  rag: HybridRagEngine;
  memory: MemoryManager;
  policy: PolicyEngine;
  mcp: McpHub;
  toolNamer: ToolAutoNamer;
  skills: SkillManager;
  skillNamer: SkillAutoNamer;
  customTools: CustomToolManager;
  artifacts: ArtifactStore;
  ledger: ResearchLedgerManager;
  planner: TaskPlanner;
  proceedings: FindingsProceedingsEngine;
  subagents: SubagentWorkspaceManager;
  runtime: HarnessRuntime;
  evalRunner: EvalRunner;
  getProviderConfig: () => ProviderConfig;
  updateProviderConfig: (patch: Partial<ProviderConfig>) => ProviderConfig;
  getNetworkProxyStatus: () => EffectiveNetworkProxyStatus;
  close: () => void;
}

export function getDefaultProviderConfig(): ProviderConfig {
  const provider = (process.env.SHOKEN_PROVIDER as ProviderConfig['provider']) || 'demo';
  return {
    provider: provider === 'openai' || provider === 'anthropic' ? provider : 'demo',
    providerPreset: process.env.SHOKEN_PROVIDER_PRESET || (provider === 'demo' ? 'demo' : provider),
    model: process.env.SHOKEN_MODEL || (provider === 'demo' ? 'shoken-demo-v1' : 'deepseek-flash'),
    apiBase: process.env.SHOKEN_API_BASE || 'https://api.deepseek.com/v1',
    apiKey: process.env.SHOKEN_API_KEY || '',
    embedModel: process.env.SHOKEN_EMBED_MODEL || 'text-embedding-3-small',
    embedApiBase: process.env.SHOKEN_EMBED_API_BASE || '',
    embedApiKey: process.env.SHOKEN_EMBED_API_KEY || '',
    vectorBackend: process.env.SHOKEN_VECTOR_BACKEND === 'qdrant' ? 'qdrant' : 'sqlite',
    qdrantUrl: process.env.SHOKEN_QDRANT_URL || 'http://127.0.0.1:6333',
    qdrantApiKey: process.env.SHOKEN_QDRANT_API_KEY || '',
    qdrantCollection: process.env.SHOKEN_QDRANT_COLLECTION || 'shoken_rag',
    uiLanguage: 'zh-CN',
    replyLanguage: 'auto',
    temperature: 0.2,
    defaultMaxSteps: 16,
    autoRecordMemory: true,
    enableObservationMasking: true,
    artifactOffloadChars: 16000,
    deferredToolLoading: false,
    titleGenEnabled: true,
    titleGenMode: 'current',
    titleGenProviderId: '',
    titleGenModel: '',
    onboardingCompleted: false,
    userName: '',
    userRole: '',
    primaryUseCases: [],
    useCaseNote: '',
    customSystemPrompt: '',
    instructionFiles: [],
    maxContextTokens: 128000,
    ragTokenBudget: 8000,
    memoryGateThreshold: 0.58,
    strictPolicy: true,
    shareBrowserContext: true,
    proxyMode:
      process.env.SHOKEN_PROXY_MODE === 'system' || process.env.SHOKEN_PROXY_MODE === 'custom'
        ? process.env.SHOKEN_PROXY_MODE
        : 'direct',
    proxyUrl: process.env.SHOKEN_PROXY_URL || '',
    proxyBypass: process.env.SHOKEN_PROXY_BYPASS || DEFAULT_PROXY_BYPASS,
  };
}

function resolveProjectRoot(): string {
  // Works from both dist/src/core and src/core
  let cur = __dirname;
  for (let i = 0; i < 5; i++) {
    if (fs.existsSync(path.join(cur, 'package.json'))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return process.cwd();
}

function migrateLegacyDataDirIfNeeded(rootDir: string, targetDataDir: string, targetDbPath: string): void {
  if (fs.existsSync(targetDbPath)) return;
  const legacyDir = path.resolve(rootDir, '.stratum');
  const legacyDb = path.join(legacyDir, 'stratum.db');
  if (!fs.existsSync(legacyDb)) return;

  fs.mkdirSync(targetDataDir, { recursive: true });
  fs.copyFileSync(legacyDb, targetDbPath);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(`${legacyDb}${suffix}`)) {
      fs.copyFileSync(`${legacyDb}${suffix}`, `${targetDbPath}${suffix}`);
    }
  }
  for (const sub of ['artifacts', 'proceedings']) {
    const srcSub = path.join(legacyDir, sub);
    const dstSub = path.join(targetDataDir, sub);
    if (fs.existsSync(srcSub) && !fs.existsSync(dstSub)) {
      fs.cpSync(srcSub, dstSub, { recursive: true });
    }
  }
}

function isLocalDevCheckout(rootDir: string): boolean {
  return (
    fs.existsSync(path.join(rootDir, '.git')) ||
    fs.existsSync(path.join(rootDir, '.shoken')) ||
    fs.existsSync(path.join(rootDir, '.stratum'))
  );
}

export async function createShokenApp(options: {
  dataDir?: string;
  dbPath?: string;
  workspaceDir?: string;
  seed?: boolean;
  includeExternalSkills?: boolean;
} = {}): Promise<ShokenApp> {
  const rootDir = resolveProjectRoot();
  const envDataDir = process.env.SHOKEN_DATA_DIR || process.env.STRATUM_DATA_DIR;
  const localDev = isLocalDevCheckout(rootDir);
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : envDataDir
      ? path.resolve(envDataDir)
      : localDev
        ? path.resolve(rootDir, '.shoken')
        : path.join(os.homedir(), '.shoken');
  const dbPath = options.dbPath ?? path.join(dataDir, 'shoken.db');
  if (!options.dataDir && !options.dbPath && localDev) {
    migrateLegacyDataDirIfNeeded(rootDir, dataDir, dbPath);
  }
  const workspaceDir = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : localDev
      ? path.join(rootDir, 'data', 'workspace')
      : process.cwd();

  fs.mkdirSync(workspaceDir, { recursive: true });

  const db = new ShokenDatabase(dbPath);
  const defaults = getDefaultProviderConfig();

  const getProviderConfig = (): ProviderConfig => db.getProviderConfig(defaults);
  const mcp = new McpHub(db, workspaceDir, () => buildChildProxyEnv(getProviderConfig()), dataDir);

  // Apply persisted/default network proxy routing immediately at startup
  applyGlobalNetworkProxy(getProviderConfig());

  const updateProviderConfig = (patch: Partial<ProviderConfig>): ProviderConfig => {
    const current = getProviderConfig();
    const next: ProviderConfig = {
      ...current,
      ...patch,
      apiKey: patch.apiKey === '********' ? current.apiKey : (patch.apiKey ?? current.apiKey),
      embedApiKey:
        patch.embedApiKey === '********' ? current.embedApiKey : (patch.embedApiKey ?? current.embedApiKey),
      qdrantApiKey:
        patch.qdrantApiKey === '********' ? current.qdrantApiKey : (patch.qdrantApiKey ?? current.qdrantApiKey),
    };
    db.saveProviderConfig(next);
    const proxyChanged =
      (next.proxyMode ?? 'direct') !== (current.proxyMode ?? 'direct') ||
      (next.proxyUrl ?? '') !== (current.proxyUrl ?? '') ||
      (next.proxyBypass ?? DEFAULT_PROXY_BYPASS) !== (current.proxyBypass ?? DEFAULT_PROXY_BYPASS);
    if (proxyChanged) {
      applyGlobalNetworkProxy(next);
      void mcp.reconnectStdioServers();
    }
    return next;
  };

  const embeddings = new EmbeddingEngine(getProviderConfig);
  const vectorStore = new PluggableVectorStore(db, getProviderConfig);
  const rag = new HybridRagEngine(db, embeddings, vectorStore);
  const memory = new MemoryManager(db, embeddings);
  const policy = new PolicyEngine(db);
  const toolNamer = new ToolAutoNamer(db, getProviderConfig);

  // Resolve compiled JS built-in MCP servers inside dist/src/core/mcp/servers
  const workspaceJs = path.join(rootDir, 'dist', 'src', 'core', 'mcp', 'servers', 'workspace-server.js');
  const opsJs = path.join(rootDir, 'dist', 'src', 'core', 'mcp', 'servers', 'ops-knowledge-server.js');
  const researchJs = path.join(rootDir, 'dist', 'src', 'core', 'mcp', 'servers', 'research-server.js');
  const terminalJs = path.join(rootDir, 'dist', 'src', 'core', 'mcp', 'servers', 'terminal-server.js');
  const customToolsJs = path.join(rootDir, 'dist', 'src', 'core', 'mcp', 'servers', 'custom-tools-server.js');
  const customTools = new CustomToolManager(dataDir, workspaceDir);
  mcp.ensureBuiltinServers({
    workspaceScript: workspaceJs,
    opsScript: opsJs,
    researchScript: researchJs,
    terminalScript: terminalJs,
    customToolsScript: customToolsJs,
  });

  const artifacts = new ArtifactStore(dataDir);
  const ledger = new ResearchLedgerManager(db, artifacts, rag);
  const planner = new TaskPlanner(db);
  const proceedings = new FindingsProceedingsEngine(db, ledger, dataDir, workspaceDir);
  const isTempOrMemoryDb =
    dbPath === ':memory:' ||
    path.resolve(dbPath).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase());
  const includeExternalSkills =
    options.includeExternalSkills !== undefined ? options.includeExternalSkills : !isTempOrMemoryDb;
  const skillNamer = new SkillAutoNamer(db, getProviderConfig);
  const skills = new SkillManager(db, embeddings, rootDir, workspaceDir, dataDir, includeExternalSkills);
  skills.attachNamer(skillNamer);
  await skills.syncFromDisk();
  if (!isTempOrMemoryDb) {
    skills.startWatching();
  }

  const subagents = new SubagentWorkspaceManager(db, workspaceDir, dataDir, getProviderConfig);

  const runtime = new HarnessRuntime(
    db,
    rag,
    memory,
    mcp,
    policy,
    getProviderConfig,
    artifacts,
    ledger,
    planner,
    proceedings,
    skills,
    subagents,
    customTools
  );
  const evalRunner = new EvalRunner(db, runtime, getProviderConfig, workspaceDir, ledger, proceedings);

  // Seed sample documents & memories ONLY when explicitly requested (tests / isolated sandboxes)
  if (options.seed === true) {
    if (rag.listDocuments().length === 0) {
      const seedDocsDir = path.join(rootDir, 'data', 'seed-docs');
      if (fs.existsSync(seedDocsDir)) {
        await rag.ingestDirectory(seedDocsDir);
      }
    }
    await memory.seedDefaultMemories();
  }

  await mcp.connectAll();

  return {
    rootDir,
    dataDir,
    workspaceDir,
    db,
    embeddings,
    vectorStore,
    rag,
    memory,
    policy,
    mcp,
    toolNamer,
    skills,
    skillNamer,
    customTools,
    artifacts,
    ledger,
    planner,
    proceedings,
    subagents,
    runtime,
    evalRunner,
    getProviderConfig,
    updateProviderConfig,
    getNetworkProxyStatus: () => getEffectiveNetworkProxyStatus(getProviderConfig()),
    close: () => {
      skills.stopWatching();
      mcp.closeAll();
      db.close();
    },
  };
}

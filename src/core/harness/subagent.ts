import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  McpToolSchema,
  ProviderConfig,
  SubagentFileDiff,
  SubagentRunRecord,
} from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { createLlmProvider, type LlmMessage } from '../llm/provider.js';
import { scanUntrustedText } from '../policy/engine.js';
import { buildRuntimeClockBlock } from './clock.js';

const SKIP_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '.shoken',
  '.stratum',
  'dist',
  '.next',
  '.cache',
  '__pycache__',
]);

const MAX_COPY_FILE_BYTES = 2 * 1024 * 1024; // 2 MB per file
const MAX_SNAPSHOT_FILES = 300;
const SETTINGS_KEY = 'subagent_runs_v1';

const SANDBOX_TOOLS: McpToolSchema[] = [
  {
    name: 'fs_list',
    qualifiedName: 'sandbox__fs_list',
    serverId: 'sandbox',
    serverName: 'Isolated Sub-Agent Sandbox',
    description: 'List files inside the isolated sandbox workspace copy.',
    riskTier: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        subdir: { type: 'string', description: 'Optional relative subdirectory path' },
      },
    },
  },
  {
    name: 'fs_read',
    qualifiedName: 'sandbox__fs_read',
    serverId: 'sandbox',
    serverName: 'Isolated Sub-Agent Sandbox',
    description: 'Read a UTF-8 text file inside the isolated sandbox workspace.',
    riskTier: 'read',
    inputSchema: {
      type: 'object',
      required: ['filepath'],
      properties: {
        filepath: { type: 'string', description: 'Relative path inside sandbox workspace' },
      },
    },
  },
  {
    name: 'fs_write',
    qualifiedName: 'sandbox__fs_write',
    serverId: 'sandbox',
    serverName: 'Isolated Sub-Agent Sandbox',
    description: 'Write or create a file inside the isolated sandbox copy (never mutates main workspace until operator approves).',
    riskTier: 'write',
    inputSchema: {
      type: 'object',
      required: ['filepath', 'content'],
      properties: {
        filepath: { type: 'string', description: 'Relative path inside sandbox workspace' },
        content: { type: 'string', description: 'Full UTF-8 file content to write' },
      },
    },
  },
];

function resolveInside(root: string, rel: string): string | null {
  const normalized = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(root, normalized);
  const relBack = path.relative(root, full);
  if (relBack.startsWith('..') || path.isAbsolute(relBack)) return null;
  return full;
}

function collectFiles(root: string, baseDir = root, out: Map<string, string> = new Map()): Map<string, string> {
  if (!fs.existsSync(baseDir) || out.size >= MAX_SNAPSHOT_FILES) return out;
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  for (const ent of entries) {
    if (out.size >= MAX_SNAPSHOT_FILES) break;
    if (SKIP_DIR_NAMES.has(ent.name)) continue;
    const full = path.join(baseDir, ent.name);
    if (ent.isDirectory()) {
      collectFiles(root, full, out);
    } else if (ent.isFile()) {
      try {
        const stat = fs.statSync(full);
        if (stat.size <= MAX_COPY_FILE_BYTES) {
          const rel = path.relative(root, full).replace(/\\/g, '/');
          out.set(rel, full);
        }
      } catch {
        // ignore unreadable
      }
    }
  }
  return out;
}

function computeSimpleUnifiedDiff(
  relPath: string,
  oldText: string,
  newText: string
): { additions: number; deletions: number; unifiedDiff: string } {
  const oldLines = oldText === '' ? [] : oldText.replace(/\r\n?/g, '\n').split('\n');
  const newLines = newText === '' ? [] : newText.replace(/\r\n?/g, '\n').split('\n');

  // Lightweight LCS-free prefix/suffix + line set diff for clean readable previews
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const removed = oldLines.slice(prefix, oldLines.length - suffix);
  const added = newLines.slice(prefix, newLines.length - suffix);

  const ctxBefore = oldLines.slice(Math.max(0, prefix - 2), prefix);
  const ctxAfter = oldLines.slice(oldLines.length - suffix, Math.min(oldLines.length, oldLines.length - suffix + 2));

  const header = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
  ];
  const body = [
    ...ctxBefore.map((l) => ` ${l}`),
    ...removed.slice(0, 60).map((l) => `-${l}`),
    ...(removed.length > 60 ? [`-... (${removed.length - 60} more lines removed)`] : []),
    ...added.slice(0, 60).map((l) => `+${l}`),
    ...(added.length > 60 ? [`+... (${added.length - 60} more lines added)`] : []),
    ...ctxAfter.map((l) => ` ${l}`),
  ];

  return {
    additions: added.length,
    deletions: removed.length,
    unifiedDiff: [...header, ...body].join('\n'),
  };
}

/**
 * Cross-Session Isolated Sub-Agent Workspace Manager:
 * Spawns scoped worker runs in a filesystem-isolated copy of `workspaceDir`,
 * computes auditable unified diffs between baseline and sandbox, and lets operators
 * explicitly Apply or Discard staged changes before touching the main workspace.
 */
export class SubagentWorkspaceManager {
  private readonly sandboxesRoot: string;

  constructor(
    private readonly db: ShokenDatabase,
    private readonly workspaceDir: string,
    dataDir: string,
    private readonly getProviderConfig: () => ProviderConfig
  ) {
    this.sandboxesRoot = path.join(dataDir, 'sandboxes');
  }

  private loadAll(): SubagentRunRecord[] {
    const raw = this.db.getSetting<SubagentRunRecord[]>(SETTINGS_KEY) ?? [];
    return Array.isArray(raw) ? raw : [];
  }

  private saveAll(records: SubagentRunRecord[]): void {
    this.db.setSetting(SETTINGS_KEY, records.slice(0, 50));
  }

  private upsert(rec: SubagentRunRecord): void {
    const all = this.loadAll();
    const idx = all.findIndex((r) => r.id === rec.id);
    if (idx >= 0) all[idx] = rec;
    else all.unshift(rec);
    this.saveAll(all);
  }

  listRuns(parentSessionId?: string): SubagentRunRecord[] {
    const all = this.loadAll();
    return parentSessionId ? all.filter((r) => r.parentSessionId === parentSessionId) : all;
  }

  getRun(id: string): SubagentRunRecord | null {
    return this.loadAll().find((r) => r.id === id) ?? null;
  }

  private copyWorkspaceToSandbox(sandboxWs: string): Map<string, string> {
    fs.mkdirSync(sandboxWs, { recursive: true });
    const baseline = new Map<string, string>();
    const files = collectFiles(this.workspaceDir);
    for (const [rel, srcFull] of files) {
      const dstFull = path.join(sandboxWs, rel);
      fs.mkdirSync(path.dirname(dstFull), { recursive: true });
      fs.copyFileSync(srcFull, dstFull);
      try {
        baseline.set(rel, fs.readFileSync(srcFull, 'utf8'));
      } catch {
        baseline.set(rel, '');
      }
    }
    return baseline;
  }

  private computeSandboxDiffs(baseline: Map<string, string>, sandboxWs: string): SubagentFileDiff[] {
    const afterFiles = collectFiles(sandboxWs);
    const diffs: SubagentFileDiff[] = [];

    for (const [rel, full] of afterFiles) {
      let newContent = '';
      try {
        newContent = fs.readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      const oldContent = baseline.get(rel);
      if (oldContent === undefined) {
        const d = computeSimpleUnifiedDiff(rel, '', newContent);
        diffs.push({ path: rel, status: 'added', ...d });
      } else if (oldContent !== newContent) {
        const d = computeSimpleUnifiedDiff(rel, oldContent, newContent);
        diffs.push({ path: rel, status: 'modified', ...d });
      }
    }

    for (const [rel, oldContent] of baseline) {
      if (!afterFiles.has(rel)) {
        const d = computeSimpleUnifiedDiff(rel, oldContent, '');
        diffs.push({ path: rel, status: 'deleted', ...d });
      }
    }

    return diffs.sort((a, b) => a.path.localeCompare(b.path));
  }

  private executeSandboxTool(sandboxWs: string, toolName: string, args: Record<string, unknown>): string {
    if (toolName === 'sandbox__fs_list') {
      const subdir = typeof args.subdir === 'string' ? args.subdir : '';
      const target = subdir ? resolveInside(sandboxWs, subdir) : sandboxWs;
      if (!target || !fs.existsSync(target)) {
        return JSON.stringify({ error: 'Directory not found inside sandbox' });
      }
      const files = Array.from(collectFiles(sandboxWs, target).keys());
      return JSON.stringify({ files }, null, 2);
    }

    if (toolName === 'sandbox__fs_read') {
      const fp = typeof args.filepath === 'string' ? args.filepath : '';
      const target = resolveInside(sandboxWs, fp);
      if (!target) return 'Path traversal blocked inside sandbox.';
      if (!fs.existsSync(target)) return `File not found in sandbox: ${fp}`;
      return fs.readFileSync(target, 'utf8').slice(0, 24000);
    }

    if (toolName === 'sandbox__fs_write') {
      const fp = typeof args.filepath === 'string' ? args.filepath : '';
      const content = typeof args.content === 'string' ? args.content : '';
      const target = resolveInside(sandboxWs, fp);
      if (!target) return 'Path traversal blocked inside sandbox.';
      const scan = scanUntrustedText(content);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, scan.sanitizedText, 'utf8');
      return `Wrote ${scan.sanitizedText.length} chars to isolated sandbox file: ${fp}`;
    }

    return `Unknown sandbox tool: ${toolName}`;
  }

  async spawnIsolatedWorker(input: {
    parentSessionId: string;
    parentRunId?: string | null;
    title?: string;
    prompt: string;
    maxSteps?: number;
  }): Promise<SubagentRunRecord> {
    const id = `sub_${crypto.randomUUID().slice(0, 8)}`;
    const sandboxDir = path.join(this.sandboxesRoot, id);
    const sandboxWs = path.join(sandboxDir, 'workspace');
    const now = new Date().toISOString();

    const record: SubagentRunRecord = {
      id,
      parentSessionId: input.parentSessionId,
      parentRunId: input.parentRunId ?? null,
      title: (input.title?.trim() || input.prompt.trim().slice(0, 48) || 'Isolated Sub-Agent Task'),
      prompt: input.prompt.trim(),
      status: 'running',
      sandboxDir: sandboxWs,
      summary: null,
      error: null,
      diffs: [],
      appliedFiles: [],
      createdAt: now,
      completedAt: null,
    };
    this.upsert(record);

    try {
      const baseline = this.copyWorkspaceToSandbox(sandboxWs);
      const cfg = this.getProviderConfig();

      if (cfg.provider === 'demo') {
        // Deterministic offline sandbox execution: create a clean proposal note or patch in sandbox
        const notePath = `subagent-proposals/${id}.md`;
        const noteBody = [
          `# Isolated Sub-Agent Proposal (${id})`,
          ``,
          `- **Objective:** ${input.prompt.trim()}`,
          `- **Parent Session:** ${input.parentSessionId}`,
          `- **Baseline Files Scanned:** ${baseline.size}`,
          `- **Generated At:** ${now}`,
          ``,
          `## Proposed Changes`,
          `This change was executed inside an isolated workspace overlay without modifying the main workspace. Review the unified diff and click **Apply** to land it.`,
        ].join('\n');
        this.executeSandboxTool(sandboxWs, 'sandbox__fs_write', {
          filepath: notePath,
          content: noteBody,
        });
        record.summary = `已在隔离工作区完成草稿与改动验证（生成提案文件 ${notePath}），主工作区未受影响，请审阅 Diff 后决定是否采纳。`;
      } else {
        const llm = createLlmProvider(cfg);
        const maxSteps = Math.max(2, Math.min(10, input.maxSteps ?? 6));
        const messages: LlmMessage[] = [
          {
            role: 'system',
            content: [
              'You are an isolated Sub-Agent worker operating inside a temporary workspace copy.',
              'Use sandbox__fs_list, sandbox__fs_read, and sandbox__fs_write to inspect files and implement the requested changes cleanly.',
              'Your changes will be presented as a unified diff for operator approval before landing into the main workspace.',
              'Be concise, surgical, and summarize every file you changed at the end.',
            ].join('\n'),
          },
          {
            role: 'user',
            content: `${buildRuntimeClockBlock()}\n\nTask:\n${input.prompt.trim()}`,
          },
        ];

        let finalSummary = '';
        for (let step = 0; step < maxSteps; step++) {
          const res = await llm.generateTurn({
            prompt: input.prompt,
            messages,
            tools: SANDBOX_TOOLS,
            ragCitations: [],
            quarantinedCount: 0,
            admittedMemories: [],
            rejectedMemories: [],
            stepNumber: step,
          });
          if (res.toolCalls.length === 0) {
            finalSummary = scanUntrustedText(res.content).sanitizedText.trim();
            break;
          }
          messages.push({
            role: 'assistant',
            content: res.content,
            ...(res.thought ? { reasoningContent: res.thought } : {}),
            toolCalls: res.toolCalls,
          });
          for (const tc of res.toolCalls) {
            const out = this.executeSandboxTool(sandboxWs, tc.name, tc.arguments);
            messages.push({ role: 'tool', toolCallId: tc.id, toolName: tc.name, content: out });
          }
        }
        record.summary = finalSummary || '隔离工作区执行完成，请审阅下方文件变更 Diff。';
      }

      record.diffs = this.computeSandboxDiffs(baseline, sandboxWs);
      record.status = 'completed';
      record.completedAt = new Date().toISOString();
      this.upsert(record);
      return record;
    } catch (err) {
      record.status = 'failed';
      record.error = err instanceof Error ? err.message : String(err);
      record.completedAt = new Date().toISOString();
      this.upsert(record);
      return record;
    }
  }

  applySubagentDiff(id: string): { ok: boolean; appliedFiles: string[]; error?: string; record?: SubagentRunRecord } {
    const rec = this.getRun(id);
    if (!rec) return { ok: false, appliedFiles: [], error: 'Sub-agent run not found' };
    if (rec.status !== 'completed') {
      return { ok: false, appliedFiles: [], error: `Cannot apply sub-agent in status "${rec.status}"` };
    }
    if (!fs.existsSync(rec.sandboxDir)) {
      return { ok: false, appliedFiles: [], error: 'Sandbox directory no longer exists' };
    }

    const appliedFiles: string[] = [];
    for (const d of rec.diffs) {
      const dst = resolveInside(this.workspaceDir, d.path);
      const src = resolveInside(rec.sandboxDir, d.path);
      if (!dst || !src) continue;

      if (d.status === 'deleted') {
        if (fs.existsSync(dst)) fs.rmSync(dst, { force: true });
        appliedFiles.push(d.path);
      } else if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        appliedFiles.push(d.path);
      }
    }

    const updated: SubagentRunRecord = {
      ...rec,
      status: 'applied',
      appliedFiles,
    };
    this.upsert(updated);
    return { ok: true, appliedFiles, record: updated };
  }

  discardSubagent(id: string): { ok: boolean; record?: SubagentRunRecord; error?: string } {
    const rec = this.getRun(id);
    if (!rec) return { ok: false, error: 'Sub-agent run not found' };
    const rootDir = path.dirname(rec.sandboxDir);
    if (rootDir.startsWith(this.sandboxesRoot) && fs.existsSync(rootDir)) {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
    const updated: SubagentRunRecord = {
      ...rec,
      status: 'discarded',
    };
    this.upsert(updated);
    return { ok: true, record: updated };
  }
}

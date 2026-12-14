import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShokenDatabase } from '../storage/db.js';
import type { EmbeddingEngine } from '../rag/embeddings.js';
import { computeLocalEmbedding, cosineSimilarity } from '../rag/embeddings.js';
import { estimateTokens } from '../rag/chunker.js';
import { scanUntrustedText } from '../policy/engine.js';
import type {
  SkillActivationRecord,
  SkillDirectoryStatus,
  SkillMatchResult,
  SkillRecord,
  SkillResourceMeta,
  SkillSecurityStatus,
  SkillSource,
} from '../types.js';
import type { SkillAutoNamer } from './skill-namer.js';
import {
  discoverSkillResources,
  normalizeSkillSlug,
  parseSkillMarkdown,
  readSkillResourceSafe,
} from './parser.js';

interface RegisteredRootSpec {
  dir: string;
  source: SkillSource;
  scope: 'builtin' | 'workspace' | 'global';
  originLabel: string;
}

function tokenizeQuery(text: string): string[] {
  const lower = text.toLowerCase();
  const latin = lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [];
  const cjkRuns = lower.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{2,}/g) ?? [];
  const cjkTokens: string[] = [];
  for (const run of cjkRuns) {
    cjkTokens.push(run);
    for (let i = 0; i < run.length - 1 && i < 24; i++) {
      cjkTokens.push(run.slice(i, i + 2));
    }
  }
  return Array.from(new Set([...latin, ...cjkTokens])).filter((t) => t.length >= 2);
}

function lexicalOverlapScore(queryTokens: string[], fieldText: string): { score: number; hits: string[] } {
  if (queryTokens.length === 0 || !fieldText.trim()) return { score: 0, hits: [] };
  const hay = fieldText.toLowerCase();
  const hits: string[] = [];
  for (const tok of queryTokens) {
    if (hay.includes(tok)) hits.push(tok);
  }
  if (hits.length === 0) return { score: 0, hits: [] };
  const ratio = hits.length / Math.min(queryTokens.length, 6);
  return { score: Math.min(1, ratio), hits };
}

export interface SkillSearchOptions {
  topK?: number;
  includeDisabled?: boolean;
  excludeNames?: string[];
  allowQuarantined?: boolean;
  contextHint?: string;
}

export interface PreTurnSkillRouteResult {
  availableCatalogXml: string;
  autoActivatedXml: string;
  activations: SkillActivationRecord[];
  activeSkillNames: string[];
  skillTokens: number;
}

export interface MidReasoningSkillHint {
  skill: SkillRecord;
  score: number;
  matchedSignals: string[];
  hintBlock: string;
  activationRecord: SkillActivationRecord;
}

export interface SkillWatcherStatus {
  watching: boolean;
  watchedDirCount: number;
  lastSyncAt: string | null;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.') ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('fe80:')
  ) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * Resolves a GitHub repo / tree / blob URL or direct HTTPS SKILL.md URL
 * into candidate raw HTTPS URLs while enforcing strict SSRF protections.
 */
export function resolveGitSkillRawUrls(
  rawUrl: string
): { ok: true; candidates: string[] } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, error: 'URL is required' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS URLs are permitted for remote skill import' };
  }
  if (isBlockedPrivateHost(parsed.hostname)) {
    return { ok: false, error: `Blocked private or loopback host: ${parsed.hostname}` };
  }

  const host = parsed.hostname.toLowerCase();
  const cleanPath = parsed.pathname.replace(/\/+$/, '');

  if (host === 'github.com' || host === 'www.github.com') {
    const segs = cleanPath.split('/').filter(Boolean);
    if (segs.length < 2) {
      return { ok: false, error: 'GitHub URL must include owner and repository name' };
    }
    const owner = segs[0]!;
    const repo = segs[1]!.replace(/\.git$/i, '');
    if (segs[2] === 'blob' && segs.length >= 5) {
      const branch = segs[3]!;
      const filePath = segs.slice(4).join('/');
      return {
        ok: true,
        candidates: [`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`],
      };
    }
    if (segs[2] === 'tree' && segs.length >= 4) {
      const branch = segs[3]!;
      const subPath = segs.slice(4).join('/');
      const base = subPath
        ? `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${subPath}`
        : `https://raw.githubusercontent.com/${owner}/${repo}/${branch}`;
      return {
        ok: true,
        candidates: [`${base}/SKILL.md`, `${base}/skill.md`],
      };
    }
    return {
      ok: true,
      candidates: [
        `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
      ],
    };
  }

  if (host === 'gitlab.com' && cleanPath.includes('/-/blob/')) {
    return {
      ok: true,
      candidates: [`https://gitlab.com${cleanPath.replace('/-/blob/', '/-/raw/')}`],
    };
  }

  return { ok: true, candidates: [parsed.toString()] };
}

export class SkillManager {
  private readonly embeddingCache = new Map<string, { hash: string; vector: number[] }>();
  private namer?: SkillAutoNamer;
  private lastDirectoryStatuses: SkillDirectoryStatus[] = [];
  private watchers: fs.FSWatcher[] = [];
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSyncAt: string | null = null;

  constructor(
    private readonly db: ShokenDatabase,
    private readonly embeddings: EmbeddingEngine,
    private readonly rootDir: string,
    private readonly workspaceDir: string,
    private readonly dataDir: string,
    private readonly includeExternalGlobalDirs = true
  ) {}

  attachNamer(namer: SkillAutoNamer): void {
    this.namer = namer;
  }

  /**
   * Builds the ordered list of mainstream Agent Skill storage directories.
   * Priority increases from top to bottom (later roots override earlier ones on slug collision):
   * Built-in < External Global (Windsurf/Cline/Copilot/Gemini/Cursor/Codex/Claude/Agents) < Global Shoken < Workspace (.cline..shoken).
   */
  private getRegisteredRoots(): RegisteredRootSpec[] {
    const roots: RegisteredRootSpec[] = [
      {
        dir: path.join(this.rootDir, 'data', 'skills'),
        source: 'builtin',
        scope: 'builtin',
        originLabel: 'Built-in',
      },
    ];

    if (this.includeExternalGlobalDirs) {
      const home = os.homedir();
      const globalExternal: Array<{ rel: string[]; label: string }> = [
        { rel: ['.windsurf', 'skills'], label: 'Windsurf' },
        { rel: ['.cline', 'skills'], label: 'Cline' },
        { rel: ['.copilot', 'skills'], label: 'Copilot' },
        { rel: ['.gemini', 'skills'], label: 'Gemini' },
        { rel: ['.gemini', 'antigravity', 'skills'], label: 'Antigravity' },
        { rel: ['.cursor', 'skills'], label: 'Cursor' },
        { rel: ['.codex', 'skills'], label: 'Codex' },
        { rel: ['.claude', 'skills'], label: 'Claude' },
        { rel: ['.agents', 'skills'], label: 'Agents' },
        { rel: ['.shoken', 'skills'], label: 'Shoken' },
      ];
      for (const g of globalExternal) {
        roots.push({
          dir: path.join(home, ...g.rel),
          source: 'global',
          scope: 'global',
          originLabel: g.label,
        });
      }
    }

    // Always include Shoken's own private user-skills directory inside dataDir
    roots.push({
      dir: path.join(this.dataDir, 'skills'),
      source: 'global',
      scope: 'global',
      originLabel: 'Shoken',
    });

    const wsBases = [this.workspaceDir];
    const resolvedWs = path.resolve(this.workspaceDir);
    const resolvedCwd = path.resolve(process.cwd());
    if (this.includeExternalGlobalDirs && resolvedCwd !== resolvedWs) {
      wsBases.push(resolvedCwd);
    }

    const wsRelDirs: Array<{ rel: string[]; label: string }> = [
      { rel: ['.cline', 'skills'], label: 'Cline' },
      { rel: ['.windsurf', 'skills'], label: 'Windsurf' },
      { rel: ['.github', 'skills'], label: 'Copilot' },
      { rel: ['.gemini', 'skills'], label: 'Gemini' },
      { rel: ['.cursor', 'skills'], label: 'Cursor' },
      { rel: ['.codex', 'skills'], label: 'Codex' },
      { rel: ['.claude', 'skills'], label: 'Claude' },
      { rel: ['.agents', 'skills'], label: 'Agents' },
      { rel: ['.shoken', 'skills'], label: 'Shoken' },
    ];

    for (const base of wsBases) {
      for (const w of wsRelDirs) {
        roots.push({
          dir: path.join(base, ...w.rel),
          source: 'workspace',
          scope: 'workspace',
          originLabel: w.label,
        });
      }
    }

    // Deduplicate identical resolved paths while keeping the highest-priority entry
    const dedup = new Map<string, RegisteredRootSpec>();
    for (const r of roots) {
      dedup.set(path.resolve(r.dir).toLowerCase(), { ...r, dir: path.resolve(r.dir) });
    }
    return Array.from(dedup.values());
  }

  listRegisteredDirectories(): SkillDirectoryStatus[] {
    return this.lastDirectoryStatuses;
  }

  /**
   * Discovers `SKILL.md` directories across built-in, mainstream global agent folders
   * (~/.shoken, ~/.agents, ~/.claude, ~/.codex, ~/.cursor, ~/.gemini, ~/.copilot, ~/.windsurf, ~/.cline),
   * and workspace folders, skipping unchanged skills via SHA-1 content hashes for instant startup.
   */
  async syncFromDisk(): Promise<SkillRecord[]> {
    const roots = this.getRegisteredRoots();
    const existingByName = new Map(this.db.listSkills().map((s) => [s.name, s]));
    const existingHashes = this.db.getSkillContentHashes();
    const dirStatuses: SkillDirectoryStatus[] = [];

    // Resolve the winning disk spec per skill slug first (higher-priority root wins cleanly)
    const discovered = new Map<
      string,
      {
        spec: RegisteredRootSpec;
        skillDir: string;
        skillMdPath: string;
        raw: string;
        fallbackName: string;
      }
    >();

    for (const spec of roots) {
      const exists = fs.existsSync(spec.dir);
      let countInDir = 0;

      if (exists) {
        let entries: fs.Dirent[] = [];
        try {
          entries = fs.readdirSync(spec.dir, { withFileTypes: true });
        } catch {
          entries = [];
        }

        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const skillDir = path.join(spec.dir, entry.name);
          let isDir = entry.isDirectory();
          if (!isDir && entry.isSymbolicLink()) {
            try {
              isDir = fs.statSync(skillDir).isDirectory();
            } catch {
              isDir = false;
            }
          }
          if (!isDir) continue;
          const skillMdPath = path.join(skillDir, 'SKILL.md');
          if (!fs.existsSync(skillMdPath)) continue;

          try {
            const raw = fs.readFileSync(skillMdPath, 'utf8');
            const parsed = parseSkillMarkdown(raw, entry.name);
            countInDir += 1;
            discovered.set(parsed.name, {
              spec,
              skillDir,
              skillMdPath,
              raw,
              fallbackName: entry.name,
            });
          } catch {
            // Skip unreadable skill folder
          }
        }
      }

      dirStatuses.push({
        path: spec.dir,
        scope: spec.scope,
        originLabel: spec.originLabel,
        exists,
        skillCount: countInDir,
      });
    }

    this.lastDirectoryStatuses = dirStatuses;

    for (const [slug, item] of discovered.entries()) {
      const prev = existingByName.get(slug);
      // Never overwrite a user-customized DB skill with a lower-priority built-in copy
      if (prev && prev.source === 'user' && item.spec.source === 'builtin') continue;

      const resources = discoverSkillResources(item.skillDir);
      const hashInput = `${item.raw}\n${item.spec.source}\n${item.spec.originLabel}\n${resources
        .map((r) => `${r.relativePath}:${r.sizeBytes}`)
        .join('|')}`;
      const contentHash = crypto.createHash('sha1').update(hashInput).digest('hex');

      const cachedMeta = existingHashes.get(slug);
      if (
        prev &&
        cachedMeta &&
        cachedMeta.contentHash === contentHash &&
        cachedMeta.originLabel === item.spec.originLabel
      ) {
        continue;
      }

      const parsed = parseSkillMarkdown(item.raw, item.fallbackName);
      const security = this.scanSkillSecurity(parsed.description, parsed.body, item.spec.source);
      const now = new Date().toISOString();

      const record: SkillRecord = {
        id: prev?.id ?? `skl_${crypto.createHash('sha1').update(parsed.name).digest('hex').slice(0, 10)}`,
        name: parsed.name,
        description: parsed.description,
        body: parsed.body,
        triggers: parsed.triggers,
        tags: parsed.tags,
        allowedTools: parsed.allowedTools,
        resources,
        source: prev?.source === 'user' && item.spec.originLabel === 'Shoken' ? 'user' : item.spec.source,
        originLabel: prev?.source === 'user' && item.spec.originLabel === 'Shoken' ? prev.originLabel : item.spec.originLabel,
        sourcePath: item.skillDir,
        version: parsed.version,
        author: parsed.author,
        enabled: prev ? prev.enabled : security.status !== 'quarantined',
        pinned: prev ? prev.pinned : false,
        securityStatus: security.status,
        injectionSignals: security.signals,
        tokenCount: estimateTokens(`${parsed.description}\n${parsed.body}`),
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };

      const vec = this.computeSkillVector(record);
      this.db.saveSkill(record, vec, contentHash);
      existingByName.set(record.name, record);
    }

    return this.listSkills();
  }

  private scanSkillSecurity(
    description: string,
    body: string,
    source: SkillSource
  ): { status: SkillSecurityStatus; signals: string[] } {
    if (source === 'builtin') {
      return { status: 'clean', signals: [] };
    }
    const scan = scanUntrustedText(`${description}\n${body}`);
    if (scan.injectionDetected) {
      return { status: 'quarantined', signals: scan.injectionSignals };
    }
    if (scan.secretsRedacted > 0) {
      return { status: 'warning', signals: [`secrets_redacted:${scan.secretsRedacted}`] };
    }
    return { status: 'clean', signals: [] };
  }

  private buildEmbeddingText(skill: Pick<SkillRecord, 'name' | 'description' | 'triggers' | 'tags' | 'body'>): string {
    return [
      skill.name,
      skill.description,
      skill.triggers.join(' '),
      skill.tags.join(' '),
      skill.body.slice(0, 600),
    ]
      .filter(Boolean)
      .join('\n');
  }

  private computeSkillVector(
    skill: Pick<SkillRecord, 'name' | 'description' | 'triggers' | 'tags' | 'body'>
  ): number[] {
    const text = this.buildEmbeddingText(skill);
    const hash = crypto.createHash('sha1').update(text).digest('hex');
    const cached = this.embeddingCache.get(skill.name);
    if (cached && cached.hash === hash) return cached.vector;
    const vector = computeLocalEmbedding(text);
    this.embeddingCache.set(skill.name, { hash, vector });
    return vector;
  }

  listSkills(): SkillRecord[] {
    return this.db.listSkills();
  }

  getSkill(name: string): SkillRecord | null {
    return this.db.getSkillByName(normalizeSkillSlug(name)) ?? this.db.getSkillByName(name.trim());
  }

  private formatSkillMarkdown(record: {
    name: string;
    description: string;
    body: string;
    triggers: string[];
    tags: string[];
    allowedTools: string[];
    version: string;
    author: string | null;
  }): string {
    const fm: string[] = [
      '---',
      `name: ${record.name}`,
      `description: ${JSON.stringify(record.description)}`,
      `version: ${record.version || '1.0.0'}`,
    ];
    if (record.author) fm.push(`author: ${JSON.stringify(record.author)}`);
    if (record.triggers.length > 0) fm.push(`triggers: ${JSON.stringify(record.triggers)}`);
    if (record.tags.length > 0) fm.push(`tags: ${JSON.stringify(record.tags)}`);
    if (record.allowedTools.length > 0) fm.push(`allowed-tools: ${JSON.stringify(record.allowedTools)}`);
    fm.push('---', '');
    return `${fm.join('\n')}${record.body.trim()}\n`;
  }

  private persistManagedSkillToDisk(
    name: string,
    markdown: string,
    resources: SkillResourceMeta[]
  ): { skillDir: string; syncedResources: SkillResourceMeta[] } {
    const managedRoot = path.resolve(this.dataDir, 'skills');
    const skillDir = path.resolve(managedRoot, name);
    if (!skillDir.startsWith(managedRoot + path.sep)) {
      throw new Error(`Invalid skill directory slug: ${name}`);
    }
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), markdown, 'utf8');

    for (const r of resources) {
      if (typeof r.inlineContent !== 'string') continue;
      const cleanRel = r.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!cleanRel || cleanRel.includes('..')) continue;
      const absTarget = path.resolve(skillDir, cleanRel);
      if (!absTarget.startsWith(skillDir + path.sep)) continue;
      fs.mkdirSync(path.dirname(absTarget), { recursive: true });
      fs.writeFileSync(absTarget, r.inlineContent, 'utf8');
    }

    const diskResources = discoverSkillResources(skillDir);
    const byPath = new Map<string, SkillResourceMeta>();
    for (const dr of diskResources) byPath.set(dr.relativePath, dr);
    for (const r of resources) {
      const existingDisk = byPath.get(r.relativePath);
      if (existingDisk) {
        byPath.set(r.relativePath, { ...existingDisk, ...(r.inlineContent !== undefined ? { inlineContent: r.inlineContent } : {}) });
      } else {
        byPath.set(r.relativePath, r);
      }
    }
    return { skillDir, syncedResources: Array.from(byPath.values()) };
  }

  async upsertUserSkill(input: {
    rawMarkdown?: string;
    name?: string;
    description?: string;
    body?: string;
    triggers?: string[];
    tags?: string[];
    allowedTools?: string[];
    resources?: SkillResourceMeta[];
    enabled?: boolean;
    pinned?: boolean;
    version?: string;
    author?: string | null;
  }): Promise<SkillRecord> {
    const parsed = input.rawMarkdown
      ? parseSkillMarkdown(input.rawMarkdown, input.name || '')
      : {
          name: normalizeSkillSlug(input.name || 'custom-skill') || 'custom-skill',
          description: (input.description || '').trim(),
          body: (input.body || '').trim(),
          triggers: input.triggers ?? [],
          tags: input.tags ?? [],
          allowedTools: input.allowedTools ?? [],
          version: input.version || '1.0.0',
          author: input.author ?? null,
        };

    const name = normalizeSkillSlug(input.name || parsed.name) || 'custom-skill';
    const existing = this.db.getSkillByName(name);
    const description = (input.description ?? parsed.description).trim() || `Skill workflow for ${name}`;
    const body = (input.body ?? parsed.body).trim() || `# ${name}\n\n${description}`;
    const triggers = input.triggers ?? parsed.triggers;
    const tags = input.tags ?? parsed.tags;
    const allowedTools = input.allowedTools ?? parsed.allowedTools;
    const source: SkillSource = existing?.source === 'builtin' ? 'builtin' : existing?.source ?? 'user';
    const security = this.scanSkillSecurity(description, body, source);
    const now = new Date().toISOString();
    const version = input.version ?? parsed.version ?? existing?.version ?? '1.0.0';
    const author = input.author !== undefined ? input.author : parsed.author ?? existing?.author ?? null;

    let sourcePath = existing?.sourcePath ?? null;
    let finalResources = input.resources ?? existing?.resources ?? [];
    if (source !== 'builtin') {
      const markdown = this.formatSkillMarkdown({
        name,
        description,
        body,
        triggers,
        tags,
        allowedTools,
        version,
        author,
      });
      const persisted = this.persistManagedSkillToDisk(name, markdown, finalResources);
      sourcePath = persisted.skillDir;
      finalResources = persisted.syncedResources;
    }

    const record: SkillRecord = {
      id: existing?.id ?? `skl_${crypto.randomUUID().slice(0, 10)}`,
      name,
      description,
      body,
      triggers,
      tags,
      allowedTools,
      resources: finalResources,
      source,
      originLabel: existing?.originLabel ?? (source === 'builtin' ? 'Built-in' : 'Custom'),
      sourcePath,
      version,
      author,
      enabled:
        input.enabled !== undefined
          ? input.enabled
          : existing
            ? existing.enabled
            : security.status !== 'quarantined',
      pinned: input.pinned !== undefined ? input.pinned : existing?.pinned ?? false,
      securityStatus: security.status,
      injectionSignals: security.signals,
      tokenCount: estimateTokens(`${description}\n${body}`),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const vec = await this.computeSkillVector(record);
    const contentHash = crypto.createHash('sha1').update(`${description}\n${body}`).digest('hex');
    this.db.saveSkill(record, vec, contentHash);
    return record;
  }

  async updateSkillMeta(
    name: string,
    patch: Partial<{
      description: string;
      body: string;
      triggers: string[];
      tags: string[];
      allowedTools: string[];
      enabled: boolean;
      pinned: boolean;
    }>
  ): Promise<SkillRecord | null> {
    const existing = this.getSkill(name);
    if (!existing) return null;

    const description = patch.description !== undefined ? patch.description.trim() : existing.description;
    const body = patch.body !== undefined ? patch.body.trim() : existing.body;
    const security = this.scanSkillSecurity(description, body, existing.source);
    const triggers = patch.triggers ?? existing.triggers;
    const tags = patch.tags ?? existing.tags;
    const allowedTools = patch.allowedTools ?? existing.allowedTools;

    let sourcePath = existing.sourcePath;
    if (
      existing.source !== 'builtin' &&
      sourcePath &&
      path.resolve(sourcePath).startsWith(path.resolve(this.dataDir, 'skills') + path.sep)
    ) {
      const markdown = this.formatSkillMarkdown({
        name: existing.name,
        description,
        body,
        triggers,
        tags,
        allowedTools,
        version: existing.version,
        author: existing.author,
      });
      this.persistManagedSkillToDisk(existing.name, markdown, existing.resources);
    }

    const next: SkillRecord = {
      ...existing,
      description,
      body,
      triggers,
      tags,
      allowedTools,
      sourcePath,
      enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      securityStatus: security.status,
      injectionSignals: security.signals,
      tokenCount: estimateTokens(`${description}\n${body}`),
      updatedAt: new Date().toISOString(),
    };
    const vec = await this.computeSkillVector(next);
    const contentHash = crypto.createHash('sha1').update(`${description}\n${body}`).digest('hex');
    this.db.saveSkill(next, vec, contentHash);
    return next;
  }

  deleteSkill(name: string): { deleted: boolean; reason?: string } {
    const existing = this.getSkill(name);
    if (!existing) return { deleted: false, reason: 'Skill not found' };
    if (existing.source === 'builtin') {
      return { deleted: false, reason: 'Built-in skills cannot be deleted; toggle disabled instead.' };
    }
    this.embeddingCache.delete(existing.name);
    const managedRoot = path.resolve(this.dataDir, 'skills');
    const managedDir = path.resolve(managedRoot, existing.name);
    if (managedDir.startsWith(managedRoot + path.sep) && fs.existsSync(managedDir)) {
      try {
        fs.rmSync(managedDir, { recursive: true, force: true });
      } catch {
        // ignore fs cleanup error
      }
    }
    return { deleted: this.db.deleteSkill(existing.name) };
  }

  /**
   * Detects explicit `/skill-name`, `@skill-name`, or `$skill-name` directives in user prompts.
   */
  extractExplicitMentions(text: string): string[] {
    const allNames = new Set(this.listSkills().map((s) => s.name));
    const found: string[] = [];
    const re = /(?:^|[\s(（【\[])[/@\$]([a-z0-9][a-z0-9_-]{1,63})\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const slug = normalizeSkillSlug(m[1]!);
      if (allNames.has(slug) && !found.includes(slug)) {
        found.push(slug);
      }
    }
    return found;
  }

  /**
   * 3-Signal Hybrid Skill Retrieval:
   *  1) Field-weighted Lexical Match across original slug (`name`), AI-translated `displayName`/`friendlySummary`, `triggers`, `tags`, `description`, and `body`
   *  2) Semantic Embedding Cosine Similarity
   *  3) Explicit Slash/Trigger Phrase & Direct Original-Name Match Boost
   */
  async searchSkills(query: string, options: SkillSearchOptions = {}): Promise<SkillMatchResult[]> {
    const topK = options.topK ?? 6;
    const excludeSet = new Set((options.excludeNames ?? []).map((n) => normalizeSkillSlug(n)));
    const combinedQuery = options.contextHint ? `${query}\n${options.contextHint}` : query;
    const lowerQuery = combinedQuery.toLowerCase().trim();
    const queryTokens = tokenizeQuery(combinedQuery);
    const explicitMentions = new Set(this.extractExplicitMentions(combinedQuery));

    const stored = this.db.listSkillsWithEmbeddings();
    const candidates = stored.filter(({ skill }) => {
      if (!options.includeDisabled && !skill.enabled) return false;
      if (!options.allowQuarantined && skill.securityStatus === 'quarantined') return false;
      if (excludeSet.has(skill.name)) return false;
      return true;
    });

    if (candidates.length === 0) return [];

    const queryVec = computeLocalEmbedding(combinedQuery);
    const scored: SkillMatchResult[] = [];

    for (const { skill, embedding } of candidates) {
      const cachedMeta = this.namer?.lookupCached(skill.name);
      const displayName = cachedMeta?.displayName || skill.displayName || '';
      const friendlySummary = cachedMeta?.friendlySummary || skill.friendlySummary || '';

      const explicit = explicitMentions.has(skill.name);
      const lowerName = skill.name.toLowerCase();
      const directSlugMatch =
        lowerQuery.length >= 2 &&
        (lowerName === lowerQuery ||
          lowerName.includes(lowerQuery) ||
          lowerQuery.includes(lowerName) ||
          (displayName && displayName.toLowerCase().includes(lowerQuery)));

      const matchedSignals: string[] = [];

      // 1. Field-weighted lexical score (supports both original name & translated title)
      const nameHit = lexicalOverlapScore(queryTokens, `${skill.name} ${skill.name.replace(/[-_]/g, ' ')}`);
      const translatedHit = lexicalOverlapScore(queryTokens, `${displayName} ${friendlySummary}`);
      const descHit = lexicalOverlapScore(queryTokens, skill.description);
      const tagHit = lexicalOverlapScore(queryTokens, skill.tags.join(' '));
      const bodyHit = lexicalOverlapScore(queryTokens, skill.body.slice(0, 1200));

      const triggerHits: string[] = [];
      for (const tr of skill.triggers) {
        const clean = tr.trim().toLowerCase();
        if (clean.length >= 2 && lowerQuery.includes(clean)) {
          triggerHits.push(tr.trim());
        }
      }

      if (explicit) matchedSignals.push(`/${skill.name}`);
      else if (directSlugMatch) matchedSignals.push(skill.name);
      for (const th of triggerHits.slice(0, 4)) {
        if (!matchedSignals.includes(th)) matchedSignals.push(th);
      }
      for (const h of [...nameHit.hits, ...translatedHit.hits, ...tagHit.hits, ...descHit.hits]) {
        if (!matchedSignals.includes(h) && matchedSignals.length < 6) matchedSignals.push(h);
      }

      const lexicalWeighted = Math.min(
        1,
        Math.max(nameHit.score, translatedHit.score * 0.92) * 0.44 +
          descHit.score * 0.32 +
          tagHit.score * 0.14 +
          bodyHit.score * 0.1
      );
      const triggerBoost = explicit
        ? 1.0
        : directSlugMatch
          ? 0.9
          : triggerHits.length > 0
            ? Math.min(0.92, 0.42 + triggerHits.length * 0.22)
            : 0;

      // 2. Semantic embedding cosine similarity
      const rawCosine = embedding.length > 0 ? cosineSimilarity(queryVec, embedding) : 0;
      const vectorScore = Math.max(0, Math.min(1, rawCosine));

      // 3. Composite hybrid score
      let composite =
        lexicalWeighted * 0.44 +
        vectorScore * 0.28 +
        triggerBoost * 0.46;

      if (explicit) {
        composite = 1.0;
      } else if (directSlugMatch) {
        composite = Math.max(composite, 0.88);
      } else if (triggerHits.length >= 2) {
        composite = Math.max(composite, 0.78);
      } else if (triggerHits.length === 1 && (lexicalWeighted >= 0.15 || vectorScore >= 0.2)) {
        composite = Math.max(composite, 0.62);
      }

      composite = Number(Math.min(1, Math.max(0, composite)).toFixed(3));

      scored.push({
        skill: {
          ...skill,
          ...(displayName ? { displayName } : {}),
          ...(friendlySummary ? { friendlySummary } : {}),
        },
        lexicalScore: Number(lexicalWeighted.toFixed(3)),
        vectorScore: Number(vectorScore.toFixed(3)),
        triggerBoost: Number(triggerBoost.toFixed(3)),
        compositeScore: composite,
        matchedSignals,
        explicit,
      });
    }

    return scored
      .sort((a, b) => b.compositeScore - a.compositeScore)
      .slice(0, topK);
  }

  /**
   * Stage 1 (Pre-Turn Routing) with 3-Level Progressive Disclosure.
   * Supports explicit user-selected `forcedSkills[]` (from UI chips or `@skill`/`/skill` mentions),
   * unconditionally loading Level-2 instructions for all mandated skills and wrapping them with
   * a mandatory compliance directive.
   */
  async routePreTurn(
    prompt: string,
    options: { forcedSkills?: string[] } = {}
  ): Promise<PreTurnSkillRouteResult> {
    const enabledClean = this.listSkills().filter(
      (s) => s.enabled && s.securityStatus !== 'quarantined'
    );
    if (enabledClean.length === 0) {
      return {
        availableCatalogXml: '',
        autoActivatedXml: '',
        activations: [],
        activeSkillNames: [],
        skillTokens: 0,
      };
    }

    const byName = new Map(enabledClean.map((s) => [s.name, s]));
    const matches = await this.searchSkills(prompt, { topK: Math.min(enabledClean.length, 16) });
    const now = new Date().toISOString();
    const activations: SkillActivationRecord[] = [];
    const activeSkills: SkillRecord[] = [];
    const activeNameSet = new Set<string>();
    const mandatoryNameSet = new Set<string>();

    // 1. User-forced skills (UI pinned chips + explicit /slug or @slug mentions)
    const explicitSlugs = Array.from(
      new Set([
        ...(options.forcedSkills ?? []).map((n) => normalizeSkillSlug(n)),
        ...this.extractExplicitMentions(prompt),
      ])
    ).slice(0, 6);

    for (const slug of explicitSlugs) {
      const skill = byName.get(slug);
      if (!skill || activeNameSet.has(skill.name)) continue;
      activeNameSet.add(skill.name);
      mandatoryNameSet.add(skill.name);
      activeSkills.push(skill);
      const fromChip = (options.forcedSkills ?? []).some((n) => normalizeSkillSlug(n) === slug);
      activations.push({
        skillName: skill.name,
        stage: 'explicit',
        loadedLevel: 2,
        score: 1.0,
        matchedSignals: [fromChip ? `@${skill.name}` : `/${skill.name}`],
        reason: fromChip
          ? `User explicitly selected & mandated skill "${skill.name}" in composer`
          : `Explicitly invoked via /${skill.name} or @${skill.name}`,
        activatedAt: now,
      });
    }

    for (const s of enabledClean) {
      if (s.pinned && !activeNameSet.has(s.name) && activeSkills.length < 3) {
        activeNameSet.add(s.name);
        activeSkills.push(s);
        activations.push({
          skillName: s.name,
          stage: 'pinned',
          loadedLevel: 2,
          score: 1.0,
          matchedSignals: ['pinned'],
          reason: 'Pinned by operator for active workspace sessions',
          activatedAt: now,
        });
      }
    }

    const topAuto = matches.find(
      (m) => !activeNameSet.has(m.skill.name) && m.compositeScore >= 0.74 && m.matchedSignals.length > 0
    );
    if (topAuto && activeSkills.length < 2) {
      activeNameSet.add(topAuto.skill.name);
      activeSkills.push(topAuto.skill);
      activations.push({
        skillName: topAuto.skill.name,
        stage: 'pre_turn',
        loadedLevel: 2,
        score: topAuto.compositeScore,
        matchedSignals: topAuto.matchedSignals,
        reason: `High-confidence pre-turn match (${Math.round(topAuto.compositeScore * 100)}%, signals: ${topAuto.matchedSignals.join(', ')})`,
        activatedAt: now,
      });
    }

    const catalogSkills = [
      ...matches.map((m) => m.skill),
      ...enabledClean.filter((s) => !matches.some((m) => m.skill.name === s.name)),
    ]
      .filter((s) => !activeNameSet.has(s.name))
      .slice(0, 12);

    const availableCatalogXml =
      catalogSkills.length > 0
        ? [
            `<available_skills count="${catalogSkills.length}" total_installed="${enabledClean.length}" protocol="progressive-disclosure">`,
            ...catalogSkills.map((s) => {
              const resTag = s.resources.length > 0 ? ` resources=${s.resources.length}` : '';
              return `- ${s.name}${resTag}: ${s.description}`;
            }),
            `Use shoken__skill_search or shoken__load_skill whenever your reasoning or a tool observation uncovers a matching workflow.`,
            `</available_skills>`,
          ].join('\n')
        : '';

    const mandatoryDirective =
      mandatoryNameSet.size > 0
        ? `<mandatory_skills_directive>\nThe user explicitly selected and mandated these skill(s): ${Array.from(mandatoryNameSet).join(', ')}.\nYou MUST apply their workflows, checklists, and output conventions strictly in your reasoning and final answer.\n</mandatory_skills_directive>`
        : '';

    const autoActivatedXml = [
      mandatoryDirective,
      ...activeSkills.map((s) => this.formatLoadedSkillBlock(s, mandatoryNameSet.has(s.name))),
    ]
      .filter(Boolean)
      .join('\n\n');

    const skillTokens = estimateTokens(`${availableCatalogXml}\n${autoActivatedXml}`);
    return {
      availableCatalogXml,
      autoActivatedXml,
      activations,
      activeSkillNames: Array.from(activeNameSet),
      skillTokens,
    };
  }

  /**
   * Stage 2 (Mid-Reasoning Observation-Driven Detection).
   */
  async detectMidReasoningHints(input: {
    observationText: string;
    thoughtText?: string;
    activeSkillNames: string[];
    alreadySuggested: string[];
  }): Promise<MidReasoningSkillHint[]> {
    const combined = [input.observationText.slice(0, 3200), (input.thoughtText ?? '').slice(0, 800)]
      .filter(Boolean)
      .join('\n');
    if (combined.trim().length < 24) return [];

    const excludeNames = [...input.activeSkillNames, ...input.alreadySuggested];
    const matches = await this.searchSkills(combined, {
      topK: 2,
      excludeNames,
    });

    const strong = matches.filter(
      (m) => m.compositeScore >= 0.56 && m.matchedSignals.length >= 1
    );
    if (strong.length === 0) return [];

    const top = strong[0]!;
    const pct = Math.round(top.compositeScore * 100);
    const now = new Date().toISOString();
    const hintBlock = [
      `<skill_hint skill="${top.skill.name}" match="${pct}%" signals="${top.matchedSignals.join(', ')}">`,
      `Mid-reasoning observation matched unloaded skill "${top.skill.name}" (${pct}%): ${top.skill.description}`,
      `Call shoken__load_skill({ name: "${top.skill.name}" }) to load its full checklist before acting.`,
      `</skill_hint>`,
    ].join('\n');

    return [
      {
        skill: top.skill,
        score: top.compositeScore,
        matchedSignals: top.matchedSignals,
        hintBlock,
        activationRecord: {
          skillName: top.skill.name,
          stage: 'mid_reasoning_hint',
          loadedLevel: 1,
          score: top.compositeScore,
          matchedSignals: top.matchedSignals,
          reason: `Mid-reasoning match (${pct}%, signals: ${top.matchedSignals.join(', ')})`,
          activatedAt: now,
        },
      },
    ];
  }

  formatLoadedSkillBlock(skill: SkillRecord, mandatory = false): string {
    const resourceLines =
      skill.resources.length > 0
        ? [
            ``,
            `### Bundled Level-3 Resources (load on demand via \`shoken__read_skill_resource\`)`,
            ...skill.resources.map(
              (r) => `- \`${r.relativePath}\` (${r.kind}, ${r.sizeBytes} bytes)`
            ),
          ].join('\n')
        : '';

    return [
      `<active_skill name="${skill.name}" level="2" source="${skill.source}"${mandatory ? ' mandatory="true"' : ''} tokens="${skill.tokenCount}">`,
      skill.body,
      resourceLines,
      `</active_skill>`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  /**
   * Starts debounced file-system watchers on existing registered skill directories
   * so newly created or edited SKILL.md files hot-reload automatically without restarts.
   */
  startWatching(): SkillWatcherStatus {
    this.stopWatching();
    const existingDirs = Array.from(
      new Set(this.getRegisteredRoots().map((r) => r.dir).filter((d) => fs.existsSync(d)))
    );

    const scheduleSync = () => {
      if (this.watchDebounceTimer) clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = setTimeout(() => {
        this.watchDebounceTimer = null;
        void this.syncFromDisk()
          .then(() => {
            this.lastSyncAt = new Date().toISOString();
          })
          .catch(() => null);
      }, 800);
    };

    for (const dir of existingDirs) {
      try {
        const watcher = fs.watch(dir, { recursive: process.platform === 'win32' || process.platform === 'darwin' }, (_ev, filename) => {
          const name = typeof filename === 'string' ? filename.toLowerCase() : '';
          if (!name || name.endsWith('.md') || name.includes('skill')) {
            scheduleSync();
          }
        });
        watcher.on('error', () => {
          // Ignore transient OS watch errors
        });
        this.watchers.push(watcher);
      } catch {
        try {
          const watcher = fs.watch(dir, () => scheduleSync());
          watcher.on('error', () => {});
          this.watchers.push(watcher);
        } catch {
          // Directory not watchable in this environment
        }
      }
    }
    this.lastSyncAt = this.lastSyncAt ?? new Date().toISOString();
    return this.getWatcherStatus();
  }

  stopWatching(): void {
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = null;
    }
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers = [];
  }

  getWatcherStatus(): SkillWatcherStatus {
    return {
      watching: this.watchers.length > 0,
      watchedDirCount: this.watchers.length,
      lastSyncAt: this.lastSyncAt,
    };
  }

  /**
   * Fetches and imports a verified SKILL.md directly from a GitHub repo / tree / blob URL
   * or HTTPS raw SKILL.md endpoint, enforcing strict SSRF protection, 512 KB cap, and OWASP LLM01 scan.
   */
  async importFromGitUrl(rawUrl: string): Promise<{ skill: SkillRecord; resolvedUrl: string }> {
    const resolved = resolveGitSkillRawUrls(rawUrl);
    if (!resolved.ok) {
      throw new Error(resolved.error);
    }

    let lastError = 'Unable to download SKILL.md from remote URL';
    for (const candidate of resolved.candidates) {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 12000);
      try {
        const res = await fetch(candidate, {
          signal: ctrl.signal,
          headers: { Accept: 'text/plain, text/markdown, */*' },
        });
        if (!res.ok) {
          lastError = `HTTP ${res.status} fetching ${candidate}`;
          continue;
        }
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > 512 * 1024) {
          throw new Error('Remote SKILL.md exceeds 512 KB safety limit');
        }
        if (text.trim().length < 20) {
          lastError = `Downloaded content from ${candidate} is too short to be a valid SKILL.md`;
          continue;
        }
        const parsed = parseSkillMarkdown(text);
        const derivedSlug = normalizeSkillSlug(
          parsed.name ||
            candidate
              .split('/')
              .filter(Boolean)
              .slice(-2, -1)[0] ||
            'remote-skill'
        );
        const targetDir = path.join(this.dataDir, 'skills', derivedSlug);
        fs.mkdirSync(targetDir, { recursive: true });
        const targetFile = path.join(targetDir, 'SKILL.md');
        fs.writeFileSync(targetFile, text, 'utf8');

        const skill = await this.upsertUserSkill({
          rawMarkdown: text,
          name: parsed.name || derivedSlug,
        });
        return { skill, resolvedUrl: candidate };
      } catch (err) {
        if (err instanceof Error && err.message.includes('512 KB')) throw err;
        lastError = err instanceof Error ? err.message : String(err);
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(lastError);
  }

  loadSkill(name: string): { ok: boolean; skill?: SkillRecord; content: string } {
    const skill = this.getSkill(name);
    if (!skill) {
      const available = this.listSkills()
        .filter((s) => s.enabled && s.securityStatus !== 'quarantined')
        .slice(0, 12)
        .map((s) => s.name)
        .join(', ');
      return {
        ok: false,
        content: `Skill "${name}" not found. Top available skills: ${available || '(none)'}. Try shoken__skill_search first.`,
      };
    }
    if (!skill.enabled) {
      return { ok: false, content: `Skill "${skill.name}" is currently disabled by operator settings.` };
    }
    if (skill.securityStatus === 'quarantined') {
      return {
        ok: false,
        content: `SKILL BLOCKED (OWASP LLM01 Quarantine): "${skill.name}" triggered injection signals (${skill.injectionSignals.join(', ')}).`,
      };
    }
    return {
      ok: true,
      skill,
      content: this.formatLoadedSkillBlock(skill),
    };
  }

  readResource(name: string, resourcePath: string): { ok: boolean; content: string } {
    const skill = this.getSkill(name);
    if (!skill) {
      return { ok: false, content: `Skill "${name}" not found.` };
    }
    if (skill.securityStatus === 'quarantined') {
      return { ok: false, content: `Skill "${skill.name}" is quarantined and its resources cannot be loaded.` };
    }

    const cleanRel = resourcePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const inlineMatch = skill.resources.find(
      (r) => r.relativePath.replace(/\\/g, '/') === cleanRel && typeof r.inlineContent === 'string'
    );
    if (inlineMatch && inlineMatch.inlineContent !== undefined) {
      const scan = scanUntrustedText(inlineMatch.inlineContent);
      return { ok: true, content: scan.sanitizedText };
    }

    if (!skill.sourcePath) {
      return {
        ok: false,
        content: `Resource "${cleanRel}" not found on skill "${skill.name}". Available: ${skill.resources.map((r) => r.relativePath).join(', ') || '(none)'}`,
      };
    }

    const res = readSkillResourceSafe(skill.sourcePath, cleanRel);
    if (!res.ok) return res;
    const scan = scanUntrustedText(res.content);
    if (scan.injectionDetected) {
      return {
        ok: false,
        content: `RESOURCE QUARANTINED (OWASP LLM01): "${cleanRel}" triggered signals (${scan.injectionSignals.join(', ')}).`,
      };
    }
    return { ok: true, content: scan.sanitizedText };
  }
}

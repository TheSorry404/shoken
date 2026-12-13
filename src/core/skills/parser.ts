import fs from 'node:fs';
import path from 'node:path';
import type { SkillResourceMeta } from '../types.js';

export interface ParsedSkillDocument {
  name: string;
  description: string;
  body: string;
  triggers: string[];
  tags: string[];
  allowedTools: string[];
  version: string;
  author: string | null;
}

export function normalizeSkillSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function parseListField(val: string): string[] {
  const cleaned = val.trim();
  if (!cleaned) return [];
  const inner =
    cleaned.startsWith('[') && cleaned.endsWith(']')
      ? cleaned.slice(1, -1)
      : cleaned;
  return inner
    .split(/[,，\n]/)
    .map((s) => s.trim().replace(/^["'`]|["'`]$/g, ''))
    .filter(Boolean);
}

function unquote(val: string): string {
  const t = val.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

/**
 * Parses an open-standard `SKILL.md` document (YAML frontmatter + Markdown body).
 * Supports single-line values, YAML folded/block strings, inline lists, and bullet lists.
 */
export function parseSkillMarkdown(raw: string, fallbackName = ''): ParsedSkillDocument {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const fmMatch = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);

  const meta: Record<string, string> = {};
  const listMeta: Record<string, string[]> = {};
  let body = normalized;

  if (fmMatch) {
    const fmLines = fmMatch[1]!.split('\n');
    body = (fmMatch[2] ?? '').trim();

    let activeKey: string | null = null;
    for (const line of fmLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const listItem = /^\s*-\s+(.+)$/.exec(line);
      if (listItem && activeKey) {
        if (!listMeta[activeKey]) listMeta[activeKey] = [];
        listMeta[activeKey]!.push(unquote(listItem[1]!));
        continue;
      }

      const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (kv) {
        activeKey = kv[1]!.trim().toLowerCase();
        const value = kv[2]!.trim();
        if (value === '|' || value === '>') {
          meta[activeKey] = '';
        } else {
          meta[activeKey] = unquote(value);
        }
      } else if (activeKey && /^\s+/.test(line)) {
        meta[activeKey] = `${meta[activeKey] ? `${meta[activeKey]} ` : ''}${trimmed}`;
      }
    }
  }

  const headingMatch = /^#\s+(.+)$/m.exec(body);
  const rawName = meta.name || fallbackName || headingMatch?.[1] || 'custom-skill';
  const name = normalizeSkillSlug(rawName) || 'custom-skill';

  let description = (meta.description || '').trim();
  if (!description) {
    const firstPara = body
      .split(/\n{2,}/)
      .map((p) => p.replace(/^#+\s*/gm, '').trim())
      .find((p) => p.length > 0);
    description = (firstPara || `Skill workflow for ${name}`).slice(0, 320);
  }

  const readList = (...keys: string[]): string[] => {
    const out: string[] = [];
    for (const k of keys) {
      if (listMeta[k]?.length) out.push(...listMeta[k]!);
      if (meta[k]) out.push(...parseListField(meta[k]!));
    }
    return Array.from(new Set(out.map((s) => s.trim()).filter(Boolean)));
  };

  return {
    name,
    description: description.slice(0, 1024),
    body: body || `# ${name}\n\n${description}`,
    triggers: readList('triggers', 'trigger', 'keywords'),
    tags: readList('tags', 'tag', 'categories'),
    allowedTools: readList('allowed-tools', 'allowedtools', 'tools'),
    version: meta.version || '1.0.0',
    author: meta.author || null,
  };
}

export function serializeSkillMarkdown(skill: {
  name: string;
  description: string;
  body: string;
  triggers?: string[];
  tags?: string[];
  allowedTools?: string[];
  version?: string;
  author?: string | null;
}): string {
  const lines = ['---', `name: ${normalizeSkillSlug(skill.name)}`, `description: ${skill.description.replace(/\n+/g, ' ').trim()}`];
  if (skill.triggers && skill.triggers.length > 0) {
    lines.push(`triggers: ${skill.triggers.join(', ')}`);
  }
  if (skill.tags && skill.tags.length > 0) {
    lines.push(`tags: ${skill.tags.join(', ')}`);
  }
  if (skill.allowedTools && skill.allowedTools.length > 0) {
    lines.push(`allowed-tools: ${skill.allowedTools.join(', ')}`);
  }
  if (skill.version) lines.push(`version: ${skill.version}`);
  if (skill.author) lines.push(`author: ${skill.author}`);
  lines.push('---', '', skill.body.trim(), '');
  return lines.join('\n');
}

function classifyResourceKind(relPath: string): SkillResourceMeta['kind'] {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  if (norm.startsWith('scripts/')) return 'script';
  if (norm.startsWith('assets/')) return 'asset';
  if (norm.startsWith('references/')) return 'reference';
  return 'doc';
}

/**
 * Discovers Level-3 sibling resources (references/, scripts/, assets/, *.md) inside a skill directory.
 * Keeps depth bounded to 2 levels and skips hidden files / node_modules.
 */
export function discoverSkillResources(skillDir: string): SkillResourceMeta[] {
  if (!fs.existsSync(skillDir)) return [];
  const results: SkillResourceMeta[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 2) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        const rel = path.relative(skillDir, full).replace(/\\/g, '/');
        if (rel.toLowerCase() === 'skill.md') continue;
        try {
          const st = fs.statSync(full);
          if (st.size <= 512 * 1024) {
            results.push({
              relativePath: rel,
              sizeBytes: st.size,
              kind: classifyResourceKind(rel),
            });
          }
        } catch {
          // ignore unreadable resource
        }
      }
    }
  };

  walk(skillDir, 0);
  return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

/**
 * Safely reads a Level-3 resource inside `skillDir` with strict path-traversal containment.
 */
export function readSkillResourceSafe(
  skillDir: string,
  relativePath: string
): { ok: boolean; content: string; resolvedPath?: string } {
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || path.isAbsolute(relativePath)) {
    return { ok: false, content: `Blocked unsafe resource path: "${relativePath}"` };
  }
  const root = path.resolve(skillDir);
  const target = path.resolve(root, cleanRel);
  if (!target.startsWith(root + path.sep) && target !== root) {
    return { ok: false, content: `Path traversal blocked for resource: "${relativePath}"` };
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    return { ok: false, content: `Skill resource not found: "${cleanRel}"` };
  }
  const raw = fs.readFileSync(target, 'utf8');
  const maxChars = 24000;
  const content =
    raw.length > maxChars
      ? `${raw.slice(0, maxChars)}\n\n...[truncated ${raw.length - maxChars} chars]`
      : raw;
  return { ok: true, content, resolvedPath: target };
}

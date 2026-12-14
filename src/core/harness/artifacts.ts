import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ArtifactMeta {
  id: string;
  runId: string;
  toolName: string;
  charCount: number;
  lineCount: number;
  preview: string;
  filePath: string;
  createdAt: string;
}

/**
 * Artifact Offloading Store (solving the "100th Tool Call Problem"):
 * Writes oversized raw MCP tool outputs to disk and hands the LLM a compact
 * handle + preview, allowing on-demand slicing via `shoken__read_artifact`.
 */
export class ArtifactStore {
  private readonly dir: string;
  private readonly index = new Map<string, ArtifactMeta>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'artifacts');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  getRawFilesDir(): string {
    const filesDir = path.join(this.dir, 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    return filesDir;
  }

  offload(input: {
    runId: string;
    toolName: string;
    content: string;
    previewChars?: number;
  }): ArtifactMeta {
    const id = `art_${crypto.randomUUID().slice(0, 10)}`;
    const filePath = path.join(this.dir, `${id}.txt`);
    fs.writeFileSync(filePath, input.content, 'utf8');

    const lines = input.content.split('\n');
    const previewLen = input.previewChars ?? 500;
    const preview =
      input.content.length > previewLen
        ? `${input.content.slice(0, previewLen)}\n... [truncated ${input.content.length - previewLen} chars (${lines.length} lines); use shoken__search_artifact(artifact_id="${id}", query="...") to search or shoken__read_artifact(artifact_id="${id}", offset=0, limit=24000) to read]`
        : input.content;

    const meta: ArtifactMeta = {
      id,
      runId: input.runId,
      toolName: input.toolName,
      charCount: input.content.length,
      lineCount: lines.length,
      preview,
      filePath,
      createdAt: new Date().toISOString(),
    };
    this.index.set(id, meta);
    return meta;
  }

  readSlice(id: string, offset = 0, limit = 8000): { ok: boolean; content: string; totalChars: number } {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
    const filePath = path.join(this.dir, `${safeId}.txt`);
    if (!fs.existsSync(filePath)) {
      return { ok: false, content: `Artifact not found: ${id}`, totalChars: 0 };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const start = Math.max(0, Math.min(offset, raw.length));
    const end = Math.min(raw.length, start + Math.max(200, Math.min(limit, 32000)));
    const slice = raw.slice(start, end);
    const hasMore = end < raw.length;
    return {
      ok: true,
      totalChars: raw.length,
      content: `${slice}${hasMore ? `\n... [showing ${start}-${end} of ${raw.length} chars; pass offset=${end} to continue]` : ''}`,
    };
  }

  search(
    id: string,
    query: string,
    options: { regex?: boolean; contextLines?: number; maxMatches?: number } = {}
  ): { ok: boolean; content: string; matchCount: number } {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
    const filePath = path.join(this.dir, `${safeId}.txt`);
    if (!fs.existsSync(filePath)) {
      return { ok: false, content: `Artifact not found: ${id}`, matchCount: 0 };
    }
    const q = query.trim();
    if (!q) {
      return { ok: false, content: 'Query must not be empty.', matchCount: 0 };
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    const ctxLines = Math.max(0, Math.min(options.contextLines ?? 1, 5));
    const maxMatches = Math.max(1, Math.min(options.maxMatches ?? 40, 120));

    let matcher: (line: string) => boolean;
    if (options.regex) {
      try {
        const re = new RegExp(q, 'i');
        matcher = (line) => re.test(line);
      } catch (err) {
        return { ok: false, content: `Invalid regex "${q}": ${err instanceof Error ? err.message : String(err)}`, matchCount: 0 };
      }
    } else {
      const lower = q.toLowerCase();
      matcher = (line) => line.toLowerCase().includes(lower);
    }

    const matchedIndices: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (matcher(lines[i]!)) {
        matchedIndices.push(i);
      }
    }

    if (matchedIndices.length === 0) {
      return {
        ok: true,
        matchCount: 0,
        content: `No matches for "${q}" in artifact ${id} (${lines.length} lines, ${raw.length} chars).`,
      };
    }

    const blocks: string[] = [];
    const shown = matchedIndices.slice(0, maxMatches);
    for (const idx of shown) {
      const from = Math.max(0, idx - ctxLines);
      const to = Math.min(lines.length - 1, idx + ctxLines);
      const snippet: string[] = [];
      for (let ln = from; ln <= to; ln++) {
        const marker = ln === idx ? '>' : ' ';
        snippet.push(`${marker} L${ln + 1}: ${lines[ln]}`);
      }
      blocks.push(snippet.join('\n'));
    }

    const footer =
      matchedIndices.length > shown.length
        ? `\n... [${matchedIndices.length - shown.length} more match(es) omitted; narrow your query to see specific sections]`
        : '';

    return {
      ok: true,
      matchCount: matchedIndices.length,
      content: `Found ${matchedIndices.length} matching line(s) for "${q}" in ${id} (${lines.length} lines, ${raw.length} chars):\n\n${blocks.join('\n---\n')}${footer}`,
    };
  }

  getMeta(id: string): ArtifactMeta | null {
    return this.index.get(id) ?? null;
  }

  listByRun(runId: string): ArtifactMeta[] {
    return Array.from(this.index.values()).filter((a) => a.runId === runId);
  }
}

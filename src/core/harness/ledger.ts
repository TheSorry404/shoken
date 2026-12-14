import crypto from 'node:crypto';
import type { LedgerKind, ResearchLedgerEntry } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { extractUploadedFile, type ExtractedFileResult } from '../files/extractor.js';
import type { ArtifactStore } from './artifacts.js';
import type { HybridRagEngine } from '../rag/retriever.js';

/**
 * Immutable Structured Research Ledger:
 * Solves long-horizon scientific & engineering Context Collapse by maintaining
 * 5 typed, non-summarized slots outside lossy chat compaction:
 *   - experiment       (hyperparameters, metrics, seed, pass/fail)
 *   - method           (architecture/algorithm decisions & invariants)
 *   - reviewer_point   (numbered critiques R1-W1/W2, status, evidence link)
 *   - uploaded_file    (exact filename, outline, SHA-256, lossless ArtifactStore handle)
 *   - negative_result  (failed hypotheses & error signatures to avoid repeating dead ends)
 */
export class ResearchLedgerManager {
  constructor(
    private readonly db: ShokenDatabase,
    private readonly artifacts: ArtifactStore,
    private readonly rag: HybridRagEngine
  ) {}

  list(sessionId: string, kind?: LedgerKind): ResearchLedgerEntry[] {
    return this.db.listLedgerEntries(sessionId, kind);
  }

  delete(id: string): void {
    this.db.deleteLedgerEntry(id);
  }

  upsert(
    sessionId: string,
    input: {
      id?: string;
      runId?: string | null;
      kind: LedgerKind;
      key: string;
      title: string;
      summary: string;
      metrics?: Record<string, string | number | boolean>;
      status?: ResearchLedgerEntry['status'];
      artifactId?: string | null;
      sourceRef?: string | null;
      pinned?: boolean;
    }
  ): ResearchLedgerEntry {
    const existing = this.db
      .listLedgerEntries(sessionId, input.kind)
      .find((e) => e.key.toLowerCase() === input.key.toLowerCase());

    const now = new Date().toISOString();
    const entry: ResearchLedgerEntry = {
      id: input.id ?? existing?.id ?? `ldg_${crypto.randomUUID().slice(0, 10)}`,
      sessionId,
      runId: input.runId ?? existing?.runId ?? null,
      kind: input.kind,
      key: input.key.trim(),
      title: input.title.trim(),
      summary: input.summary.trim(),
      metrics: { ...(existing?.metrics ?? {}), ...(input.metrics ?? {}) },
      status: input.status ?? existing?.status ?? 'active',
      artifactId: input.artifactId ?? existing?.artifactId ?? null,
      sourceRef: input.sourceRef ?? existing?.sourceRef ?? null,
      pinned: input.pinned ?? existing?.pinned ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.db.upsertLedgerEntry(entry);
    return entry;
  }

  /**
   * Registers ANY user-uploaded file (PDF, DOCX, PPTX, XLSX, images, notebooks,
   * ZIP archives, code/LaTeX/text, or arbitrary binary) in the session:
   * 1. Extracts clean text/metadata via universal extractor (and preserves raw binary on disk)
   * 2. Persists extracted text into ArtifactStore (readable via shoken__search_artifact / shoken__read_artifact)
   * 3. Indexes clean extractable text into Hybrid RAG (never binary garbage!)
   * 4. Pins an immutable `uploaded_file` anchor into Research Ledger so compaction never drops it
   */
  async registerUploadedBinaryFile(input: {
    sessionId: string;
    filename: string;
    buffer: Buffer;
    mimeType?: string;
    indexInRag?: boolean;
  }): Promise<{ entry: ResearchLedgerEntry; artifactId: string; extracted: ExtractedFileResult }> {
    const extracted = await extractUploadedFile({
      filename: input.filename,
      buffer: input.buffer,
      mimeType: input.mimeType,
      rawFilesDir: this.artifacts.getRawFilesDir(),
    });

    const lines = extracted.extractedText.split('\n');
    const headings = lines
      .filter((l) => /^#{1,3}\s+/.test(l))
      .map((l) => l.replace(/^#+\s+/, '').trim())
      .slice(0, 5);
    const firstLinePreview = lines
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' | ')
      .slice(0, 200);

    const art = this.artifacts.offload({
      runId: `upload_${input.sessionId}`,
      toolName: 'user_attachment',
      content: extracted.extractedText,
      previewChars: 360,
    });

    if (input.indexInRag !== false && extracted.indexableText && extracted.extractedText.trim().length > 0) {
      await this.rag
        .ingestTextWithStats({
          title: extracted.filename,
          sourcePath: `session://${input.sessionId}/${extracted.filename}`,
          content: extracted.extractedText,
          mimeType: extracted.mimeType,
        })
        .catch(() => null);
    }

    const detailPart =
      extracted.category === 'image' || extracted.category === 'binary'
        ? `${extracted.summaryNote}${extracted.savedFilePath ? `，本地路径：${extracted.savedFilePath}` : ''}，元数据见 artifact_id="${art.id}"`
        : headings.length > 0
          ? `${extracted.summaryNote} · 章节：${headings.join(' / ')}（完整提取文本见 artifact_id="${art.id}"）`
          : `${extracted.summaryNote} · 摘录：${firstLinePreview}（完整提取文本见 artifact_id="${art.id}"）`;

    const metrics: Record<string, string | number | boolean> = {
      category: extracted.category,
      mimeType: extracted.mimeType,
      sizeBytes: extracted.sizeBytes,
      lines: lines.length,
      chars: extracted.extractedText.length,
      sha256: extracted.sha256,
    };
    if (extracted.pageCount !== undefined) metrics.pageCount = extracted.pageCount;
    if (extracted.slideCount !== undefined) metrics.slideCount = extracted.slideCount;
    if (extracted.sheetCount !== undefined) metrics.sheetCount = extracted.sheetCount;
    if (extracted.width !== undefined) metrics.width = extracted.width;
    if (extracted.height !== undefined) metrics.height = extracted.height;
    if (extracted.isVisionImage) metrics.isVisionImage = true;
    if (extracted.savedFilePath) metrics.savedFilePath = extracted.savedFilePath;

    const entry = this.upsert(input.sessionId, {
      kind: 'uploaded_file',
      key: extracted.filename,
      title: extracted.filename,
      summary: detailPart,
      metrics,
      status: 'active',
      artifactId: art.id,
      sourceRef: `upload://${extracted.filename}`,
      pinned: true,
    });

    return { entry, artifactId: art.id, extracted };
  }

  /**
   * Registers a plain-text user-uploaded file in the session (backward-compatible wrapper).
   */
  async registerUploadedFile(input: {
    sessionId: string;
    filename: string;
    content: string;
    mimeType?: string;
    indexInRag?: boolean;
  }): Promise<{ entry: ResearchLedgerEntry; artifactId: string }> {
    const res = await this.registerUploadedBinaryFile({
      sessionId: input.sessionId,
      filename: input.filename,
      buffer: Buffer.from(input.content, 'utf8'),
      mimeType: input.mimeType,
      indexInRag: input.indexInRag,
    });
    return { entry: res.entry, artifactId: res.artifactId };
  }

  /**
   * Deterministic post-turn extractor: captures explicit reviewer tags (R1-W1, W2),
   * negative failure signatures (NaN / OOM / diverged), and explicit experiment metrics
   * so critical details survive even if the LLM didn't invoke shoken__ledger_upsert explicitly.
   */
  autoCaptureFromText(sessionId: string, runId: string, text: string): ResearchLedgerEntry[] {
    const captured: ResearchLedgerEntry[] = [];
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    for (const line of lines) {
      // Reviewer critique markers: R1-W1, R2-W2, Reviewer 1 Weakness 1
      const revMatch = /\b(R\d+[-_]W\d+|W\d+)\b[:：\s-]+(.{8,220})/i.exec(line);
      if (revMatch) {
        const key = revMatch[1]!.toUpperCase();
        captured.push(
          this.upsert(sessionId, {
            runId,
            kind: 'reviewer_point',
            key,
            title: `审稿意见 ${key}`,
            summary: revMatch[2]!.trim(),
            status: 'active',
            pinned: true,
          })
        );
        continue;
      }

      // Negative result / failed experiment lines
      if (/(nan|oom|diverged|failed|崩塌|发散|失败实验)/i.test(line) && /(exp|实验|warmup|lr=|seed|baseline|ablation)/i.test(line)) {
        const keyHash = crypto.createHash('sha256').update(line.toLowerCase()).digest('hex').slice(0, 6);
        captured.push(
          this.upsert(sessionId, {
            runId,
            kind: 'negative_result',
            key: `NEG-${keyHash}`,
            title: line.slice(0, 48),
            summary: line.slice(0, 220),
            status: 'failed',
            pinned: true,
          })
        );
      }
    }

    return captured;
  }

  query(sessionId: string, q: string, kind?: LedgerKind): ResearchLedgerEntry[] {
    const entries = this.list(sessionId, kind);
    const tokens = q
      .toLowerCase()
      .split(/[^a-z0-9_.\u4e00-\u9fff-]+/)
      .filter((t) => t.length >= 2);
    if (tokens.length === 0) return entries.slice(0, 12);

    return entries
      .map((e) => {
        const hay = `${e.key} ${e.title} ${e.summary} ${JSON.stringify(e.metrics)}`.toLowerCase();
        let score = e.pinned ? 0.5 : 0;
        for (const t of tokens) {
          if (hay.includes(t)) score += 1;
        }
        return { entry: e, score };
      })
      .filter((x) => x.score > 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((x) => x.entry);
  }

  /**
   * Renders a compact, structured XML anchor pinned into the dynamic tail context
   * (so it survives chat compaction while keeping messages[0] KV-Cache prefix immutable).
   */
  renderPinnedAnchor(sessionId: string, maxChars = 4200): { text: string; count: number } {
    const all = this.list(sessionId).filter((e) => e.pinned);
    if (all.length === 0) return { text: '', count: 0 };

    const groups: Array<{ kind: LedgerKind; heading: string }> = [
      { kind: 'uploaded_file', heading: '附件档案（完整原文可通过 shoken__read_artifact 读取）' },
      { kind: 'experiment', heading: '关键实验与指标记录' },
      { kind: 'method', heading: '方案设计与约定' },
      { kind: 'reviewer_point', heading: '评审意见与待办清单' },
      { kind: 'negative_result', heading: '已知失败与避坑记录（切勿重复）' },
    ];

    const sections: string[] = [];
    let includedCount = 0;
    let usedChars = 0;

    for (const g of groups) {
      const items = all.filter((e) => e.kind === g.kind);
      if (items.length === 0) continue;
      const lines: string[] = [`### ${g.heading}`];
      for (const item of items) {
        const metricStr =
          Object.keys(item.metrics).length > 0
            ? ` | metrics=${JSON.stringify(item.metrics)}`
            : '';
        const artStr = item.artifactId ? ` | artifact_id="${item.artifactId}"` : '';
        const line = `- [${item.key}] (${item.status}) ${item.title}: ${item.summary}${metricStr}${artStr}`;
        if (usedChars + line.length > maxChars) break;
        lines.push(line);
        usedChars += line.length;
        includedCount += 1;
      }
      if (lines.length > 1) sections.push(lines.join('\n'));
    }

    if (sections.length === 0) return { text: '', count: 0 };
    return {
      text: `<research_ledger_anchor>\n${sections.join('\n\n')}\n</research_ledger_anchor>`,
      count: includedCount,
    };
  }
}

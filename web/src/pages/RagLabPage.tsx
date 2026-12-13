import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileText,
  FileUp,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { RagDocument, RagSearchResponse, VectorBackendType } from '../lib/types';

interface QueuedFile {
  filename: string;
  content: string;
  sizeBytes: number;
  mimeType: string;
}

const ACCEPTED_EXT = /\.(md|markdown|txt|json|ts|tsx|js|jsx|py|yaml|yml|csv|html|xml|sql|go|rs|java|log)$/i;

export const RagLabPage: React.FC<{ onRefreshHealth: () => void }> = ({ onRefreshHealth }) => {
  const { bi, tf } = useI18n();
  const [docs, setDocs] = useState<RagDocument[]>([]);
  const [vectorBackend, setVectorBackend] = useState<VectorBackendType>('sqlite');
  const [embedModel, setEmbedModel] = useState('text-embedding-3-small');
  const [remoteEmbedConfigured, setRemoteEmbedConfigured] = useState(false);

  const [query, setQuery] = useState('checkout-api p99 latency pool exhaustion threshold');
  const [mode, setMode] = useState<'hybrid' | 'bm25' | 'vector'>('hybrid');
  const [tokenBudget, setTokenBudget] = useState(4000);
  const [result, setResult] = useState<RagSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);

  const [showModal, setShowModal] = useState(false);
  const [modalTab, setModalTab] = useState<'upload' | 'paste'>('upload');
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>([]);
  const [draggingOverModal, setDraggingOverModal] = useState(false);
  const [draggingOverPage, setDraggingOverPage] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [maxChunkTokens, setMaxChunkTokens] = useState(260);
  const [overlapLines, setOverlapLines] = useState(2);
  const [ingesting, setIngesting] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDocs = async () => {
    const res = await api.listRagDocuments();
    setDocs(res.documents);
    setVectorBackend(res.vectorBackend);
    setEmbedModel(res.embedModel);
    setRemoteEmbedConfigured(res.remoteEmbedConfigured);
  };

  const runSearch = async (q = query, m = mode, budget = tokenBudget) => {
    if (!q.trim()) return;
    setSearching(true);
    try {
      const res = await api.searchRag({ query: q, mode: m, topK: 8, tokenBudget: budget });
      setResult(res);
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    loadDocs();
    runSearch();
  }, []);

  useEffect(() => {
    if (!showModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showModal]);

  const readDroppedFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    const nextQueued: QueuedFile[] = [];
    const skipped: string[] = [];

    for (const f of files) {
      if (!ACCEPTED_EXT.test(f.name) && !f.type.startsWith('text/')) {
        skipped.push(f.name);
        continue;
      }
      if (f.size > 5 * 1024 * 1024) {
        skipped.push(`${f.name} (>5MB)`);
        continue;
      }
      const text = await f.text();
      if (!text.trim()) continue;
      nextQueued.push({
        filename: f.name,
        content: text,
        sizeBytes: f.size,
        mimeType: f.type || (f.name.endsWith('.md') ? 'text/markdown' : 'text/plain'),
      });
    }

    if (skipped.length > 0) {
      setErrorBanner(
        tf(
          '已跳过不支持或超大的文件：{files}',
          'Skipped unsupported or oversized files: {files}',
          { files: skipped.join(', ') }
        )
      );
    } else {
      setErrorBanner(null);
    }

    if (nextQueued.length > 0) {
      setQueuedFiles((prev) => {
        const existingNames = new Set(prev.map((p) => p.filename));
        const merged = [...prev];
        for (const item of nextQueued) {
          if (!existingNames.has(item.filename)) merged.push(item);
        }
        return merged;
      });
      setModalTab('upload');
      setShowModal(true);
    }
  };

  const handleIngestSubmit = async () => {
    if (ingesting) return;
    setIngesting(true);
    setErrorBanner(null);
    try {
      if (modalTab === 'upload') {
        if (queuedFiles.length === 0) return;
        const res = await api.uploadRagFiles({
          files: queuedFiles.map((f) => ({
            filename: f.filename,
            content: f.content,
            mimeType: f.mimeType,
          })),
          maxChunkTokens,
          overlapLines,
        });
        const totalChunks = res.results.reduce((acc, r) => acc + r.document.chunkCount, 0);
        const first = res.results[0];
        const embedDesc =
          first?.embeddingBackend === 'remote'
            ? `${embedModel} (${first.embeddingDim}d)`
            : tf('本地向量 ({dim}d)', 'local vectors ({dim}d)', { dim: first?.embeddingDim ?? 256 });
        setStatusBanner(
          tf(
            '已导入 {count} 篇文档，共 {chunks} 切片 · {embed} → {backend}',
            'Ingested {count} doc(s), {chunks} chunks · {embed} → {backend}',
            {
              count: res.count,
              chunks: totalChunks,
              embed: embedDesc,
              backend: first?.vectorBackend === 'qdrant' ? 'Qdrant' : 'SQLite',
            }
          )
        );
        setQueuedFiles([]);
      } else {
        if (!newTitle.trim() || !newContent.trim()) return;
        const res = await api.ingestRagDocument({
          title: newTitle.trim(),
          content: newContent,
          maxChunkTokens,
          overlapLines,
        });
        setStatusBanner(
          tf(
            '已入库「{title}」（{chunks} 切片 · {ms}ms）',
            'Indexed "{title}" ({chunks} chunks · {ms}ms)',
            {
              title: res.document.title,
              chunks: res.document.chunkCount,
              ms: res.latencyMs,
            }
          )
        );
        setNewTitle('');
        setNewContent('');
      }
      setShowModal(false);
      await loadDocs();
      await runSearch();
      onRefreshHealth();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : bi('导入失败', 'Import failed'));
    } finally {
      setIngesting(false);
    }
  };

  const handleReindexAll = async () => {
    if (reindexing) return;
    setReindexing(true);
    setErrorBanner(null);
    try {
      const stats = await api.reindexRag();
      setStatusBanner(
        tf(
          '已完成全量重做 Embedding：{docs} 篇 / {chunks} 切片 → {backend}（{ms}ms）',
          'Re-embedded {docs} docs / {chunks} chunks → {backend} ({ms}ms)',
          {
            docs: stats.documentCount,
            chunks: stats.chunkCount,
            backend: stats.vectorBackend,
            ms: stats.latencyMs,
          }
        )
      );
      await loadDocs();
      await runSearch();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : bi('重建索引失败', 'Re-index failed'));
    } finally {
      setReindexing(false);
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteRagDocument(id);
    await loadDocs();
    await runSearch();
    onRefreshHealth();
  };

  return (
    <div
      className="h-full overflow-y-auto p-6 relative"
      onDragOver={(e) => {
        e.preventDefault();
        if (!showModal) setDraggingOverPage(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingOverPage(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDraggingOverPage(false);
        if (e.dataTransfer.files?.length) readDroppedFiles(e.dataTransfer.files);
      }}
    >
      {draggingOverPage && !showModal && (
        <div className="fixed inset-0 z-40 bg-[var(--accent-primary)]/10 backdrop-blur-[2px] flex items-center justify-center pointer-events-none">
          <div className="surface-card rounded-2xl px-8 py-6 border-2 border-dashed border-[var(--accent-primary)] text-center space-y-2">
            <Upload className="w-8 h-8 mx-auto text-[var(--accent-primary)]" />
            <div className="text-[15px] font-semibold">
              {bi('松开鼠标即可导入文档并执行 Embedding', 'Drop files to ingest and embed')}
            </div>
            <div className="text-[12.5px] text-[var(--ink-secondary)]">
              {bi('支持 Markdown、TXT、JSON、代码与配置文件', 'Supports Markdown, TXT, JSON, code, and configs')}
            </div>
          </div>
        </div>
      )}

      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[20px] font-semibold">{bi('知识库文档', 'Knowledge Base')}</h1>
            <span className="font-mono-tech text-[11.5px] px-2.5 py-1 rounded-lg bg-[var(--bg-recessed)] text-[var(--ink-secondary)] inline-flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-[var(--accent-rag)]" />
              {vectorBackend === 'qdrant' ? 'Qdrant HNSW' : bi('SQLite 内嵌向量', 'SQLite Embedded')} ·{' '}
              {remoteEmbedConfigured ? embedModel : bi('本地向量', 'Local Vectors')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleReindexAll}
              disabled={reindexing || docs.length === 0}
              className="px-3.5 py-2 rounded-xl text-[13px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-[var(--ink-primary)] disabled:opacity-40 inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reindexing ? 'animate-spin' : ''}`} />
              {reindexing ? bi('重算中...', 'Re-embedding...') : bi('重建向量索引', 'Re-embed All')}
            </button>

            <button
              onClick={() => {
                setErrorBanner(null);
                setShowModal(true);
              }}
              className="px-3.5 py-2 rounded-xl text-[13px] font-medium bg-[var(--ink-primary)] text-[var(--bg-surface)] inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> {bi('导入文档', 'Import Docs')}
            </button>
          </div>
        </div>

        {statusBanner && (
          <div className="px-4 py-2.5 rounded-xl bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] text-[13px] flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {statusBanner}
            </span>
            <button onClick={() => setStatusBanner(null)} className="cursor-pointer opacity-70 hover:opacity-100">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {errorBanner && !showModal && (
          <div className="px-4 py-2.5 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[13px] flex items-center justify-between gap-2">
            <span>{errorBanner}</span>
            <button onClick={() => setErrorBanner(null)} className="cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="surface-card rounded-2xl p-4 space-y-3">
          <div className="flex gap-2 flex-wrap">
            <div className="flex-1 min-w-[240px] relative">
              <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 top-3" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && runSearch()}
                className="w-full pl-10 pr-4 py-2 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px] focus:outline-none"
                placeholder={bi('输入检索词...', 'Test retrieval query...')}
              />
            </div>

            <div className="inline-flex rounded-xl p-1 bg-[var(--bg-recessed)] text-[12.5px]">
              {(
                [
                  { id: 'hybrid', zh: '混合 RRF', en: 'Hybrid RRF' },
                  { id: 'bm25', zh: 'BM25', en: 'BM25' },
                  { id: 'vector', zh: '向量', en: 'Vector' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => {
                    setMode(m.id);
                    runSearch(query, m.id, tokenBudget);
                  }}
                  className={`px-3 py-1 rounded-lg transition cursor-pointer ${
                    mode === m.id
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium shadow-xs'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {bi(m.zh, m.en)}
                </button>
              ))}
            </div>

            <button
              onClick={() => runSearch()}
              disabled={searching}
              className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-primary)] text-white cursor-pointer"
            >
              {searching ? bi('检索中', 'Searching') : bi('检索', 'Search')}
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap text-[12px] text-[var(--ink-secondary)]">
            <div className="flex items-center gap-3">
              <button
                onClick={() => {
                  const q = 'External Vendor Ticket #8841 checkout webhook';
                  setQuery(q);
                  runSearch(q, mode, tokenBudget);
                }}
                className="text-[var(--accent-primary)] hover:underline cursor-pointer"
              >
                {bi('试试注入拦截样本 (#8841)', 'Try Injection Sample (#8841)')}
              </button>
              <label className="inline-flex items-center gap-2">
                {bi('预算', 'Budget')} <span className="font-mono-tech">{tokenBudget}</span>
                <input
                  type="range"
                  min={400}
                  max={8000}
                  step={400}
                  value={tokenBudget}
                  onChange={(e) => setTokenBudget(Number(e.target.value))}
                />
              </label>
            </div>
            {result && (
              <div className="font-mono-tech text-[11.5px] text-[var(--ink-muted)]">
                {result.latencyMs}ms · {result.tokensUsed}/{result.tokenBudget} tok
                {result.quarantinedCount > 0 && (
                  <span className="text-[var(--accent-danger)] ml-2">
                    {tf('已隔离 {count} 块', '{count} quarantined', { count: result.quarantinedCount })}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-3">
            {result?.results.map((r) => (
              <div
                key={r.chunkId}
                className={`surface-card rounded-2xl p-4 space-y-2.5 ${
                  r.quarantined ? 'border-[var(--accent-danger)]' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {r.quarantined ? (
                      <span className="text-[11.5px] px-2 py-0.5 rounded-md bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] font-medium inline-flex items-center gap-1 shrink-0">
                        <AlertTriangle className="w-3 h-3" /> {bi('注入已隔离', 'Quarantined')}
                      </span>
                    ) : (
                      <span className="font-mono-tech text-[11.5px] px-2 py-0.5 rounded-md bg-[var(--accent-rag-soft)] text-[var(--accent-rag)] font-medium shrink-0">
                        [{r.citationId}]
                      </span>
                    )}
                    <span className="text-[14px] font-medium truncate">{r.documentTitle}</span>
                  </div>
                  <span className="font-mono-tech text-[11.5px] text-[var(--ink-muted)] shrink-0">
                    {bi('相关度', 'Match')} {Math.min(100, Math.round(r.rerankScore * 100))}%
                  </span>
                </div>

                <p className="text-[13px] text-[var(--ink-secondary)] leading-relaxed m-0 line-clamp-4">
                  {r.content}
                </p>

                <div className="flex items-center gap-4 font-mono-tech text-[11px] text-[var(--ink-muted)]">
                  <span>BM25: {r.bm25Rank ? `#${r.bm25Rank}` : '—'}</span>
                  <span>
                    {bi('向量', 'Vec')}: {r.vectorRank ? `#${r.vectorRank}` : '—'}
                  </span>
                  <span>{r.tokenCount} tok</span>
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2.5">
            <div className="text-[12.5px] font-medium text-[var(--ink-secondary)] px-1 flex items-center justify-between">
              <span>{tf('文档库 ({count})', 'Corpus ({count})', { count: docs.length })}</span>
              <span className="text-[11.5px] text-[var(--ink-muted)]">{bi('支持拖入文件', 'Drop files here')}</span>
            </div>
            {docs.map((doc) => (
              <div key={doc.id} className="surface-card rounded-2xl p-3.5 flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[var(--accent-rag)] shrink-0" />
                    <span className="text-[13.5px] font-medium truncate">{doc.title}</span>
                  </div>
                  <div className="font-mono-tech text-[11px] text-[var(--ink-muted)]">
                    {doc.chunkCount} {bi('切片', 'chunks')} · {doc.tokenCount} tok
                  </div>
                </div>
                <button
                  onClick={() => handleDelete(doc.id)}
                  className="p-1 text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer shrink-0"
                  title={bi('删除', 'Delete')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {showModal && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowModal(false);
          }}
        >
          <div className="surface-card rounded-2xl w-full max-w-xl p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-[16px] font-semibold">{bi('导入文档到知识库', 'Import Documents')}</h2>
              <button
                onClick={() => setShowModal(false)}
                className="p-1 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-recessed)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="inline-flex rounded-xl p-1 bg-[var(--bg-recessed)] text-[13px]">
              <button
                type="button"
                onClick={() => setModalTab('upload')}
                className={`px-3.5 py-1.5 rounded-lg transition cursor-pointer ${
                  modalTab === 'upload'
                    ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium shadow-xs'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {bi('拖入 / 选择文件', 'Drop / Browse Files')}
              </button>
              <button
                type="button"
                onClick={() => setModalTab('paste')}
                className={`px-3.5 py-1.5 rounded-lg transition cursor-pointer ${
                  modalTab === 'paste'
                    ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium shadow-xs'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {bi('手动粘贴文本', 'Paste Text')}
              </button>
            </div>

            {errorBanner && (
              <div className="px-3.5 py-2 rounded-xl bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] text-[12.5px]">
                {errorBanner}
              </div>
            )}

            {modalTab === 'upload' ? (
              <div className="space-y-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".md,.markdown,.txt,.json,.ts,.tsx,.js,.jsx,.py,.yaml,.yml,.csv,.html,.sql,.go,.rs,.log"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) readDroppedFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <div
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDraggingOverModal(true);
                  }}
                  onDragLeave={() => setDraggingOverModal(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDraggingOverModal(false);
                    if (e.dataTransfer.files?.length) readDroppedFiles(e.dataTransfer.files);
                  }}
                  className={`rounded-2xl border-2 border-dashed p-7 text-center transition cursor-pointer space-y-2 ${
                    draggingOverModal
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg-recessed)]/60 hover:border-[var(--accent-primary)]'
                  }`}
                >
                  <FileUp className="w-7 h-7 mx-auto text-[var(--accent-primary)]" />
                  <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                    {bi('点击选择文件，或直接将文档拖入此处', 'Click to browse or drop files here')}
                  </div>
                  <div className="text-[12px] text-[var(--ink-muted)]">
                    {bi('支持批量导入 .md / .txt / .json / .yaml / .csv / 源码（≤ 5MB）', 'Batch import .md / .txt / .json / .yaml / .csv / source code (≤ 5MB)')}
                  </div>
                </div>

                {queuedFiles.length > 0 && (
                  <div className="max-h-36 overflow-y-auto space-y-1.5">
                    {queuedFiles.map((f) => (
                      <div
                        key={f.filename}
                        className="px-3 py-2 rounded-xl bg-[var(--bg-recessed)] flex items-center justify-between gap-2 text-[12.5px]"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-3.5 h-3.5 text-[var(--accent-rag)] shrink-0" />
                          <span className="truncate font-medium">{f.filename}</span>
                          <span className="font-mono-tech text-[11px] text-[var(--ink-muted)] shrink-0">
                            {(f.sizeBytes / 1024).toFixed(1)} KB
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setQueuedFiles((prev) => prev.filter((x) => x.filename !== f.filename))}
                          className="text-[var(--ink-muted)] hover:text-[var(--accent-danger)] cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <input
                  type="text"
                  placeholder={bi('文档标题', 'Document title')}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[13.5px]"
                />
                <textarea
                  rows={6}
                  placeholder={bi('粘贴 Markdown 或纯文本内容...', 'Paste Markdown or plain text...')}
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] font-mono-tech text-[12.5px]"
                />
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-[var(--bg-recessed)] border border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[var(--ink-secondary)]">
                  {bi('切片与向量化参数', 'Chunking & Embedding Pipeline')}
                </span>
                <span className="font-mono-tech text-[11px] text-[var(--accent-rag)]">
                  {remoteEmbedConfigured ? embedModel : bi('本地向量', 'local-hash')} →{' '}
                  {vectorBackend === 'qdrant' ? 'Qdrant' : 'SQLite'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 text-[12px]">
                <label className="flex items-center justify-between gap-2 text-[var(--ink-secondary)]">
                  <span>{bi('切片上限', 'Max Chunk (tok)')}</span>
                  <input
                    type="number"
                    min={80}
                    max={1200}
                    step={20}
                    value={maxChunkTokens}
                    onChange={(e) => setMaxChunkTokens(Number(e.target.value))}
                    className="w-20 px-2 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tech text-[12px] text-right"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 text-[var(--ink-secondary)]">
                  <span>{bi('重叠行数', 'Overlap (lines)')}</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={overlapLines}
                    onChange={(e) => setOverlapLines(Number(e.target.value))}
                    className="w-20 px-2 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-tech text-[12px] text-right"
                  />
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-xl text-[13px] bg-[var(--bg-recessed)] text-[var(--ink-secondary)] cursor-pointer"
              >
                {bi('取消', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={handleIngestSubmit}
                disabled={
                  ingesting ||
                  (modalTab === 'upload' ? queuedFiles.length === 0 : !newTitle.trim() || !newContent.trim())
                }
                className="px-4 py-2 rounded-xl text-[13px] font-medium bg-[var(--accent-primary)] text-white disabled:opacity-40 cursor-pointer"
              >
                {ingesting
                  ? bi('切分并向量化...', 'Chunking & Embedding...')
                  : modalTab === 'upload'
                    ? tf('导入并向量化 ({count})', 'Ingest & Embed ({count})', { count: queuedFiles.length })
                    : bi('导入并向量化', 'Chunk & Embed')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

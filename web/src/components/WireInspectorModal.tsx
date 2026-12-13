import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { LlmWireExchange } from '../lib/types';

interface WireInspectorModalProps {
  sessionId: string;
  focusRunId?: string | null;
  onClose: () => void;
}

function tryPrettyFormat(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    // Handle SSE stream lines cleanly: pretty-print each data JSON block while preserving order
    if (trimmed.includes('data:')) {
      const blocks = trimmed.split(/\r?\n/);
      const formatted: string[] = [];
      for (const line of blocks) {
        const t = line.trim();
        if (!t) continue;
        if (t.startsWith('data:')) {
          const payload = t.slice(5).trim();
          if (payload === '[DONE]') {
            formatted.push('data: [DONE]');
          } else {
            try {
              formatted.push(`data:\n${JSON.stringify(JSON.parse(payload), null, 2)}`);
            } catch {
              formatted.push(t);
            }
          }
        } else {
          formatted.push(t);
        }
      }
      return formatted.join('\n\n');
    }
    return raw;
  }
}

function formatBytes(len: number): string {
  if (len < 1024) return `${len} B`;
  return `${(len / 1024).toFixed(1)} KB`;
}

export const WireInspectorModal: React.FC<WireInspectorModalProps> = ({
  sessionId,
  focusRunId,
  onClose,
}) => {
  const { bi, tf } = useI18n();
  const [exchanges, setExchanges] = useState<LlmWireExchange[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string>('');
  const [pane, setPane] = useState<'request' | 'response' | 'headers'>('request');
  const [viewMode, setViewMode] = useState<'raw' | 'pretty'>('raw');
  const [search, setSearch] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadWire = async () => {
    setLoading(true);
    try {
      const res = await api.listSessionWire(sessionId);
      setExchanges(res.exchanges);
      if (res.exchanges.length > 0) {
        setSelectedId((prev) => {
          if (prev && res.exchanges.some((x) => x.id === prev)) return prev;
          if (focusRunId) {
            const hit = res.exchanges.find((x) => x.runId === focusRunId);
            if (hit) return hit.id;
          }
          return res.exchanges[res.exchanges.length - 1]!.id;
        });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadWire();
  }, [sessionId]);

  const active = exchanges.find((x) => x.id === selectedId) ?? exchanges[0] ?? null;

  const displayedText = useMemo(() => {
    if (!active) return '';
    if (pane === 'headers') {
      return JSON.stringify(
        {
          endpoint: `${active.method} ${active.endpoint}`,
          status: active.responseStatus,
          requestHeaders: active.requestHeaders,
          responseHeaders: active.responseHeaders,
        },
        null,
        2
      );
    }
    const raw = pane === 'request' ? active.requestBody : active.responseBody;
    return viewMode === 'pretty' ? tryPrettyFormat(raw) : raw;
  }, [active, pane, viewMode]);

  const matchCount = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || !displayedText) return 0;
    const hay = displayedText.toLowerCase();
    let count = 0;
    let pos = 0;
    while ((pos = hay.indexOf(q, pos)) !== -1) {
      count += 1;
      pos += q.length;
    }
    return count;
  }, [displayedText, search]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const exportAllJson = () => {
    const blob = new Blob([JSON.stringify(exchanges, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `shoken-wire-${sessionId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const purposeLabel = (p: LlmWireExchange['purpose']) => {
    if (p === 'title') return bi('自动标题', 'Title');
    if (p === 'safety_judge') return bi('安全裁决', 'Safety');
    return bi('对话推理', 'Chat');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-backdrop-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="popover-surface rounded-2xl w-full max-w-[1120px] h-[84vh] flex flex-col overflow-hidden animate-modal-in">
        {/* 顶部栏 */}
        <header className="h-13 px-5 hairline-b bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Code2 className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <span className="text-[14.5px] font-semibold truncate">
              {bi('开发者报文检查器', 'Developer Wire Inspector')}
            </span>
            <span className="font-mono-tech text-[11.5px] px-2 py-0.5 rounded-full bg-[var(--bg-recessed)] text-[var(--ink-secondary)]">
              {exchanges.length} {bi('次请求', 'calls')}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {exchanges.length > 0 && (
              <button
                type="button"
                onClick={exportAllJson}
                className="px-3 py-1.5 rounded-lg text-[12px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> {bi('导出 JSON', 'Export')}
              </button>
            )}
            <button
              type="button"
              onClick={loadWire}
              disabled={loading}
              className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title={bi('刷新', 'Refresh')}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title={bi('关闭', 'Close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* 主体左右分栏 */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* 左侧：按时间顺序排列的全部模型调用 */}
          <aside className="w-[248px] shrink-0 hairline-r bg-[var(--bg-surface)] overflow-y-auto p-2.5 space-y-1">
            {loading && exchanges.length === 0 ? (
              <div className="py-12 text-center text-[12.5px] text-[var(--ink-muted)]">
                {bi('加载中...', 'Loading...')}
              </div>
            ) : exchanges.length === 0 ? (
              <div className="py-12 px-3 text-center text-[12.5px] text-[var(--ink-muted)]">
                {bi('当前会话暂无模型请求记录', 'No model requests recorded yet')}
              </div>
            ) : (
              exchanges.map((ex, idx) => {
                const isSelected = active?.id === ex.id;
                const ok = ex.responseStatus >= 200 && ex.responseStatus < 300;
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setSelectedId(ex.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl transition cursor-pointer space-y-1 ${
                      isSelected
                        ? 'bg-[var(--bg-recessed)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium truncate">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ background: ok ? 'var(--accent-ok)' : 'var(--accent-danger)' }}
                        />
                        <span>#{idx + 1} · {purposeLabel(ex.purpose)}</span>
                      </span>
                      <span
                        className={`font-mono-tech text-[10.5px] px-1.5 py-0.5 rounded shrink-0 ${
                          ok
                            ? 'bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]'
                            : 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                        }`}
                      >
                        {ex.responseStatus}
                      </span>
                    </div>
                    <div className="font-mono-tech text-[11px] text-[var(--ink-muted)] truncate">
                      {ex.model} · {ex.latencyMs}ms · {formatBytes(ex.requestBody.length + ex.responseBody.length)}
                    </div>
                  </button>
                );
              })
            )}
          </aside>

          {/* 右侧：报文查看区 */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)]">
            {active ? (
              <>
                {/* 元信息与切换条 */}
                <div className="px-5 py-3 hairline-b bg-[var(--bg-surface)] space-y-2.5 shrink-0">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="font-mono-tech text-[12px] text-[var(--ink-primary)] truncate">
                      <span className="font-semibold text-[var(--accent-primary)] mr-1.5">{active.method}</span>
                      <span>{active.endpoint}</span>
                    </div>
                    <div className="font-mono-tech text-[11.5px] text-[var(--ink-muted)] shrink-0">
                      {new Date(active.createdAt).toLocaleTimeString()} · {active.latencyMs}ms
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="inline-flex p-0.5 rounded-xl bg-[var(--bg-recessed)] text-[12px]">
                      {(
                        [
                          {
                            id: 'request' as const,
                            label: tf('请求体 ({size})', 'Request ({size})', {
                              size: formatBytes(active.requestBody.length),
                            }),
                          },
                          {
                            id: 'response' as const,
                            label: tf('回复体 ({size})', 'Response ({size})', {
                              size: formatBytes(active.responseBody.length),
                            }),
                          },
                          { id: 'headers' as const, label: bi('请求头', 'Headers') },
                        ] as const
                      ).map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setPane(t.id)}
                          className={`px-3 py-1 rounded-lg transition cursor-pointer ${
                            pane === t.id
                              ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium shadow-xs'
                              : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {pane !== 'headers' && (
                        <div className="inline-flex p-0.5 rounded-lg bg-[var(--bg-recessed)] text-[11.5px]">
                          <button
                            type="button"
                            onClick={() => setViewMode('raw')}
                            className={`px-2.5 py-0.5 rounded-md cursor-pointer ${
                              viewMode === 'raw' ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium' : 'text-[var(--ink-muted)]'
                            }`}
                          >
                            {bi('原文', 'Raw')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setViewMode('pretty')}
                            className={`px-2.5 py-0.5 rounded-md cursor-pointer ${
                              viewMode === 'pretty' ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-medium' : 'text-[var(--ink-muted)]'
                            }`}
                          >
                            {bi('格式化', 'Formatted')}
                          </button>
                        </div>
                      )}

                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          placeholder={bi('搜索...', 'Search...')}
                          className="w-36 pl-7 pr-2 py-1 rounded-lg bg-[var(--bg-recessed)] border border-[var(--border-subtle)] text-[12px] focus:outline-none"
                        />
                        {search.trim() && (
                          <span className="font-mono-tech text-[10.5px] text-[var(--ink-muted)] ml-1.5">
                            {matchCount}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => copyText(pane, displayedText)}
                        className="px-2.5 py-1 rounded-lg text-[12px] bg-[var(--bg-recessed)] hover:bg-[var(--bg-hover)] text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedKey === pane ? (
                          <Check className="w-3.5 h-3.5 text-[var(--accent-ok)]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{bi('复制', 'Copy')}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* 报文内容滚动区 */}
                <div className="flex-1 overflow-auto p-4">
                  <pre className="font-mono-tech text-[12px] leading-relaxed whitespace-pre-wrap break-all text-[var(--ink-primary)] m-0 select-text">
                    {displayedText || bi('（空报文）', '(empty payload)')}
                  </pre>
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-[13px] text-[var(--ink-muted)]">
                {bi('发起对话后，可在此查看每一轮发往大模型的完整原始请求体与回复体', 'Send a message to inspect full raw request and response payloads here')}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

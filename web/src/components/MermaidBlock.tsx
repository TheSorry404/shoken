import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Code2, Copy, Download, Eye, GitBranch } from 'lucide-react';
import { useI18n } from '../lib/i18n';

interface MermaidBlockProps {
  code: string;
  streaming?: boolean;
}

type MermaidModule = typeof import('mermaid')['default'];

let mermaidLoader: Promise<MermaidModule> | null = null;
let renderSerialChain: Promise<void> = Promise.resolve();
let activeMermaidThemeKey = '';
const MAX_SVG_CACHE = 120;
const mermaidSvgCache = new Map<string, string>();

function makeCacheKey(isDark: boolean, code: string): string {
  return `${isDark ? 'obsidian' : 'paper'}\0${code.trim()}`;
}

function getCachedSvg(isDark: boolean, code: string): string | null {
  const key = makeCacheKey(isDark, code);
  return mermaidSvgCache.get(key) ?? null;
}

function setCachedSvg(isDark: boolean, code: string, svg: string): void {
  const key = makeCacheKey(isDark, code);
  if (mermaidSvgCache.has(key)) mermaidSvgCache.delete(key);
  mermaidSvgCache.set(key, svg);
  if (mermaidSvgCache.size > MAX_SVG_CACHE) {
    const oldest = mermaidSvgCache.keys().next().value;
    if (oldest !== undefined) mermaidSvgCache.delete(oldest);
  }
}

function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then((mod) => mod.default);
  }
  return mermaidLoader;
}

function readIsObsidian(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.getAttribute('data-theme') === 'obsidian';
}

function buildMermaidConfig(isDark: boolean) {
  return {
    startOnLoad: false,
    securityLevel: 'strict' as const,
    suppressErrorRendering: true,
    fontFamily: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    theme: 'base' as const,
    themeVariables: isDark
      ? {
          darkMode: true,
          background: '#1b1b1e',
          primaryColor: '#262936',
          primaryTextColor: '#f2f1ee',
          primaryBorderColor: '#6b9cff',
          secondaryColor: '#232327',
          secondaryTextColor: '#e5e3de',
          secondaryBorderColor: '#4a4a52',
          tertiaryColor: '#1f232c',
          tertiaryTextColor: '#d4d3ce',
          lineColor: '#8e98ad',
          textColor: '#f2f1ee',
          mainBkg: '#262936',
          nodeBorder: '#6b9cff',
          clusterBkg: '#1e1f24',
          clusterBorder: '#3e4252',
          edgeLabelBackground: '#1b1b1e',
          actorBkg: '#262936',
          actorBorder: '#6b9cff',
          actorTextColor: '#f2f1ee',
          signalColor: '#cbd5e1',
          signalTextColor: '#f2f1ee',
          noteBkgColor: '#2b2820',
          noteBorderColor: '#d97706',
          noteTextColor: '#f2f1ee',
        }
      : {
          darkMode: false,
          background: '#ffffff',
          primaryColor: '#eef3fa',
          primaryTextColor: '#1c1917',
          primaryBorderColor: '#245092',
          secondaryColor: '#f5f2eb',
          secondaryTextColor: '#1c1917',
          secondaryBorderColor: '#c9c2b8',
          tertiaryColor: '#faf9f6',
          tertiaryTextColor: '#44403c',
          lineColor: '#64748b',
          textColor: '#1c1917',
          mainBkg: '#eef3fa',
          nodeBorder: '#245092',
          clusterBkg: '#faf9f6',
          clusterBorder: '#d6d1c7',
          edgeLabelBackground: '#ffffff',
          actorBkg: '#eef3fa',
          actorBorder: '#245092',
          actorTextColor: '#1c1917',
          signalColor: '#475569',
          signalTextColor: '#1c1917',
          noteBkgColor: '#fef7ec',
          noteBorderColor: '#d97706',
          noteTextColor: '#1c1917',
        },
  };
}

export const MermaidBlock: React.FC<MermaidBlockProps> = React.memo(({ code, streaming = false }) => {
  const { bi } = useI18n();
  const rawId = useId();
  const safeIdPrefix = `shoken-mmd-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const renderCounterRef = useRef(0);

  const [isDark, setIsDark] = useState<boolean>(() => readIsObsidian());
  const [svg, setSvg] = useState<string | null>(() => getCachedSvg(readIsObsidian(), code));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rendering, setRendering] = useState<boolean>(() => !getCachedSvg(readIsObsidian(), code));
  const [showSource, setShowSource] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  // Sync automatically when user switches between Paper Light and Obsidian Dark
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => {
      setIsDark(readIsObsidian());
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg(null);
      setRendering(false);
      return;
    }

    const cached = getCachedSvg(isDark, trimmed);
    if (cached) {
      setSvg(cached);
      setErrorMsg(null);
      setRendering(false);
      return;
    }

    let cancelled = false;
    const delayMs = streaming ? 420 : 0;

    const timer = setTimeout(() => {
      if (cancelled) return;
      setRendering(true);

      const job = renderSerialChain.then(async () => {
        if (cancelled) return;
        try {
          const mermaid = await loadMermaid();
          if (cancelled) return;
          const themeKey = isDark ? 'obsidian' : 'paper';
          if (activeMermaidThemeKey !== themeKey) {
            mermaid.initialize(buildMermaidConfig(isDark));
            activeMermaidThemeKey = themeKey;
          }
          renderCounterRef.current += 1;
          const uniqueId = `${safeIdPrefix}-${renderCounterRef.current}`;
          const { svg: renderedSvg } = await mermaid.render(uniqueId, trimmed);
          if (cancelled) return;
          setCachedSvg(isDark, trimmed, renderedSvg);
          setSvg(renderedSvg);
          setErrorMsg(null);
          setRendering(false);
        } catch (err) {
          if (cancelled) return;
          // While actively streaming incomplete diagram lines, suppress error flashes
          if (!streaming) {
            const msg = err instanceof Error ? err.message : String(err);
            setErrorMsg(msg);
          }
          setRendering(false);
        }
      });

      renderSerialChain = job.catch(() => {});
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, isDark, streaming, safeIdPrefix]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code.trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadSvg = () => {
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `shoken-diagram-${Date.now()}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const displaySource = showSource || (!svg && Boolean(errorMsg));

  return (
    <div className="my-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden shadow-[var(--shadow-card)]">
      <div className="px-3 py-1.5 flex items-center justify-between gap-2 bg-[var(--bg-recessed)]/75 border-b border-[var(--border-subtle)] text-[11.5px] text-[var(--ink-secondary)]">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <GitBranch className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
          <span>Mermaid</span>
          {rendering && (
            <span className="text-[11px] font-normal text-[var(--ink-muted)]">
              · {bi('正在渲染图表...', 'Rendering diagram...')}
            </span>
          )}
        </span>
        <div className="flex items-center gap-1">
          {svg && (
            <button
              type="button"
              onClick={() => setShowSource((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition cursor-pointer"
            >
              {displaySource ? <Eye className="w-3 h-3" /> : <Code2 className="w-3 h-3" />}
              <span>{displaySource ? bi('图表', 'Diagram') : bi('源码', 'Source')}</span>
            </button>
          )}
          {svg && !displaySource && (
            <button
              type="button"
              onClick={handleDownloadSvg}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition cursor-pointer"
              title={bi('下载 SVG', 'Download SVG')}
            >
              <Download className="w-3 h-3" />
              <span>SVG</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition cursor-pointer"
          >
            {copied ? (
              <Check className="w-3 h-3 text-[var(--accent-ok)]" />
            ) : (
              <Copy className="w-3 h-3" />
            )}
            <span>{copied ? bi('已复制', 'Copied') : bi('复制', 'Copy')}</span>
          </button>
        </div>
      </div>

      {displaySource ? (
        <div className="p-3 bg-[var(--bg-recessed)]/50 space-y-2">
          {errorMsg && !showSource && (
            <div className="text-[11.5px] text-[var(--accent-warn)]">
              {bi('Mermaid 语法解析失败，已切换为源码显示', 'Mermaid syntax error — showing source')}
            </div>
          )}
          <pre className="!m-0 !p-0 !border-0 !bg-transparent text-[12px] overflow-x-auto">
            <code>{code}</code>
          </pre>
        </div>
      ) : svg ? (
        <div
          className="mermaid-svg-wrap p-4 overflow-x-auto flex justify-center bg-[var(--bg-surface)]"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="p-3 bg-[var(--bg-recessed)]/40">
          <pre className="!m-0 !p-0 !border-0 !bg-transparent text-[12px] text-[var(--ink-muted)] overflow-x-auto">
            <code>{code}</code>
          </pre>
        </div>
      )}
    </div>
  );
});

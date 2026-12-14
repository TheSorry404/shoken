import React, { createContext, useContext, useMemo, useRef } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { useI18n } from '../lib/i18n';
import { MermaidBlock } from './MermaidBlock';

interface MarkdownViewProps {
  text: string;
  streaming?: boolean;
  onCitationClick?: (citationId: number) => void;
}

function stripZeroWidth(children: React.ReactNode): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child === 'string') return child.replace(/\u200B/g, '');
    return child;
  });
}

function renderWithCitations(
  children: React.ReactNode,
  tf: (zh: string, en: string, vars: Record<string, string | number>) => string,
  onCitationClick?: (citationId: number) => void
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child !== 'string') return child;
    const clean = child.replace(/\u200B/g, '');
    const parts = clean.split(/(\[\d+\])/g);
    if (parts.length === 1) return clean;
    return parts.map((part, idx) => {
      if (/^\[\d+\]$/.test(part)) {
        const id = Number(part.slice(1, -1));
        return (
          <button
            key={idx}
            type="button"
            onClick={() => onCitationClick?.(id)}
            className="font-mono-tech inline-flex items-center justify-center mx-0.5 px-1.5 py-0.2 text-[11px] font-medium rounded bg-[var(--accent-rag-soft)] text-[var(--accent-rag)] hover:opacity-80 transition cursor-pointer align-baseline"
            title={tf('查看知识库引用 [{id}]', 'Inspect citation [{id}]', { id })}
          >
            {part}
          </button>
        );
      }
      return part;
    });
  });
}

const PUNCT_OR_SYMBOL_RE = /[\p{P}\p{S}]/u;
const CODE_FENCE_SPLIT_RE = /(^[ \t]*```[\s\S]*?^[ \t]*```|^[ \t]*~~~[\s\S]*?^[ \t]*~~~)/gm;

/**
 * Converts LaTeX `\[ ... \]` (display math) and `\( ... \)` (inline math) into
 * `$$ ... $$` and `$ ... $` so `remark-math` + `rehype-katex` renders standard
 * OpenAI/Anthropic/Kimi/DeepSeek math output cleanly while leaving fenced code
 * blocks and inline backtick spans untouched.
 */
export function normalizeLatexDelimiters(raw: string): string {
  if (!raw || (!raw.includes('\\[') && !raw.includes('\\('))) return raw;

  return raw
    .split(CODE_FENCE_SPLIT_RE)
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment;

      const inlineCodes: string[] = [];
      const masked = segment.replace(/(`+)(?!`)(?:(?!\1)[^\n])+\1/g, (match) => {
        const token = `\uE002CODE${inlineCodes.length}\uE003`;
        inlineCodes.push(match);
        return token;
      });

      // Display math: \[ ... \] (single-line or multi-line) -> fenced $$ block
      let converted = masked.replace(/\\\[([\s\S]*?)\\\]/g, (_full, inner: string) => {
        const trimmed = inner.trim();
        if (!trimmed) return _full;
        return `\n$$\n${trimmed}\n$$\n`;
      });

      // Inline math: \( ... \) (does not span blank paragraph breaks) -> $...$
      converted = converted.replace(/\\\(((?:(?!\n\s*\n)[\s\S])+?)\\\)/g, (_full, inner: string) => {
        const trimmed = inner.trim();
        if (!trimmed) return _full;
        return `$${trimmed}$`;
      });

      return converted.replace(/\uE002CODE(\d+)\uE003/g, (_, n: string) => inlineCodes[Number(n)] ?? '');
    })
    .join('');
}

/**
 * Fixes CommonMark CJK punctuation flanking failures for `**...**` bold spans
 * (e.g. `版本。**只改 ARR 主文档。**我先核对` or `关于**“重点”**说明`) while keeping
 * fenced code blocks, inline code spans, and math formulas completely untouched.
 */
export function fixCjkBoldMarkdown(raw: string): string {
  if (!raw || !raw.includes('**')) return raw;

  return raw
    .split(CODE_FENCE_SPLIT_RE)
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment;

      // Temporarily mask inline code spans & math spans so `**` inside code/LaTeX is never altered
      const protectedSpans: string[] = [];
      const maskToken = (match: string) => {
        const token = `\uE000SPAN${protectedSpans.length}\uE001`;
        protectedSpans.push(match);
        return token;
      };
      const masked = segment
        .replace(/(`+)(?!`)(?:(?!\1)[^\n])+\1/g, maskToken)
        .replace(/\$\$[\s\S]*?\$\$/g, maskToken)
        .replace(/(?<!\\)\$(?!\$)([^\n$]+?)(?<!\\)\$/g, maskToken);

      const isPunct = (ch: string) => Boolean(ch) && PUNCT_OR_SYMBOL_RE.test(ch);
      const isWsOrEmpty = (ch: string) => !ch || /\s/.test(ch);

      const fixed = masked.replace(
        /(?<!\*)\*\*(?!\*)([^\n]+?)(?<!\*)\*\*(?!\*)/g,
        (full, inner: string, offset: number, source: string) => {
          if (!inner || /^\s|\s$/.test(inner) || inner.includes('**')) return full;
          const prev = offset > 0 ? source[offset - 1]! : '';
          const next = offset + full.length < source.length ? source[offset + full.length]! : '';
          const firstReal = inner.startsWith('\uE000SPAN') ? '`' : inner[0]!;
          const lastReal = inner.endsWith('\uE001') ? '`' : inner[inner.length - 1]!;

          let out = inner;
          if (isPunct(firstReal) && !isWsOrEmpty(prev) && !isPunct(prev)) {
            out = `\u200B${out}`;
          }
          if (isPunct(lastReal) && !isWsOrEmpty(next) && !isPunct(next)) {
            out = `${out}\u200B`;
          }
          return `**${out}**`;
        }
      );

      return fixed.replace(/\uE000SPAN(\d+)\uE001/g, (_, n: string) => protectedSpans[Number(n)] ?? '');
    })
    .join('');
}

/**
 * Prevents markdown flicker mid-stream when an opening triple-backtick code fence
 * has not yet received its closing delimiter, normalizes LaTeX delimiters, and
 * fixes CJK bold flanking.
 */
function normalizeStreamingMarkdown(raw: string, streaming?: boolean): string {
  let out = raw;
  if (streaming) {
    const fenceMatches = out.match(/```/g);
    if (fenceMatches && fenceMatches.length % 2 === 1) {
      out = `${out}\n\`\`\``;
    }
  }
  return fixCjkBoldMarkdown(normalizeLatexDelimiters(out));
}

function extractTextFromChildren(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromChildren).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractTextFromChildren(node.props.children);
  }
  return '';
}

interface MarkdownRenderCtxValue {
  streaming: boolean;
  onCitationClickRef: React.MutableRefObject<((citationId: number) => void) | undefined>;
}

const MarkdownRenderContext = createContext<MarkdownRenderCtxValue>({
  streaming: false,
  onCitationClickRef: { current: undefined },
});

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS: React.ComponentProps<typeof ReactMarkdown>['rehypePlugins'] = [
  [rehypeKatex, { throwOnError: false, strict: 'ignore' }],
];

const CitationParagraph: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { tf } = useI18n();
  const { onCitationClickRef } = useContext(MarkdownRenderContext);
  return <p>{renderWithCitations(children, tf, (id) => onCitationClickRef.current?.(id))}</p>;
};

const CitationListItem: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { tf } = useI18n();
  const { onCitationClickRef } = useContext(MarkdownRenderContext);
  return <li>{renderWithCitations(children, tf, (id) => onCitationClickRef.current?.(id))}</li>;
};

const CitationTableCell: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { tf } = useI18n();
  const { onCitationClickRef } = useContext(MarkdownRenderContext);
  return <td>{renderWithCitations(children, tf, (id) => onCitationClickRef.current?.(id))}</td>;
};

const CitationTableHeader: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { tf } = useI18n();
  const { onCitationClickRef } = useContext(MarkdownRenderContext);
  return <th>{renderWithCitations(children, tf, (id) => onCitationClickRef.current?.(id))}</th>;
};

const CitationStrong: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { tf } = useI18n();
  const { onCitationClickRef } = useContext(MarkdownRenderContext);
  return (
    <strong>
      {renderWithCitations(stripZeroWidth(children), tf, (id) => onCitationClickRef.current?.(id))}
    </strong>
  );
};

const MermaidAwarePre: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const { streaming } = useContext(MarkdownRenderContext);
  const onlyChild = React.Children.toArray(children)[0];
  if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(onlyChild)) {
    const cls = onlyChild.props.className || '';
    if (/\blanguage-mermaid\b/i.test(cls)) {
      const diagramCode = extractTextFromChildren(onlyChild.props.children).replace(/\n$/, '');
      return <MermaidBlock code={diagramCode} streaming={streaming} />;
    }
  }
  return <pre>{children}</pre>;
};

const MarkdownTable: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <div className="md-table-wrap">
    <table>{children}</table>
  </div>
);

const MarkdownLink: React.FC<{ href?: string; children?: React.ReactNode }> = ({ href, children }) => (
  <a href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
);

/**
 * Module-level constant component map so ReactMarkdown NEVER sees changing component
 * function identities across parent re-renders or streaming ticks (prevents MermaidBlock
 * unmount/remount flicker between diagram SVG and source code).
 */
const MARKDOWN_COMPONENTS: Components = {
  p: CitationParagraph,
  li: CitationListItem,
  td: CitationTableCell,
  th: CitationTableHeader,
  strong: CitationStrong,
  blockquote: ({ children }) => <blockquote>{children}</blockquote>,
  pre: MermaidAwarePre,
  table: MarkdownTable,
  a: MarkdownLink,
};

const MarkdownViewInner: React.FC<{
  text: string;
  streaming: boolean;
  onCitationClickRef: React.MutableRefObject<((citationId: number) => void) | undefined>;
}> = React.memo(({ text, streaming, onCitationClickRef }) => {
  const normalized = useMemo(() => normalizeStreamingMarkdown(text, streaming), [text, streaming]);
  const ctxValue = useMemo(
    () => ({ streaming, onCitationClickRef }),
    [streaming, onCitationClickRef]
  );

  return (
    <MarkdownRenderContext.Provider value={ctxValue}>
      <div className="md-prose">
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          components={MARKDOWN_COMPONENTS}
        >
          {normalized}
        </ReactMarkdown>
        {streaming && <span className="streaming-cursor" aria-hidden="true" />}
      </div>
    </MarkdownRenderContext.Provider>
  );
});

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  text,
  streaming = false,
  onCitationClick,
}) => {
  const onCitationClickRef = useRef(onCitationClick);
  onCitationClickRef.current = onCitationClick;
  return (
    <MarkdownViewInner
      text={text}
      streaming={streaming}
      onCitationClickRef={onCitationClickRef}
    />
  );
};

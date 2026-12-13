import React, { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useI18n } from '../lib/i18n';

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

/**
 * Fixes CommonMark CJK punctuation flanking failures for `**...**` bold spans
 * (e.g. `版本。**只改 ARR 主文档。**我先核对` or `关于**“重点”**说明`) while keeping
 * fenced code blocks and inline code spans completely untouched.
 */
export function fixCjkBoldMarkdown(raw: string): string {
  if (!raw || !raw.includes('**')) return raw;

  const fenceRe = /(^[ \t]*```[\s\S]*?^[ \t]*```|^[ \t]*~~~[\s\S]*?^[ \t]*~~~)/gm;
  return raw
    .split(fenceRe)
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment;

      // Temporarily mask inline code spans so bold wrapping `code` still matches cleanly
      const inlineCodes: string[] = [];
      const masked = segment.replace(/(`+)(?!`)(?:(?!\1)[^\n])+\1/g, (match) => {
        const token = `\uE000CODE${inlineCodes.length}\uE001`;
        inlineCodes.push(match);
        return token;
      });

      const isPunct = (ch: string) => Boolean(ch) && PUNCT_OR_SYMBOL_RE.test(ch);
      const isWsOrEmpty = (ch: string) => !ch || /\s/.test(ch);

      const fixed = masked.replace(
        /(?<!\*)\*\*(?!\*)([^\n]+?)(?<!\*)\*\*(?!\*)/g,
        (full, inner: string, offset: number, source: string) => {
          if (!inner || /^\s|\s$/.test(inner) || inner.includes('**')) return full;
          const prev = offset > 0 ? source[offset - 1]! : '';
          const next = offset + full.length < source.length ? source[offset + full.length]! : '';
          const firstReal = inner.startsWith('\uE000CODE') ? '`' : inner[0]!;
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

      return fixed.replace(/\uE000CODE(\d+)\uE001/g, (_, n: string) => inlineCodes[Number(n)] ?? '');
    })
    .join('');
}

/**
 * Prevents markdown flicker mid-stream when an opening triple-backtick code fence
 * has not yet received its closing delimiter.
 */
function normalizeStreamingMarkdown(raw: string, streaming?: boolean): string {
  let out = raw;
  if (streaming) {
    const fenceMatches = out.match(/```/g);
    if (fenceMatches && fenceMatches.length % 2 === 1) {
      out = `${out}\n\`\`\``;
    }
  }
  return fixCjkBoldMarkdown(out);
}

export const MarkdownView: React.FC<MarkdownViewProps> = React.memo(
  ({ text, streaming = false, onCitationClick }) => {
    const { tf } = useI18n();
    const normalized = useMemo(() => normalizeStreamingMarkdown(text, streaming), [text, streaming]);

    const components: Components = useMemo(
      () => ({
        p: ({ children }) => <p>{renderWithCitations(children, tf, onCitationClick)}</p>,
        li: ({ children }) => <li>{renderWithCitations(children, tf, onCitationClick)}</li>,
        td: ({ children }) => <td>{renderWithCitations(children, tf, onCitationClick)}</td>,
        th: ({ children }) => <th>{renderWithCitations(children, tf, onCitationClick)}</th>,
        strong: ({ children }) => <strong>{renderWithCitations(stripZeroWidth(children), tf, onCitationClick)}</strong>,
        blockquote: ({ children }) => <blockquote>{children}</blockquote>,
        table: ({ children }) => (
          <div className="md-table-wrap">
            <table>{children}</table>
          </div>
        ),
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        ),
      }),
      [tf, onCitationClick]
    );

    return (
      <div className="md-prose">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
          {normalized}
        </ReactMarkdown>
        {streaming && <span className="streaming-cursor" aria-hidden="true" />}
      </div>
    );
  }
);

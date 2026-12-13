import crypto from 'node:crypto';

export interface RawChunk {
  chunkIndex: number;
  headingPath: string;
  content: string;
  tokenCount: number;
  lineStart: number;
  lineEnd: number;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Blend word and CJK-aware char count for reliable cross-language token estimation
  const cjkChars = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const nonCjk = text.replace(/[\u4e00-\u9fff]/g, '');
  const approxAsciiTokens = Math.ceil(nonCjk.length / 3.8);
  return Math.max(1, approxAsciiTokens + Math.ceil(cjkChars * 1.4));
}

export function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Structure-aware Markdown / code / prose chunker.
 * Preserves heading breadcrumb paths and exact 1-based line spans for provenance.
 */
export function chunkDocument(
  content: string,
  options: { maxTokens?: number; overlapLines?: number } = {}
): RawChunk[] {
  const maxTokens = options.maxTokens ?? 260;
  const overlapLines = options.overlapLines ?? 2;
  const lines = content.replace(/\r\n/g, '\n').split('\n');

  const headingStack: Array<{ level: number; text: string }> = [];
  const sections: Array<{ headingPath: string; startLine: number; lines: string[] }> = [];

  let currentLines: string[] = [];
  let currentStart = 1;
  let currentHeading = 'Document Root';

  const flushSection = () => {
    const joined = currentLines.join('\n').trim();
    if (joined.length > 0) {
      sections.push({
        headingPath: currentHeading,
        startLine: currentStart,
        lines: [...currentLines],
      });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      flushSection();
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      while (headingStack.length > 0 && (headingStack[headingStack.length - 1]?.level ?? 0) >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
      currentHeading = headingStack.map((h) => h.text).join(' > ');
      currentStart = i + 1;
      currentLines = [line];
    } else {
      currentLines.push(line);
    }
  }
  flushSection();

  const chunks: RawChunk[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    let buffer: string[] = [];
    let bufferStartLine = section.startLine;

    for (let i = 0; i < section.lines.length; i++) {
      const line = section.lines[i] ?? '';
      const candidate = [...buffer, line].join('\n');
      if (buffer.length > 0 && estimateTokens(candidate) > maxTokens) {
        const text = buffer.join('\n').trim();
        if (text) {
          chunks.push({
            chunkIndex: chunkIndex++,
            headingPath: section.headingPath,
            content: text,
            tokenCount: estimateTokens(text),
            lineStart: bufferStartLine,
            lineEnd: section.startLine + i - 1,
          });
        }
        const overlapStart = Math.max(0, buffer.length - overlapLines);
        buffer = buffer.slice(overlapStart);
        bufferStartLine = section.startLine + i - buffer.length;
      }
      buffer.push(line);
    }

    const tail = buffer.join('\n').trim();
    if (tail) {
      chunks.push({
        chunkIndex: chunkIndex++,
        headingPath: section.headingPath,
        content: tail,
        tokenCount: estimateTokens(tail),
        lineStart: bufferStartLine,
        lineEnd: section.startLine + section.lines.length - 1,
      });
    }
  }

  return chunks;
}

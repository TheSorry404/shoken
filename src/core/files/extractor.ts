import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { extractText } from 'unpdf';

export type ExtractedFileCategory =
  | 'pdf'
  | 'office'
  | 'image'
  | 'notebook'
  | 'archive'
  | 'text'
  | 'binary';

export interface ExtractedFileResult {
  filename: string;
  mimeType: string;
  category: ExtractedFileCategory;
  sizeBytes: number;
  sha256: string;
  extractedText: string;
  indexableText: boolean;
  summaryNote: string;
  pageCount?: number;
  sheetCount?: number;
  slideCount?: number;
  width?: number;
  height?: number;
  isVisionImage?: boolean;
  savedFilePath?: string;
}

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_UNCOMPRESSED_BYTES = 24 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_CHARS = 600_000;

interface ZipEntryRecord {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function parseZipDirectory(buf: Buffer): ZipEntryRecord[] {
  // Locate End of Central Directory record (0x06054b50) scanning backwards (up to 65 KB comment)
  const minOffset = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return [];

  const totalEntries = Math.min(buf.readUInt16LE(eocdOffset + 10), MAX_ZIP_ENTRIES);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset >= buf.length) return [];

  const entries: ZipEntryRecord[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries && cursor + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break;
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buf.length) break;
    const name = buf.subarray(cursor + 46, nameEnd).toString('utf8');
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nameEnd + extraLen + commentLen;
  }
  return entries;
}

function readZipEntryBuffer(buf: Buffer, entry: ZipEntryRecord): Buffer | null {
  if (entry.uncompressedSize > MAX_ZIP_UNCOMPRESSED_BYTES) return null;
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) return null;

  const compressed = buf.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) {
    return compressed;
  }
  if (entry.compressionMethod === 8) {
    try {
      return zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_UNCOMPRESSED_BYTES });
    } catch {
      return null;
    }
  }
  return null;
}

function extractDocxFromZip(buf: Buffer, entries: ZipEntryRecord[]): string {
  const xmlFiles = entries
    .filter((e) => /^word\/(document|header\d+|footer\d+|footnotes)\.xml$/i.test(e.name))
    .sort((a, b) => (a.name === 'word/document.xml' ? -1 : b.name === 'word/document.xml' ? 1 : a.name.localeCompare(b.name)));

  const sections: string[] = [];
  for (const ent of xmlFiles) {
    const raw = readZipEntryBuffer(buf, ent);
    if (!raw) continue;
    const xml = raw.toString('utf8');
    const paragraphs = xml.split(/<\/w:p>/i);
    const lines: string[] = [];
    for (const p of paragraphs) {
      const texts: string[] = [];
      for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/gi)) {
        if (m[0].toLowerCase().startsWith('<w:tab')) texts.push('\t');
        else if (m[0].toLowerCase().startsWith('<w:br')) texts.push('\n');
        else if (m[1]) texts.push(decodeXmlEntities(m[1]));
      }
      const line = texts.join('').trim();
      if (line) lines.push(line);
    }
    if (lines.length > 0) sections.push(lines.join('\n'));
  }
  return sections.join('\n\n').slice(0, MAX_EXTRACTED_TEXT_CHARS);
}

function extractPptxFromZip(buf: Buffer, entries: ZipEntryRecord[]): { text: string; slideCount: number } {
  const slides = entries
    .filter((e) => /^ppt\/slides\/slide(\d+)\.xml$/i.test(e.name))
    .sort((a, b) => {
      const na = Number(/slide(\d+)\.xml$/i.exec(a.name)?.[1] ?? 0);
      const nb = Number(/slide(\d+)\.xml$/i.exec(b.name)?.[1] ?? 0);
      return na - nb;
    });

  const blocks: string[] = [];
  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i]!;
    const raw = readZipEntryBuffer(buf, slide);
    if (!raw) continue;
    const xml = raw.toString('utf8');
    const paras = xml.split(/<\/a:p>/i);
    const lines: string[] = [];
    for (const p of paras) {
      const pieces = Array.from(p.matchAll(/<a:t>([\s\S]*?)<\/a:t>/gi), (m) =>
        decodeXmlEntities(m[1] ?? '')
      );
      const line = pieces.join('').trim();
      if (line) lines.push(line);
    }
    if (lines.length > 0) {
      blocks.push(`## Slide ${i + 1}\n${lines.join('\n')}`);
    }
  }
  return {
    text: blocks.join('\n\n').slice(0, MAX_EXTRACTED_TEXT_CHARS),
    slideCount: slides.length,
  };
}

function extractXlsxFromZip(buf: Buffer, entries: ZipEntryRecord[]): { text: string; sheetCount: number } {
  const sharedStrings: string[] = [];
  const ssEntry = entries.find((e) => e.name.toLowerCase() === 'xl/sharedstrings.xml');
  if (ssEntry) {
    const raw = readZipEntryBuffer(buf, ssEntry);
    if (raw) {
      const xml = raw.toString('utf8');
      for (const si of xml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/gi)) {
        const parts = Array.from(si[1]!.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi), (m) =>
          decodeXmlEntities(m[1] ?? '')
        );
        sharedStrings.push(parts.join(''));
      }
    }
  }

  const sheets = entries
    .filter((e) => /^xl\/worksheets\/sheet(\d+)\.xml$/i.test(e.name))
    .sort((a, b) => {
      const na = Number(/sheet(\d+)\.xml$/i.exec(a.name)?.[1] ?? 0);
      const nb = Number(/sheet(\d+)\.xml$/i.exec(b.name)?.[1] ?? 0);
      return na - nb;
    });

  const blocks: string[] = [];
  for (let idx = 0; idx < sheets.length; idx++) {
    const raw = readZipEntryBuffer(buf, sheets[idx]!);
    if (!raw) continue;
    const xml = raw.toString('utf8');
    const rowLines: string[] = [];
    let rowCount = 0;

    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
      if (rowCount >= 1200) {
        rowLines.push('... (additional rows truncated)');
        break;
      }
      const cells: string[] = [];
      for (const cMatch of rowMatch[1]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
        const attrs = cMatch[1] ?? '';
        const body = cMatch[2] ?? '';
        const typeMatch = /\bt="([^"]+)"/.exec(attrs);
        const cellType = typeMatch?.[1] ?? '';
        if (cellType === 'inlineStr') {
          const t = Array.from(body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi), (m) =>
            decodeXmlEntities(m[1] ?? '')
          ).join('');
          cells.push(t.replace(/[\r\n\t]+/g, ' ').trim());
        } else {
          const vMatch = /<v>([\s\S]*?)<\/v>/i.exec(body);
          const rawVal = vMatch ? decodeXmlEntities(vMatch[1] ?? '').trim() : '';
          if (cellType === 's') {
            const strIdx = Number(rawVal);
            cells.push((sharedStrings[strIdx] ?? rawVal).replace(/[\r\n\t]+/g, ' ').trim());
          } else {
            cells.push(rawVal);
          }
        }
      }
      if (cells.some(Boolean)) {
        rowLines.push(cells.join('\t'));
        rowCount += 1;
      }
    }

    if (rowLines.length > 0) {
      blocks.push(`## Sheet ${idx + 1}\n${rowLines.join('\n')}`);
    }
  }

  return {
    text: blocks.join('\n\n').slice(0, MAX_EXTRACTED_TEXT_CHARS),
    sheetCount: sheets.length,
  };
}

function extractOdfOrEpubFromZip(buf: Buffer, entries: ZipEntryRecord[]): string {
  const targets = entries
    .filter((e) => /(?:^content\.xml$|\.(?:xhtml|html|htm)$)/i.test(e.name))
    .slice(0, 60);
  const parts: string[] = [];
  for (const ent of targets) {
    const raw = readZipEntryBuffer(buf, ent);
    if (!raw) continue;
    const stripped = decodeXmlEntities(
      raw
        .toString('utf8')
        .replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, ' ')
        .replace(/<\/(?:p|div|h[1-6]|li|tr|br|text:p|text:h)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    );
    if (stripped) parts.push(stripped);
  }
  return parts.join('\n\n').slice(0, MAX_EXTRACTED_TEXT_CHARS);
}

function detectImageDimensions(buf: Buffer, mimeType: string): { width?: number; height?: number } {
  try {
    // PNG: signature 89 50 4E 47, IHDR width/height at offset 16..24
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    // GIF: GIF87a / GIF89a, width/height LE at offset 6..10
    if (buf.length >= 10 && buf.subarray(0, 3).toString('ascii') === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    // WebP: RIFF....WEBP
    if (buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = buf.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X' && buf.length >= 30) {
        const w = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
        const h = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
    }
    // JPEG: scan SOF0..SOF3 markers
    if ((mimeType === 'image/jpeg' || (buf[0] === 0xff && buf[1] === 0xd8)) && buf.length >= 12) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) break;
        const marker = buf[i + 1]!;
        if (marker === 0xd9 || marker === 0xda) break;
        const segLen = buf.readUInt16BE(i + 2);
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb)
        ) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
  } catch {
    // Ignore malformed image header
  }
  return {};
}

function detectBinaryMagicLabel(buf: Buffer, ext: string): string {
  if (buf.length >= 4) {
    const h4 = buf.subarray(0, 4);
    if (h4.toString('ascii') === '%PDF') return 'PDF document';
    if (h4[0] === 0x50 && h4[1] === 0x4b && h4[2] === 0x03 && h4[3] === 0x04) return 'ZIP archive';
    if (h4[0] === 0x1f && h4[1] === 0x8b) return 'GZIP compressed archive';
    if (h4.toString('ascii') === 'PAR1') return 'Apache Parquet dataset';
    if (h4[0] === 0x93 && buf.subarray(1, 6).toString('ascii') === 'NUMPY') return 'NumPy array (.npy)';
    if (buf.subarray(0, 15).toString('ascii') === 'SQLite format 3') return 'SQLite database';
    if (h4.toString('ascii') === '\x00asm') return 'WebAssembly module';
    if (h4[0] === 0x7f && h4.subarray(1, 4).toString('ascii') === 'ELF') return 'ELF binary';
    if (h4[0] === 0x4d && h4[1] === 0x5a) return 'Windows PE executable/DLL';
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'MP4/MOV video container';
    if (h4.subarray(0, 3).toString('ascii') === 'ID3') return 'MP3 audio';
    if (h4.toString('ascii') === 'RIFF' && buf.length >= 12 && buf.subarray(8, 12).toString('ascii') === 'WAVE') {
      return 'WAV audio';
    }
  }
  return ext ? `${ext.slice(1).toUpperCase()} binary file` : 'Binary file';
}

function looksLikeTextBuffer(buf: Buffer): boolean {
  if (buf.length === 0) return true;
  // UTF-16 BOM
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    return true;
  }
  const sampleLen = Math.min(buf.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i]!;
    if (b === 0) return false; // NUL byte -> binary
    if (b < 7 || (b > 13 && b < 32 && b !== 27)) suspicious += 1;
  }
  return suspicious / sampleLen < 0.04;
}

function decodeTextBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  return buf.toString('utf8');
}

function inferMimeType(filename: string, provided?: string): string {
  if (provided && provided !== 'application/octet-stream') return provided;
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.md': 'text/markdown',
    '.markdown': 'text/markdown',
    '.txt': 'text/plain',
    '.tex': 'application/x-tex',
    '.bib': 'application/x-bibtex',
    '.json': 'application/json',
    '.ipynb': 'application/x-ipynb+json',
    '.csv': 'text/csv',
    '.tsv': 'text/tab-separated-values',
    '.yaml': 'text/yaml',
    '.yml': 'text/yaml',
    '.html': 'text/html',
    '.htm': 'text/html',
    '.xml': 'application/xml',
    '.zip': 'application/zip',
    '.py': 'text/x-python',
    '.ts': 'text/typescript',
    '.tsx': 'text/typescript',
    '.js': 'text/javascript',
    '.jsx': 'text/javascript',
  };
  return map[ext] ?? provided ?? 'application/octet-stream';
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function extractNotebookText(rawJson: string): string {
  try {
    const nb = JSON.parse(rawJson) as {
      cells?: Array<{
        cell_type?: string;
        source?: string[] | string;
        outputs?: Array<{ text?: string[] | string; data?: Record<string, string[] | string> }>;
      }>;
    };
    if (!Array.isArray(nb.cells)) return rawJson.slice(0, MAX_EXTRACTED_TEXT_CHARS);
    const parts: string[] = [];
    nb.cells.forEach((cell, idx) => {
      const src = Array.isArray(cell.source) ? cell.source.join('') : String(cell.source ?? '');
      if (!src.trim()) return;
      if (cell.cell_type === 'markdown') {
        parts.push(src.trim());
      } else {
        parts.push(`### Code Cell ${idx + 1}\n\`\`\`python\n${src.trim()}\n\`\`\``);
        const outTexts = (cell.outputs ?? [])
          .map((o) => {
            const t = o.text ?? o.data?.['text/plain'];
            return Array.isArray(t) ? t.join('') : typeof t === 'string' ? t : '';
          })
          .filter(Boolean)
          .join('\n')
          .slice(0, 1200);
        if (outTexts.trim()) {
          parts.push(`Output:\n\`\`\`\n${outTexts.trim()}\n\`\`\``);
        }
      }
    });
    return parts.join('\n\n').slice(0, MAX_EXTRACTED_TEXT_CHARS);
  } catch {
    return rawJson.slice(0, MAX_EXTRACTED_TEXT_CHARS);
  }
}

function persistRawBinaryFile(rawFilesDir: string, filename: string, buf: Buffer): string {
  fs.mkdirSync(rawFilesDir, { recursive: true });
  const safeBase = path
    .basename(filename)
    .replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]+/g, '_')
    .slice(0, 96);
  const id = crypto.randomUUID().slice(0, 8);
  const dst = path.join(rawFilesDir, `${id}_${safeBase || 'attachment.bin'}`);
  fs.writeFileSync(dst, buf);
  return dst;
}

/**
 * Universal File Extractor:
 * Handles PDF, DOCX, PPTX, XLSX, ODF, EPUB, IPYNB, Images (PNG/JPG/WebP/GIF/SVG),
 * ZIP archives, any UTF-8/UTF-16 text/code/LaTeX file, and arbitrary binary files
 * without ever freezing or dumping raw binary bytes into RAG/LLM contexts.
 */
export async function extractUploadedFile(input: {
  filename: string;
  buffer: Buffer;
  mimeType?: string;
  rawFilesDir?: string;
}): Promise<ExtractedFileResult> {
  const filename = path.basename(input.filename || 'attachment');
  const ext = path.extname(filename).toLowerCase();
  const buf = input.buffer;
  const mimeType = inferMimeType(filename, input.mimeType);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
  const sizeBytes = buf.length;
  const isPdfMagic = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';

  // 1. PDF Document
  if (ext === '.pdf' || mimeType === 'application/pdf' || isPdfMagic) {
    const savedFilePath = input.rawFilesDir ? persistRawBinaryFile(input.rawFilesDir, filename, buf) : undefined;
    try {
      const { totalPages, text: pages } = await extractText(new Uint8Array(buf), { mergePages: false });
      const pageList = Array.isArray(pages) ? pages : [String(pages ?? '')];
      const cleanedPages = pageList
        .map((p, idx) => {
          const clean = String(p ?? '')
            .replace(/\u0000/g, '')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
          return clean ? `## Page ${idx + 1}\n${clean}` : '';
        })
        .filter(Boolean);

      const extractedText = cleanedPages.join('\n\n').slice(0, MAX_EXTRACTED_TEXT_CHARS);
      if (extractedText.trim().length > 0) {
        return {
          filename,
          mimeType: 'application/pdf',
          category: 'pdf',
          sizeBytes,
          sha256,
          extractedText,
          indexableText: true,
          pageCount: totalPages,
          savedFilePath,
          summaryNote: `PDF 文档（${totalPages} 页 · ${formatByteSize(sizeBytes)} · 已提取 ${extractedText.length.toLocaleString()} 字）`,
        };
      }
      const scannedNote = [
        `# ${filename} (Scanned / Image-Only PDF)`,
        `- Pages: ${totalPages}`,
        `- File Size: ${formatByteSize(sizeBytes)}`,
        `- SHA-256: ${sha256}`,
        ...(savedFilePath ? [`- Saved Binary Path: ${savedFilePath}`] : []),
        `- Note: No embedded text layer was found (likely scanned pages). Use an OCR tool or inspect the saved PDF file directly.`,
      ].join('\n');
      return {
        filename,
        mimeType: 'application/pdf',
        category: 'pdf',
        sizeBytes,
        sha256,
        extractedText: scannedNote,
        indexableText: false,
        pageCount: totalPages,
        savedFilePath,
        summaryNote: `扫描版 PDF（${totalPages} 页 · 无内嵌文字层 · ${formatByteSize(sizeBytes)}）`,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const fallbackText = [
        `# ${filename} (PDF extraction fallback)`,
        `- File Size: ${formatByteSize(sizeBytes)}`,
        ...(savedFilePath ? [`- Saved Binary Path: ${savedFilePath}`] : []),
        `- Parser Notice: ${errMsg}`,
      ].join('\n');
      return {
        filename,
        mimeType: 'application/pdf',
        category: 'pdf',
        sizeBytes,
        sha256,
        extractedText: fallbackText,
        indexableText: false,
        savedFilePath,
        summaryNote: `PDF 文档（${formatByteSize(sizeBytes)} · 原文件已保存，解析受限：${errMsg.slice(0, 60)}）`,
      };
    }
  }

  // 2. Images (PNG / JPEG / WebP / GIF / BMP / SVG / AVIF)
  const isImageExt = /\.(png|jpe?g|webp|gif|bmp|svg|ico|avif)$/i.test(ext);
  if (mimeType.startsWith('image/') || isImageExt) {
    const savedFilePath = input.rawFilesDir ? persistRawBinaryFile(input.rawFilesDir, filename, buf) : undefined;
    if (ext === '.svg' || mimeType === 'image/svg+xml') {
      const svgText = decodeTextBuffer(buf).slice(0, MAX_EXTRACTED_TEXT_CHARS);
      return {
        filename,
        mimeType: 'image/svg+xml',
        category: 'image',
        sizeBytes,
        sha256,
        extractedText: svgText,
        indexableText: true,
        savedFilePath,
        summaryNote: `SVG 矢量图（${formatByteSize(sizeBytes)} · 已提取源码）`,
      };
    }

    const dims = detectImageDimensions(buf, mimeType);
    const isVisionSupported =
      ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType) &&
      sizeBytes <= 4 * 1024 * 1024;
    const dimLabel = dims.width && dims.height ? `${dims.width}×${dims.height}` : 'unknown dimensions';
    const metaDoc = [
      `# Image Attachment: ${filename}`,
      `- MIME Type: ${mimeType}`,
      `- Dimensions: ${dimLabel}`,
      `- File Size: ${formatByteSize(sizeBytes)}`,
      `- SHA-256: ${sha256}`,
      ...(savedFilePath ? [`- Saved File Path: ${savedFilePath}`] : []),
      `- Vision Delivery: ${isVisionSupported ? 'Attached as multimodal image block for vision-capable models.' : 'Stored on disk (exceeds inline vision threshold or non-standard image codec).'}`,
    ].join('\n');

    return {
      filename,
      mimeType,
      category: 'image',
      sizeBytes,
      sha256,
      extractedText: metaDoc,
      indexableText: false,
      width: dims.width,
      height: dims.height,
      isVisionImage: isVisionSupported,
      savedFilePath,
      summaryNote: `图片 ${dimLabel} · ${formatByteSize(sizeBytes)}${isVisionSupported ? ' · 支持多模态识图' : ''}`,
    };
  }

  // 3. ZIP-based Office Open XML (.docx / .pptx / .xlsx), ODF (.odt/.odp/.ods), EPUB (.epub), and general .zip
  const isZipMagic = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  if (isZipMagic && /\.(docx|pptx|xlsx|odt|odp|ods|epub|zip|jar|whl)$/i.test(ext)) {
    const savedFilePath = input.rawFilesDir ? persistRawBinaryFile(input.rawFilesDir, filename, buf) : undefined;
    const entries = parseZipDirectory(buf);

    if (ext === '.docx') {
      const text = extractDocxFromZip(buf, entries);
      return {
        filename,
        mimeType,
        category: 'office',
        sizeBytes,
        sha256,
        extractedText: text || `# ${filename}\nEmpty DOCX document (${formatByteSize(sizeBytes)}).`,
        indexableText: text.length > 0,
        savedFilePath,
        summaryNote: `Word 文档（${formatByteSize(sizeBytes)} · 已提取 ${text.length.toLocaleString()} 字）`,
      };
    }
    if (ext === '.pptx') {
      const { text, slideCount } = extractPptxFromZip(buf, entries);
      return {
        filename,
        mimeType,
        category: 'office',
        sizeBytes,
        sha256,
        extractedText: text || `# ${filename}\nEmpty PPTX deck (${slideCount} slides).`,
        indexableText: text.length > 0,
        slideCount,
        savedFilePath,
        summaryNote: `PowerPoint 演示稿（${slideCount} 页 · ${formatByteSize(sizeBytes)} · 已提取 ${text.length.toLocaleString()} 字）`,
      };
    }
    if (ext === '.xlsx') {
      const { text, sheetCount } = extractXlsxFromZip(buf, entries);
      return {
        filename,
        mimeType,
        category: 'office',
        sizeBytes,
        sha256,
        extractedText: text || `# ${filename}\nEmpty XLSX workbook (${sheetCount} sheets).`,
        indexableText: text.length > 0,
        sheetCount,
        savedFilePath,
        summaryNote: `Excel 表格（${sheetCount} 个工作表 · ${formatByteSize(sizeBytes)} · 已提取 ${text.length.toLocaleString()} 字）`,
      };
    }
    if (/\.(odt|odp|ods|epub)$/i.test(ext)) {
      const text = extractOdfOrEpubFromZip(buf, entries);
      return {
        filename,
        mimeType,
        category: 'office',
        sizeBytes,
        sha256,
        extractedText: text || `# ${filename}\nEmpty document (${formatByteSize(sizeBytes)}).`,
        indexableText: text.length > 0,
        savedFilePath,
        summaryNote: `${ext.slice(1).toUpperCase()} 文档（${formatByteSize(sizeBytes)} · 已提取 ${text.length.toLocaleString()} 字）`,
      };
    }

    // General .zip / .jar / .whl archive manifest
    const listing = entries
      .slice(0, 150)
      .map((e) => `- ${e.name} (${formatByteSize(e.uncompressedSize)})`)
      .join('\n');
    const archiveText = [
      `# Archive Manifest: ${filename}`,
      `- Entries: ${entries.length}${entries.length > 150 ? ' (showing first 150)' : ''}`,
      `- Archive Size: ${formatByteSize(sizeBytes)}`,
      ...(savedFilePath ? [`- Saved File Path: ${savedFilePath}`] : []),
      ``,
      `## Files`,
      listing || '(empty archive)',
    ].join('\n');
    return {
      filename,
      mimeType,
      category: 'archive',
      sizeBytes,
      sha256,
      extractedText: archiveText,
      indexableText: true,
      savedFilePath,
      summaryNote: `压缩包（含 ${entries.length} 个条目 · ${formatByteSize(sizeBytes)}）`,
    };
  }

  // 4. Jupyter Notebook (.ipynb)
  if (ext === '.ipynb') {
    const raw = decodeTextBuffer(buf);
    const extractedText = extractNotebookText(raw);
    return {
      filename,
      mimeType,
      category: 'notebook',
      sizeBytes,
      sha256,
      extractedText,
      indexableText: extractedText.trim().length > 0,
      summaryNote: `Jupyter Notebook（${formatByteSize(sizeBytes)} · 已提取 ${extractedText.length.toLocaleString()} 字）`,
    };
  }

  // 5. Plain text, Markdown, LaTeX, Code, JSON, CSV, HTML, Logs, Configs (auto-detected!)
  if (looksLikeTextBuffer(buf)) {
    const text = decodeTextBuffer(buf).slice(0, MAX_EXTRACTED_TEXT_CHARS);
    return {
      filename,
      mimeType: mimeType === 'application/octet-stream' ? 'text/plain' : mimeType,
      category: 'text',
      sizeBytes,
      sha256,
      extractedText: text,
      indexableText: text.trim().length > 0,
      summaryNote: `文本文档（${formatByteSize(sizeBytes)} · ${text.length.toLocaleString()} 字）`,
    };
  }

  // 6. Arbitrary Binary File (save losslessly on disk; never dump raw binary bytes into RAG/LLM!)
  const savedFilePath = input.rawFilesDir ? persistRawBinaryFile(input.rawFilesDir, filename, buf) : undefined;
  const magicLabel = detectBinaryMagicLabel(buf, ext);
  const metaDoc = [
    `# Binary File Attachment: ${filename}`,
    `- Detected Format: ${magicLabel}`,
    `- MIME Type: ${mimeType}`,
    `- File Size: ${formatByteSize(sizeBytes)}`,
    `- SHA-256: ${sha256}`,
    ...(savedFilePath ? [`- Saved Local Path: ${savedFilePath}`] : []),
    `- Note: Raw binary content is preserved losslessly at the path above (not embedded as text). Use workspace/MCP tools if programmatic inspection is needed.`,
  ].join('\n');

  return {
    filename,
    mimeType,
    category: 'binary',
    sizeBytes,
    sha256,
    extractedText: metaDoc,
    indexableText: false,
    savedFilePath,
    summaryNote: `${magicLabel}（${formatByteSize(sizeBytes)} · 原文件已保存）`,
  };
}

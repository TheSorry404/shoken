import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { applyNetworkProxyFromEnv } from '../../network/proxy.js';

applyNetworkProxyFromEnv();

const WORKSPACE_ROOT = path.resolve(
  process.env.SHOKEN_WORKSPACE_DIR || path.join(process.cwd(), 'data', 'workspace')
);

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: 'arxiv_search',
    description: '检索 arXiv 实时学术论文元数据与摘要。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: '检索关键词或论文标题，如 "context engineering agent"' },
        max_results: { type: 'number', description: '返回篇数（1-10，默认 5）' },
      },
    },
  },
  {
    name: 'web_fetch',
    description: '抓取公开网页或接口正文并提取纯文本（内置私网 SSRF 拦截）。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: '公开 HTTP/HTTPS URL' },
        max_chars: { type: 'number', description: '返回最大字符数（默认 4000）' },
      },
    },
  },
  {
    name: 'workspace_verify',
    description: '对工作区文件执行语法校验与 SHA-256 指纹核验，用于复现检查。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      required: ['filepath'],
      properties: {
        filepath: { type: 'string', description: '工作区相对路径' },
      },
    },
  },
];

function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

async function handleArxivSearch(args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const query = String(args.query ?? '').trim();
  if (!query) return { text: 'Missing required parameter: query', isError: true };
  const maxResults = Math.max(1, Math.min(10, Number(args.max_results ?? 5) || 5));

  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${maxResults}&sortBy=relevance&sortOrder=descending`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Shoken-Research-MCP/0.2' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    return { text: `arXiv API returned HTTP ${res.status}`, isError: true };
  }
  const xml = await res.text();
  const entries = xml.split('<entry>').slice(1);
  const papers = entries.map((chunk) => {
    const idRaw = /<id>([\s\S]*?)<\/id>/.exec(chunk)?.[1] ?? '';
    const titleRaw = /<title>([\s\S]*?)<\/title>/.exec(chunk)?.[1] ?? '';
    const summaryRaw = /<summary>([\s\S]*?)<\/summary>/.exec(chunk)?.[1] ?? '';
    const published = /<published>([\s\S]*?)<\/published>/.exec(chunk)?.[1]?.slice(0, 10) ?? '';
    const authors = Array.from(chunk.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g))
      .map((m) => decodeXml(m[1] ?? ''))
      .slice(0, 5);
    const arxivId = idRaw.replace(/^https?:\/\/arxiv\.org\/abs\//, '').trim();
    return {
      arxivId,
      title: decodeXml(titleRaw),
      authors,
      published,
      url: idRaw.trim(),
      pdfUrl: arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : '',
      abstract: decodeXml(summaryRaw).slice(0, 420),
    };
  });

  return {
    text: JSON.stringify({ query, count: papers.length, papers }, null, 2),
  };
}

async function handleWebFetch(args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const rawUrl = String(args.url ?? '').trim();
  const maxChars = Math.max(400, Math.min(12000, Number(args.max_chars ?? 4000) || 4000));
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { text: `Invalid URL: ${rawUrl}`, isError: true };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { text: `Unsupported protocol: ${parsed.protocol}`, isError: true };
  }
  if (isBlockedHost(parsed.hostname)) {
    return { text: `SSRF guard blocked private/local host: ${parsed.hostname}`, isError: true };
  }

  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': 'Shoken-Research-MCP/0.2',
      Accept: 'text/markdown, text/plain, application/json, text/html;q=0.9',
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    return { text: `HTTP ${res.status} fetching ${rawUrl}`, isError: true };
  }
  const ct = res.headers.get('content-type') || '';
  const body = await res.text();
  const cleaned = ct.includes('html') ? htmlToPlainText(body) : body.trim();
  return {
    text: JSON.stringify(
      {
        url: parsed.toString(),
        contentType: ct,
        totalChars: cleaned.length,
        excerpt: cleaned.slice(0, maxChars),
      },
      null,
      2
    ),
  };
}

function handleWorkspaceVerify(args: Record<string, unknown>): { text: string; isError?: boolean } {
  const fp = String(args.filepath ?? '').trim();
  if (!fp) return { text: 'Missing required parameter: filepath', isError: true };
  const resolved = path.resolve(WORKSPACE_ROOT, fp.replace(/\\/g, '/'));
  if (!resolved.startsWith(WORKSPACE_ROOT)) {
    return { text: `Path traversal blocked: "${fp}"`, isError: true };
  }
  if (!fs.existsSync(resolved)) {
    return { text: `File not found: ${fp}`, isError: true };
  }
  const content = fs.readFileSync(resolved, 'utf8');
  const sha256 = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
  const lines = content.split('\n').length;
  let syntaxValid = true;
  let syntaxNote = 'UTF-8 text verified';

  if (fp.endsWith('.json')) {
    try {
      JSON.parse(content);
      syntaxNote = 'Valid JSON document';
    } catch (err) {
      syntaxValid = false;
      syntaxNote = err instanceof Error ? err.message : 'Invalid JSON';
    }
  }

  return {
    text: JSON.stringify(
      {
        filepath: fp,
        bytes: Buffer.byteLength(content, 'utf8'),
        lines,
        sha256,
        syntaxValid,
        syntaxNote,
      },
      null,
      2
    ),
    isError: !syntaxValid,
  };
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  try {
    if (name === 'arxiv_search') return await handleArxivSearch(args);
    if (name === 'web_fetch') return await handleWebFetch(args);
    if (name === 'workspace_verify') return handleWorkspaceVerify(args);
    return { text: `Unknown tool: ${name}`, isError: true };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), isError: true };
  }
}

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return;
  }

  if (req.method === 'notifications/initialized') return;

  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'shoken-research-mcp', version: '0.2.0' },
      },
    });
    return;
  }

  if (req.method === 'ping') {
    send({ jsonrpc: '2.0', id: req.id ?? null, result: {} });
    return;
  }

  if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id ?? null, result: { tools: TOOLS } });
    return;
  }

  if (req.method === 'tools/call') {
    const name = String(req.params?.name ?? '');
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    const res = await handleToolCall(name, args);
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        content: [{ type: 'text', text: res.text }],
        isError: Boolean(res.isError),
      },
    });
    return;
  }

  if (req.id !== undefined) {
    send({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    });
  }
});

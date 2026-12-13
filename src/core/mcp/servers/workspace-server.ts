import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const WORKSPACE_ROOT = path.resolve(process.env.SHOKEN_WORKSPACE_DIR || path.join(process.cwd(), 'data', 'workspace'));
fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: 'fs_list',
    description: '列出工作区目录下的文件清单。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      properties: {
        subpath: { type: 'string', description: 'Relative path inside workspace (default ".")' },
      },
    },
  },
  {
    name: 'fs_read',
    description: '读取工作区内的文本文件内容。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      required: ['filepath'],
      properties: {
        filepath: { type: 'string', description: 'Relative file path inside workspace' },
      },
    },
  },
  {
    name: 'fs_search',
    description: '在工作区全部文件中检索关键字匹配行。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Substring to search for (case-insensitive)' },
      },
    },
  },
  {
    name: 'fs_write_patch',
    description: '创建或修改工作区文件（受写入权限策略控制）。',
    annotations: { riskTier: 'write' },
    inputSchema: {
      type: 'object',
      required: ['filepath', 'content'],
      properties: {
        filepath: { type: 'string', description: 'Relative file path inside workspace' },
        content: { type: 'string', description: 'Full new file contents' },
      },
    },
  },
];

function resolveSandboxed(relPath: string): string {
  const cleaned = (relPath || '.').replace(/\\/g, '/');
  const resolved = path.resolve(WORKSPACE_ROOT, cleaned);
  if (!resolved.startsWith(WORKSPACE_ROOT)) {
    throw new Error(`Path traversal blocked: "${relPath}" escapes workspace sandbox.`);
  }
  return resolved;
}

function walkFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, acc);
    } else {
      acc.push(path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/'));
    }
  }
  return acc;
}

function handleToolCall(name: string, args: Record<string, unknown>): { text: string; isError?: boolean } {
  try {
    if (name === 'fs_list') {
      const target = resolveSandboxed(String(args.subpath ?? '.'));
      if (!fs.existsSync(target)) {
        return { text: JSON.stringify({ root: WORKSPACE_ROOT, files: [] }), isError: false };
      }
      const files = walkFiles(target);
      return { text: JSON.stringify({ workspace: WORKSPACE_ROOT, files }, null, 2) };
    }

    if (name === 'fs_read') {
      const fp = String(args.filepath ?? '');
      if (!fp) return { text: 'Missing required parameter: filepath', isError: true };
      const target = resolveSandboxed(fp);
      if (!fs.existsSync(target)) {
        return { text: `File not found: ${fp}`, isError: true };
      }
      const content = fs.readFileSync(target, 'utf8');
      return { text: JSON.stringify({ filepath: fp, bytes: Buffer.byteLength(content, 'utf8'), content }, null, 2) };
    }

    if (name === 'fs_search') {
      const q = String(args.query ?? '').toLowerCase();
      if (!q) return { text: 'Missing required parameter: query', isError: true };
      const files = walkFiles(WORKSPACE_ROOT);
      const matches: Array<{ file: string; line: number; text: string }> = [];
      for (const rel of files) {
        const full = resolveSandboxed(rel);
        const lines = fs.readFileSync(full, 'utf8').split('\n');
        lines.forEach((line, idx) => {
          if (line.toLowerCase().includes(q)) {
            matches.push({ file: rel, line: idx + 1, text: line.trim().slice(0, 180) });
          }
        });
      }
      return { text: JSON.stringify({ query: q, matchCount: matches.length, matches: matches.slice(0, 25) }, null, 2) };
    }

    if (name === 'fs_write_patch') {
      const fp = String(args.filepath ?? '');
      const content = String(args.content ?? '');
      if (!fp) return { text: 'Missing required parameter: filepath', isError: true };
      const target = resolveSandboxed(fp);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const existed = fs.existsSync(target);
      fs.writeFileSync(target, content, 'utf8');
      return {
        text: JSON.stringify(
          {
            status: existed ? 'updated' : 'created',
            filepath: fp,
            bytesWritten: Buffer.byteLength(content, 'utf8'),
          },
          null,
          2
        ),
      };
    }

    return { text: `Unknown tool: ${name}`, isError: true };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), isError: true };
  }
}

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return;
  }

  if (req.method === 'notifications/initialized') {
    return;
  }

  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'shoken-workspace-mcp', version: '0.1.0' },
      },
    });
    return;
  }

  if (req.method === 'ping') {
    send({ jsonrpc: '2.0', id: req.id ?? null, result: {} });
    return;
  }

  if (req.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: { tools: TOOLS },
    });
    return;
  }

  if (req.method === 'resources/list') {
    const files = walkFiles(WORKSPACE_ROOT);
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        resources: files.map((f) => ({
          uri: `workspace:///${f}`,
          name: f,
          mimeType: f.endsWith('.json') ? 'application/json' : 'text/plain',
        })),
      },
    });
    return;
  }

  if (req.method === 'resources/read') {
    const uri = String(req.params?.uri ?? '');
    const rel = uri.replace(/^workspace:\/\/\//, '');
    try {
      const full = resolveSandboxed(rel);
      const text = fs.readFileSync(full, 'utf8');
      send({
        jsonrpc: '2.0',
        id: req.id ?? null,
        result: { contents: [{ uri, mimeType: 'text/plain', text }] },
      });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id: req.id ?? null,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      });
    }
    return;
  }

  if (req.method === 'tools/call') {
    const name = String(req.params?.name ?? '');
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    const res = handleToolCall(name, args);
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

import path from 'node:path';
import readline from 'node:readline';
import { applyNetworkProxyFromEnv } from '../../network/proxy.js';
import { CustomToolManager } from '../../tools/custom-tools.js';

applyNetworkProxyFromEnv();

const WORKSPACE_ROOT = path.resolve(
  process.env.SHOKEN_WORKSPACE_DIR || path.join(process.cwd(), 'data', 'workspace')
);
const DATA_DIR = path.resolve(process.env.SHOKEN_DATA_DIR || path.join(process.cwd(), '.shoken'));
const manager = new CustomToolManager(DATA_DIR, WORKSPACE_ROOT);

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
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

  if (req.method === 'notifications/initialized') return;

  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'shoken-custom-tools-mcp', version: '0.1.0' },
      },
    });
    return;
  }

  if (req.method === 'ping') {
    send({ jsonrpc: '2.0', id: req.id ?? null, result: {} });
    return;
  }

  if (req.method === 'tools/list') {
    const tools = manager.listTools(false).map((t) => ({
      name: t.name,
      description: `[${t.runtime}] ${t.description}`,
      annotations: { riskTier: t.riskTier },
      inputSchema: t.inputSchema,
    }));
    send({ jsonrpc: '2.0', id: req.id ?? null, result: { tools } });
    return;
  }

  if (req.method === 'tools/call') {
    const toolName = String(req.params?.name ?? '');
    const toolArgs = (req.params?.arguments ?? {}) as Record<string, unknown>;
    void manager.executeTool(toolName, toolArgs).then((result) => {
      send({
        jsonrpc: '2.0',
        id: req.id ?? null,
        result: {
          content: [{ type: 'text', text: result.text }],
          isError: Boolean(result.isError),
        },
      });
    });
    return;
  }

  send({
    jsonrpc: '2.0',
    id: req.id ?? null,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  });
});

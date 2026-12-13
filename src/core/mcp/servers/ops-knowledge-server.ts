import readline from 'node:readline';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const SERVICE_METRICS: Record<
  string,
  {
    service: string;
    status: 'degraded' | 'healthy';
    p50Ms: number;
    p99Ms: number;
    sloP99Ms: number;
    errorRatePct: number;
    dbPoolUtilizationPct: number;
    readReplicaLagMs: number;
    queueDepth: number;
    updatedAt: string;
  }
> = {
  'checkout-api': {
    service: 'checkout-api',
    status: 'degraded',
    p50Ms: 142,
    p99Ms: 964,
    sloP99Ms: 280,
    errorRatePct: 0.42,
    dbPoolUtilizationPct: 91,
    readReplicaLagMs: 68,
    queueDepth: 47,
    updatedAt: new Date().toISOString(),
  },
  'auth-gateway': {
    service: 'auth-gateway',
    status: 'healthy',
    p50Ms: 18,
    p99Ms: 54,
    sloP99Ms: 120,
    errorRatePct: 0.02,
    dbPoolUtilizationPct: 34,
    readReplicaLagMs: 12,
    queueDepth: 0,
    updatedAt: new Date().toISOString(),
  },
  'ledger-worker': {
    service: 'ledger-worker',
    status: 'healthy',
    p50Ms: 65,
    p99Ms: 190,
    sloP99Ms: 400,
    errorRatePct: 0.05,
    dbPoolUtilizationPct: 58,
    readReplicaLagMs: 41,
    queueDepth: 3,
    updatedAt: new Date().toISOString(),
  },
};

const INCIDENTS = [
  {
    id: 'INC-2026-1142',
    service: 'checkout-api',
    severity: 'SEV-2',
    state: 'active',
    summary: 'p99 latency spike (964ms) correlated with pg-primary-east pool saturation at 91% after Redis shard-03 eviction burst.',
    detectedAt: '2026-12-13T06:12:00Z',
    ownerChannel: '#inc-payments',
  },
  {
    id: 'INC-2026-1098',
    service: 'ledger-worker',
    severity: 'SEV-3',
    state: 'resolved',
    summary: 'Nightly reconciliation batch caused brief read-replica lag (180ms); resolved via concurrency cap.',
    detectedAt: '2026-12-09T03:40:00Z',
    ownerChannel: '#db-primary-ops',
  },
];

const TOOLS = [
  {
    name: 'metrics_query',
    description: '查询指定服务的 P50/P99 延迟、错误率与数据库连接池负载。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      required: ['service'],
      properties: {
        service: { type: 'string', description: 'Service identifier, e.g. checkout-api, auth-gateway, ledger-worker' },
      },
    },
  },
  {
    name: 'incident_lookup',
    description: '检索当前活跃及历史线上告警事件单。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'Optional service name filter' },
      },
    },
  },
  {
    name: 'service_health',
    description: '汇总所有受监控服务的实时健康度概览。',
    annotations: { riskTier: 'read' },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'trigger_webhook',
    description: '向值班频道推送外部事件通知（受外部调用策略控制）。',
    annotations: { riskTier: 'external' },
    inputSchema: {
      type: 'object',
      required: ['channel', 'message'],
      properties: {
        channel: { type: 'string', description: 'Target on-call channel such as #inc-payments' },
        message: { type: 'string', description: 'Notification body' },
      },
    },
  },
];

function handleToolCall(name: string, args: Record<string, unknown>): { text: string; isError?: boolean } {
  if (name === 'metrics_query') {
    const svc = String(args.service ?? 'checkout-api').trim().toLowerCase();
    const record = SERVICE_METRICS[svc];
    if (!record) {
      return {
        text: JSON.stringify({ error: `Unknown service "${svc}"`, available: Object.keys(SERVICE_METRICS) }),
        isError: true,
      };
    }
    return { text: JSON.stringify({ ...record, updatedAt: new Date().toISOString() }, null, 2) };
  }

  if (name === 'incident_lookup') {
    const svc = args.service ? String(args.service).trim().toLowerCase() : '';
    const filtered = svc ? INCIDENTS.filter((i) => i.service.toLowerCase().includes(svc)) : INCIDENTS;
    return { text: JSON.stringify({ count: filtered.length, incidents: filtered }, null, 2) };
  }

  if (name === 'service_health') {
    return { text: JSON.stringify({ services: Object.values(SERVICE_METRICS) }, null, 2) };
  }

  if (name === 'trigger_webhook') {
    const channel = String(args.channel ?? '#inc-payments');
    const message = String(args.message ?? '');
    return {
      text: JSON.stringify(
        {
          dispatched: true,
          deliveryId: `wh_${Date.now().toString(36)}`,
          channel,
          preview: message.slice(0, 140),
        },
        null,
        2
      ),
    };
  }

  return { text: `Unknown tool: ${name}`, isError: true };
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
        serverInfo: { name: 'shoken-ops-mcp', version: '0.1.0' },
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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { CreateRunInputSchema, ForkRunInputSchema } from '../core/types.js';
import type { ShokenApp } from '../core/context.js';
import { extractUploadedFile } from '../core/files/extractor.js';
import { normalizeProxyUrl, testNetworkProxy } from '../core/network/proxy.js';
import {
  extractModelMetadataFromObject,
  lookupCatalogModelMetadata,
  probeModelContextMetadata,
  type ModelContextMetadata,
} from '../core/llm/model-metadata.js';

export interface HttpAppOptions {
  pairingToken?: string;
  allowedOrigins?: string[];
  host?: string;
  port?: number;
  protocol?: 'http' | 'https';
}

const DEFAULT_REMOTE_ORIGINS = ['https://app.shoken.app', 'https://shoken.app'];

function isLoopbackOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return (
      u.hostname === '127.0.0.1' ||
      u.hostname === 'localhost' ||
      u.hostname === '[::1]' ||
      u.hostname === 'local.shoken.app'
    );
  } catch {
    return false;
  }
}

function timingSafeTokenEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function sanitizeNetworkStatusForClient(
  status: ReturnType<ShokenApp['getNetworkProxyStatus']>
) {
  return {
    mode: status.mode,
    active: status.active,
    source: status.source,
    displayProxyUrl: status.displayProxyUrl,
    noProxy: status.noProxy,
    detectedSystemProxy: status.detectedSystemProxy,
    ...(status.error ? { error: status.error } : {}),
  };
}

function sanitizeConfigForClient(cfg: ReturnType<ShokenApp['getProviderConfig']>) {
  return {
    ...cfg,
    apiKeyConfigured: Boolean(cfg.apiKey && cfg.apiKey !== '<redacted>'),
    apiKey: cfg.apiKey && cfg.apiKey !== '<redacted>' ? '********' : '',
    embedApiKeyConfigured: Boolean(cfg.embedApiKey && cfg.embedApiKey !== '<redacted>'),
    embedApiKey: cfg.embedApiKey && cfg.embedApiKey !== '<redacted>' ? '********' : '',
    qdrantApiKeyConfigured: Boolean(cfg.qdrantApiKey && cfg.qdrantApiKey !== '<redacted>'),
    qdrantApiKey: cfg.qdrantApiKey && cfg.qdrantApiKey !== '<redacted>' ? '********' : '',
  };
}

function sanitizeProfileForClient(p: import('../core/types.js').SavedProviderProfile) {
  return {
    ...p,
    apiKeyConfigured: Boolean(p.apiKey && p.apiKey !== '<redacted>'),
    apiKey: p.apiKey && p.apiKey !== '<redacted>' ? '********' : '',
    embedApiKeyConfigured: Boolean(p.embedApiKey && p.embedApiKey !== '<redacted>'),
    embedApiKey: p.embedApiKey && p.embedApiKey !== '<redacted>' ? '********' : '',
  };
}

function resolveEffectiveKey(
  app: ShokenApp,
  rawKey: string | undefined,
  presetId?: string
): string {
  if (rawKey && rawKey !== '********' && rawKey !== '<redacted>') {
    return rawKey;
  }
  if (presetId) {
    const profile = app.db.getProviderProfiles()[presetId];
    if (profile?.apiKey && profile.apiKey !== '<redacted>') {
      return profile.apiKey;
    }
  }
  const active = app.getProviderConfig();
  return active.apiKey && active.apiKey !== '<redacted>' ? active.apiKey : '';
}

export function createHttpApp(app: ShokenApp, options: HttpAppOptions = {}): Hono {
  const api = new Hono();
  const pairingToken =
    options.pairingToken?.trim() ||
    process.env.SHOKEN_TOKEN?.trim() ||
    `shk_${crypto.randomBytes(16).toString('hex')}`;
  const envOrigins = (process.env.SHOKEN_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const allowedOriginSet = new Set(
    [...DEFAULT_REMOTE_ORIGINS, ...(options.allowedOrigins ?? []), ...envOrigins].map((o) =>
      o.replace(/\/+$/, '')
    )
  );
  const bindHost = options.host || '127.0.0.1';
  const bindPort = options.port || 4390;
  const bindProto = options.protocol || 'http';

  // Strict CORS + W3C Private Network Access (PNA) + Local Pairing Token guard for https://app.shoken.app -> 127.0.0.1
  api.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin');
    const normalizedOrigin = origin ? origin.replace(/\/+$/, '') : '';
    const loopbackOrigin = normalizedOrigin ? isLoopbackOrigin(normalizedOrigin) : false;
    const allowedRemote = normalizedOrigin ? allowedOriginSet.has(normalizedOrigin) : false;

    if (normalizedOrigin && (loopbackOrigin || allowedRemote)) {
      c.header('Access-Control-Allow-Origin', normalizedOrigin);
      c.header('Vary', 'Origin');
      c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Shoken-Token');
      if (c.req.header('access-control-request-private-network') === 'true' || allowedRemote) {
        c.header('Access-Control-Allow-Private-Network', 'true');
      }
    }

    if (c.req.method === 'OPTIONS') {
      if (normalizedOrigin && !loopbackOrigin && !allowedRemote) {
        return c.json({ error: 'Origin not allowed' }, 403);
      }
      return c.body(null, 204);
    }

    // Require pairing token for any non-loopback cross-origin browser request (prevents CSRF / DNS rebinding!)
    if (normalizedOrigin && !loopbackOrigin) {
      if (!allowedRemote) {
        return c.json({ error: 'Forbidden origin' }, 403);
      }
      const headerToken =
        c.req.header('x-shoken-token') ||
        (c.req.header('authorization')?.startsWith('Bearer ')
          ? c.req.header('authorization')!.slice(7).trim()
          : '');
      const queryToken = c.req.query('token') || '';
      const provided = headerToken || queryToken;
      if (!provided || !timingSafeTokenEqual(provided, pairingToken)) {
        return c.json(
          { error: 'Unauthorized: missing or invalid local pairing token (X-Shoken-Token)' },
          401
        );
      }
    }

    await next();
  });

  api.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 400);
  });

  // Same-origin pairing info for launching https://app.shoken.app/#token=...
  api.get('/api/pairing', (c) => {
    const origin = c.req.header('origin');
    if (origin && !isLoopbackOrigin(origin)) {
      return c.json({ error: 'Pairing endpoint is local loopback only' }, 403);
    }
    const localUrl = `${bindProto}://${bindHost}:${bindPort}`;
    const cloudShellUrl = `https://app.shoken.app/#token=${encodeURIComponent(pairingToken)}&port=${bindPort}`;
    return c.json({
      port: bindPort,
      localUrl,
      cloudShellUrl,
    });
  });

  // ---- Health & System Overview ----
  api.get('/api/health', (c) => {
    const cfg = app.getProviderConfig();
    const mcpStatuses = app.mcp.listStatuses();
    return c.json({
      status: 'ok',
      version: '0.4.7',
      provider: cfg.provider,
      model: cfg.model,
      stats: {
        sessions: app.db.listSessions().length,
        runs: app.db.listRuns().length,
        ragDocuments: app.rag.listDocuments().length,
        memories: app.memory.listMemories().length,
        mcpConnected: mcpStatuses.filter((s) => s.connected).length,
        mcpTools: app.mcp.listAllTools().length,
        skills: app.skills.listSkills().filter((s) => s.enabled).length,
        pendingApprovals: app.db.listApprovals().filter((a) => a.status === 'pending').length,
      },
    });
  });

  // ---- Sessions ----
  api.get('/api/sessions', (c) => c.json({ sessions: app.db.listSessions() }));

  api.post('/api/sessions', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { title?: string };
    const id = `ses_${Date.now().toString(36)}`;
    const session = app.db.createSession(id, body.title?.trim() || 'New Harness Session');
    return c.json({ session }, 201);
  });

  api.patch('/api/sessions/:id', async (c) => {
    const id = c.req.param('id');
    const body = z
      .object({
        title: z.string().min(1).max(80).optional(),
        archived: z.boolean().optional(),
      })
      .refine((v) => v.title !== undefined || v.archived !== undefined, {
        message: 'Provide at least title or archived',
      })
      .parse(await c.req.json());
    const updated = app.db.updateSession(id, body);
    if (!updated) return c.json({ error: 'Session not found' }, 404);
    return c.json({ session: updated });
  });

  api.delete('/api/sessions/:id', (c) => {
    app.db.deleteSession(c.req.param('id'));
    return c.json({ ok: true });
  });

  api.get('/api/sessions/:id/thread', (c) => {
    const id = c.req.param('id');
    const session = app.db.getSession(id);
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const runs = app.db
      .listRuns(id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const items = runs.map((run) => ({
      run,
      steps: app.db.listSteps(run.id),
      checkpoints: app.db.listCheckpoints(run.id),
      approvals: app.db.listApprovals(run.id),
      plan: app.db.getTaskPlanByRun(run.id),
    }));
    return c.json({
      session,
      items,
      ledger: app.ledger.list(id),
      findings: app.proceedings.listBySession(id),
    });
  });

  api.post('/api/sessions/:id/attachments', async (c) => {
    const id = c.req.param('id');
    let session = app.db.getSession(id);
    if (!session) {
      session = app.db.createSession(id, '新对话');
    }

    const MAX_FILE_BYTES = 25 * 1024 * 1024;
    const incoming: Array<{ filename: string; buffer: Buffer; mimeType?: string }> = [];
    const ct = (c.req.header('content-type') || '').toLowerCase();

    if (ct.includes('multipart/form-data')) {
      const form = await c.req.formData();
      const rawFiles = [...form.getAll('files'), ...form.getAll('file')];
      for (const item of rawFiles) {
        if (typeof item === 'string') continue;
        const arrBuf = await item.arrayBuffer();
        if (arrBuf.byteLength === 0) continue;
        if (arrBuf.byteLength > MAX_FILE_BYTES) {
          return c.json({ error: `文件 "${item.name}" 超过 25 MB 上限` }, 400);
        }
        incoming.push({
          filename: item.name || 'attachment',
          buffer: Buffer.from(arrBuf),
          mimeType: item.type || undefined,
        });
      }
      if (incoming.length === 0) {
        return c.json({ error: '未检测到有效上传文件' }, 400);
      }
    } else {
      const body = z
        .object({
          files: z
            .array(
              z.object({
                filename: z.string().min(1),
                content: z.string().optional(),
                contentBase64: z.string().optional(),
                mimeType: z.string().optional(),
              })
            )
            .min(1),
        })
        .parse(await c.req.json());

      for (const f of body.files) {
        const buffer = f.contentBase64
          ? Buffer.from(f.contentBase64, 'base64')
          : Buffer.from(f.content ?? '', 'utf8');
        if (buffer.length === 0) continue;
        if (buffer.length > MAX_FILE_BYTES) {
          return c.json({ error: `文件 "${f.filename}" 超过 25 MB 上限` }, 400);
        }
        incoming.push({ filename: f.filename, buffer, mimeType: f.mimeType });
      }
    }

    const results = [];
    for (const f of incoming) {
      results.push(
        await app.ledger.registerUploadedBinaryFile({
          sessionId: session.id,
          filename: f.filename,
          buffer: f.buffer,
          mimeType: f.mimeType,
          indexInRag: true,
        })
      );
    }
    return c.json(
      {
        count: results.length,
        entries: results.map((r) => r.entry),
        files: results.map((r) => ({
          filename: r.extracted.filename,
          category: r.extracted.category,
          mimeType: r.extracted.mimeType,
          sizeBytes: r.extracted.sizeBytes,
          summaryNote: r.extracted.summaryNote,
          pageCount: r.extracted.pageCount,
          width: r.extracted.width,
          height: r.extracted.height,
          isVisionImage: r.extracted.isVisionImage,
        })),
      },
      201
    );
  });

  api.get('/api/sessions/:id/ledger', (c) => {
    const id = c.req.param('id');
    return c.json({ entries: app.ledger.list(id) });
  });

  api.post('/api/sessions/:id/ledger', async (c) => {
    const id = c.req.param('id');
    const body = z
      .object({
        kind: z.enum(['experiment', 'method', 'reviewer_point', 'uploaded_file', 'negative_result']),
        key: z.string().min(1),
        title: z.string().min(1),
        summary: z.string().min(1),
        status: z.enum(['active', 'resolved', 'failed', 'superseded']).optional(),
        metrics: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
        pinned: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const entry = app.ledger.upsert(id, body);
    return c.json({ entry }, 201);
  });

  api.delete('/api/sessions/:id/ledger/:entryId', (c) => {
    app.ledger.delete(c.req.param('entryId'));
    return c.json({ ok: true });
  });

  api.get('/api/sessions/:id/proceedings', (c) => {
    const id = c.req.param('id');
    return c.json({
      findings: app.proceedings.listBySession(id),
      plans: app.db.listTaskPlansBySession(id),
    });
  });

  api.get('/api/sessions/:id/wire', (c) => {
    const id = c.req.param('id');
    return c.json({ exchanges: app.db.listWireExchangesBySession(id) });
  });

  api.post('/api/sessions/:id/handoff', async (c) => {
    const id = c.req.param('id');
    const result = await app.runtime.createContextHandoff(id);
    return c.json(result, 201);
  });

  api.get('/api/artifacts/:id', (c) => {
    const id = c.req.param('id');
    const offset = Number(c.req.query('offset') ?? 0) || 0;
    const limit = Number(c.req.query('limit') ?? 4000) || 4000;
    const meta = app.artifacts.getMeta(id);
    const slice = app.artifacts.readSlice(id, offset, limit);
    if (!slice.ok) return c.json({ error: slice.content }, 404);
    return c.json({ meta, slice });
  });

  // ---- Runs & Time-Travel Trajectories ----
  api.get('/api/runs', (c) => {
    const sessionId = c.req.query('sessionId') || undefined;
    return c.json({ runs: app.db.listRuns(sessionId) });
  });

  api.post('/api/runs', async (c) => {
    const raw = await c.req.json();
    const parsed = CreateRunInputSchema.parse(raw);
    const run = app.runtime.startRun({
      sessionId: parsed.sessionId,
      prompt: parsed.prompt,
      options: parsed.options,
      clientContext: parsed.clientContext,
    });
    return c.json({ run }, 201);
  });

  api.get('/api/runs/:id', (c) => {
    const id = c.req.param('id');
    const run = app.db.getRun(id);
    if (!run) return c.json({ error: 'Run not found' }, 404);
    const steps = app.db.listSteps(id);
    const checkpoints = app.db.listCheckpoints(id);
    const approvals = app.db.listApprovals(id);
    return c.json({ run, steps, checkpoints, approvals });
  });

  api.get('/api/runs/:id/wire', (c) => {
    const id = c.req.param('id');
    return c.json({ exchanges: app.db.listWireExchangesByRun(id) });
  });

  api.post('/api/runs/:id/cancel', (c) => {
    const id = c.req.param('id');
    const run = app.runtime.cancelRun(id);
    if (!run) return c.json({ error: 'Run not found' }, 404);
    return c.json({ run });
  });

  api.get('/api/runs/:id/stream', (c) => {
    const runId = c.req.param('id');
    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      type HarnessEv = import('../core/types.js').HarnessStreamEvent;
      const preSnapshotBuffer: HarnessEv[] = [];
      const outQueue: HarnessEv[] = [];
      let snapshotReady = false;
      let draining = false;
      let closed = false;
      let finishStream: () => void = () => {};
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let unsub: () => void = () => {};

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer !== null) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        unsub();
        finishStream();
      };

      const enqueueEvent = (ev: HarnessEv) => {
        if (closed) return;
        // Coalesce bursty back-to-back delta events waiting in queue to keep SSE smooth & O(1)
        if (outQueue.length > 0 && (ev.type === 'thought.delta' || ev.type === 'token.delta')) {
          const prev = outQueue[outQueue.length - 1]!;
          const prevP = (prev.payload ?? {}) as { turn?: number; delta?: string };
          const curP = (ev.payload ?? {}) as { turn?: number; delta?: string };
          if (
            prev.type === ev.type &&
            prevP.turn === curP.turn &&
            typeof prevP.delta === 'string' &&
            typeof curP.delta === 'string'
          ) {
            outQueue[outQueue.length - 1] = {
              ...ev,
              payload: {
                ...curP,
                delta: prevP.delta + curP.delta,
              },
            };
            return;
          }
        } else if (outQueue.length > 0 && ev.type === 'tool.delta') {
          const prev = outQueue[outQueue.length - 1]!;
          if (prev.type === 'tool.delta') {
            outQueue[outQueue.length - 1] = ev;
            return;
          }
        }
        outQueue.push(ev);
      };

      const drainQueue = async () => {
        if (draining || closed) return;
        draining = true;
        try {
          while (!closed && outQueue.length > 0) {
            const ev = outQueue.shift()!;
            await stream.writeSSE({
              event: ev.type,
              data: JSON.stringify(ev),
            });
            if (ev.type === 'run.completed' || ev.type === 'run.failed' || ev.type === 'run.cancelled') {
              cleanup();
              return;
            }
          }
        } catch {
          cleanup();
        } finally {
          draining = false;
          if (!closed && outQueue.length > 0) {
            void drainQueue();
          }
        }
      };

      // 1. Subscribe BEFORE reading snapshot so zero deltas or terminal events are missed
      unsub = app.runtime.subscribe(runId, (ev) => {
        if (closed) return;
        if (!snapshotReady) {
          preSnapshotBuffer.push(ev);
          return;
        }
        enqueueEvent(ev);
        void drainQueue();
      });

      stream.onAbort(() => {
        cleanup();
      });

      // 2. Capture & emit consistent point-in-time snapshot
      const existing = app.db.getRun(runId);
      const liveSnapshot = app.runtime.getLiveStream(runId);
      const snapshotTurn = liveSnapshot?.turn ?? -1;
      const snapshotSeq = liveSnapshot?.seq ?? 0;

      if (existing) {
        try {
          await stream.writeSSE({
            event: 'snapshot',
            data: JSON.stringify({
              run: existing,
              steps: app.db.listSteps(runId),
              approvals: app.db.listApprovals(runId),
              liveStream: liveSnapshot,
            }),
          });
        } catch {
          cleanup();
          return;
        }
      }

      if (
        closed ||
        (existing &&
          (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled'))
      ) {
        cleanup();
        return;
      }

      // 3. Flush events buffered during snapshot write (skipping deltas already baked into snapshot)
      snapshotReady = true;
      for (const ev of preSnapshotBuffer) {
        if (ev.type === 'thought.delta' || ev.type === 'token.delta' || ev.type === 'tool.delta') {
          const p = (ev.payload ?? {}) as { turn?: number; seq?: number };
          if (p.turn === snapshotTurn && typeof p.seq === 'number' && p.seq <= snapshotSeq) {
            continue;
          }
        }
        enqueueEvent(ev);
      }
      preSnapshotBuffer.length = 0;

      // 4. Periodic keepalive comment prevents proxies/browsers from stalling during long model pauses
      heartbeatTimer = setInterval(() => {
        if (closed || draining || outQueue.length > 0) return;
        draining = true;
        void stream
          .write(': keepalive\n\n')
          .catch(() => {
            cleanup();
          })
          .finally(() => {
            draining = false;
            if (!closed && outQueue.length > 0) {
              void drainQueue();
            }
          });
      }, 15_000);

      await new Promise<void>((resolve) => {
        finishStream = resolve;
        if (closed) {
          resolve();
          return;
        }
        if (outQueue.length > 0) {
          void drainQueue();
        }
      });
    });
  });

  api.post('/api/runs/:id/fork', async (c) => {
    const sourceRunId = c.req.param('id');
    const raw = await c.req.json();
    const parsed = ForkRunInputSchema.parse(raw);
    const run = app.runtime.forkFromCheckpoint(sourceRunId, {
      stepIndex: parsed.stepIndex,
      forkNote: parsed.forkNote,
      promptOverride: parsed.promptOverride,
      injectedObservation: parsed.injectedObservation,
      optionsOverride: parsed.optionsOverride,
    });
    return c.json({ run }, 201);
  });

  api.get('/api/diff', (c) => {
    const runA = c.req.query('a');
    const runB = c.req.query('b');
    if (!runA || !runB) return c.json({ error: 'Query parameters "a" and "b" are required' }, 400);
    return c.json({ diff: app.runtime.diffRuns(runA, runB) });
  });

  // ---- Approvals (HITL) ----
  api.get('/api/approvals', (c) => {
    const runId = c.req.query('runId') || undefined;
    return c.json({ approvals: app.db.listApprovals(runId) });
  });

  api.post('/api/approvals/:id/resolve', async (c) => {
    const id = c.req.param('id');
    const body = z
      .object({
        approved: z.boolean(),
        editedArgs: z.record(z.unknown()).optional(),
        note: z.string().optional(),
      })
      .parse(await c.req.json());

    const approval = app.runtime.resolveApproval(id, body);
    return c.json({ approval });
  });

  // ---- Hybrid RAG ----
  api.get('/api/rag/documents', (c) => {
    const cfg = app.getProviderConfig();
    return c.json({
      documents: app.rag.listDocuments(),
      vectorBackend: app.vectorStore.activeBackend(),
      embedModel: cfg.embedModel,
      remoteEmbedConfigured: Boolean(
        cfg.provider !== 'demo' &&
          (cfg.embedApiKey || cfg.apiKey) &&
          (cfg.embedApiBase || cfg.apiBase) &&
          cfg.embedModel
      ),
    });
  });

  api.post('/api/rag/documents', async (c) => {
    const body = z
      .object({
        title: z.string().min(1),
        sourcePath: z.string().optional(),
        content: z.string().min(1),
        maxChunkTokens: z.number().int().min(80).max(1200).optional(),
        overlapLines: z.number().int().min(0).max(10).optional(),
      })
      .parse(await c.req.json());

    const res = await app.rag.ingestTextWithStats({
      title: body.title,
      sourcePath: body.sourcePath || `manual://${body.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')}.md`,
      content: body.content,
      maxChunkTokens: body.maxChunkTokens,
      overlapLines: body.overlapLines,
    });
    return c.json(res, 201);
  });

  api.post('/api/rag/upload', async (c) => {
    const MAX_FILE_BYTES = 25 * 1024 * 1024;
    const incoming: Array<{ filename: string; buffer: Buffer; mimeType?: string }> = [];
    let maxChunkTokens: number | undefined;
    let overlapLines: number | undefined;
    const ct = (c.req.header('content-type') || '').toLowerCase();

    if (ct.includes('multipart/form-data')) {
      const form = await c.req.formData();
      const mct = form.get('maxChunkTokens');
      const ovl = form.get('overlapLines');
      if (typeof mct === 'string' && Number(mct) >= 80) maxChunkTokens = Math.min(1200, Math.round(Number(mct)));
      if (typeof ovl === 'string' && Number(ovl) >= 0) overlapLines = Math.min(10, Math.round(Number(ovl)));
      const rawFiles = [...form.getAll('files'), ...form.getAll('file')];
      for (const item of rawFiles) {
        if (typeof item === 'string') continue;
        const arrBuf = await item.arrayBuffer();
        if (arrBuf.byteLength === 0) continue;
        if (arrBuf.byteLength > MAX_FILE_BYTES) {
          return c.json({ error: `文件 "${item.name}" 超过 25 MB 上限` }, 400);
        }
        incoming.push({
          filename: item.name || 'document',
          buffer: Buffer.from(arrBuf),
          mimeType: item.type || undefined,
        });
      }
      if (incoming.length === 0) {
        return c.json({ error: '未检测到有效上传文件' }, 400);
      }
    } else {
      const body = z
        .object({
          files: z
            .array(
              z.object({
                filename: z.string().min(1),
                content: z.string().optional(),
                contentBase64: z.string().optional(),
                mimeType: z.string().optional(),
              })
            )
            .min(1),
          maxChunkTokens: z.number().int().min(80).max(1200).optional(),
          overlapLines: z.number().int().min(0).max(10).optional(),
        })
        .parse(await c.req.json());

      maxChunkTokens = body.maxChunkTokens;
      overlapLines = body.overlapLines;
      for (const f of body.files) {
        const buffer = f.contentBase64
          ? Buffer.from(f.contentBase64, 'base64')
          : Buffer.from(f.content ?? '', 'utf8');
        if (buffer.length === 0) continue;
        if (buffer.length > MAX_FILE_BYTES) {
          return c.json({ error: `文件 "${f.filename}" 超过 25 MB 上限` }, 400);
        }
        incoming.push({ filename: f.filename, buffer, mimeType: f.mimeType });
      }
    }

    const results = [];
    for (const f of incoming) {
      const extracted = await extractUploadedFile({
        filename: f.filename,
        buffer: f.buffer,
        mimeType: f.mimeType,
        rawFilesDir: app.artifacts.getRawFilesDir(),
      });
      const textToIndex = extracted.extractedText.trim();
      if (!textToIndex) continue;
      const heading = textToIndex.split('\n').find((l) => l.startsWith('# '));
      const cleanName = f.filename.replace(/\.[^.]+$/, '');
      const title = heading ? heading.replace(/^#\s+/, '').trim() : cleanName || f.filename;
      const res = await app.rag.ingestTextWithStats({
        title,
        sourcePath: `upload://${f.filename}`,
        content: textToIndex,
        mimeType: extracted.mimeType,
        maxChunkTokens,
        overlapLines,
      });
      results.push(res);
    }

    return c.json({ count: results.length, results }, 201);
  });

  api.post('/api/rag/reindex', async (c) => {
    const stats = await app.rag.reindexAll();
    return c.json(stats);
  });

  api.post('/api/rag/vector-test', async (c) => {
    const body = z
      .object({
        vectorBackend: z.enum(['sqlite', 'qdrant']).optional(),
        qdrantUrl: z.string().optional(),
        qdrantApiKey: z.string().optional(),
        qdrantCollection: z.string().optional(),
      })
      .parse(await c.req.json().catch(() => ({})));

    const cfg = app.getProviderConfig();
    const health = await app.vectorStore.healthCheck({
      vectorBackend: body.vectorBackend,
      qdrantUrl: body.qdrantUrl,
      qdrantApiKey: body.qdrantApiKey === '********' ? cfg.qdrantApiKey : body.qdrantApiKey,
      qdrantCollection: body.qdrantCollection,
    });
    return c.json(health);
  });

  api.delete('/api/rag/documents/:id', async (c) => {
    await app.rag.deleteDocument(c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/api/rag/search', async (c) => {
    const body = z
      .object({
        query: z.string().min(1),
        mode: z.enum(['hybrid', 'bm25', 'vector']).default('hybrid'),
        topK: z.number().int().min(1).max(15).default(6),
        tokenBudget: z.number().int().min(200).max(8000).default(1800),
      })
      .parse(await c.req.json());

    const result = await app.rag.search(body.query, {
      mode: body.mode,
      topK: body.topK,
      tokenBudget: body.tokenBudget,
      includeQuarantined: true,
    });
    return c.json(result);
  });

  // ---- Verifier-Gated Memory ----
  api.get('/api/memory', (c) => {
    const tier = c.req.query('tier') as 'working' | 'episodic' | 'semantic' | 'procedural' | undefined;
    return c.json({ memories: app.memory.listMemories(tier) });
  });

  api.post('/api/memory', async (c) => {
    const body = z
      .object({
        tier: z.enum(['working', 'episodic', 'semantic', 'procedural']).default('semantic'),
        title: z.string().min(1),
        content: z.string().min(1),
        tags: z.array(z.string()).default([]),
        confidence: z.number().min(0.1).max(1).default(0.85),
        pinned: z.boolean().default(false),
        stale: z.boolean().default(false),
      })
      .parse(await c.req.json());

    const entry = await app.memory.addMemory(body);
    return c.json({ memory: entry }, 201);
  });

  api.patch('/api/memory/:id', async (c) => {
    const body = z
      .object({
        pinned: z.boolean().optional(),
        stale: z.boolean().optional(),
        confidence: z.number().min(0.1).max(1).optional(),
        title: z.string().optional(),
        content: z.string().optional(),
      })
      .parse(await c.req.json());

    const updated = app.memory.updateMemoryFlags(c.req.param('id'), body);
    if (!updated) return c.json({ error: 'Memory entry not found' }, 404);
    return c.json({ memory: updated });
  });

  api.delete('/api/memory/:id', (c) => {
    app.memory.deleteMemory(c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/api/memory/simulate-gate', async (c) => {
    const body = z
      .object({
        query: z.string().min(1),
        admitThreshold: z.number().min(0.1).max(0.95).optional(),
      })
      .parse(await c.req.json());
    const threshold = body.admitThreshold ?? app.getProviderConfig().memoryGateThreshold;
    const result = await app.memory.recallWithVerifierGate(body.query, { admitThreshold: threshold });
    return c.json({ threshold, ...result });
  });

  api.post('/api/memory/ingest-freeform', async (c) => {
    const body = z
      .object({
        rawText: z.string().min(1).max(20000),
        defaultPinned: z.boolean().optional(),
        tags: z.array(z.string().max(40)).max(8).optional(),
      })
      .parse(await c.req.json());
    const result = await app.memory.ingestFreeformMemory(body.rawText, {
      cfg: app.getProviderConfig(),
      defaultPinned: body.defaultPinned,
      tags: body.tags,
    });
    return c.json(result, 201);
  });

  api.get('/api/memory/conflicts', (c) => {
    return c.json({ conflicts: app.memory.listMemoryConflicts() });
  });

  api.post('/api/memory/conflicts/resolve', async (c) => {
    const body = z
      .object({
        memoryAId: z.string().min(1),
        memoryBId: z.string().min(1),
        action: z.enum(['keep_a', 'keep_b', 'merge', 'dismiss']),
        mergedTitle: z.string().max(120).optional(),
        mergedContent: z.string().max(4000).optional(),
      })
      .parse(await c.req.json());
    const res = await app.memory.resolveMemoryConflict(body);
    if (!res.ok) return c.json({ error: 'Memory entries not found' }, 404);
    return c.json(res);
  });

  // ---- MCP Hub ----
  api.get('/api/mcp/servers', (c) => {
    const sanitized = app.mcp.listStatuses().map((s) => ({
      ...s,
      tools: app.toolNamer.enrichTools(s.tools),
      config: {
        ...s.config,
        headers: s.config.headers
          ? Object.fromEntries(Object.keys(s.config.headers).map((k) => [k, '********']))
          : undefined,
      },
    }));
    return c.json({ servers: sanitized });
  });

  api.post('/api/mcp/tools/rename', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { serverId?: string; force?: boolean };
    const allTools = body.serverId
      ? (app.mcp.listStatuses().find((s) => s.config.id === body.serverId)?.tools ?? [])
      : app.mcp.listAllTools();
    const result = await app.toolNamer.renameTools(allTools, { force: Boolean(body.force) });
    const sanitized = app.mcp.listStatuses().map((s) => ({
      ...s,
      tools: app.toolNamer.enrichTools(s.tools),
      config: {
        ...s.config,
        headers: s.config.headers
          ? Object.fromEntries(Object.keys(s.config.headers).map((k) => [k, '********']))
          : undefined,
      },
    }));
    return c.json({ ...result, servers: sanitized });
  });

  api.post('/api/mcp/servers', async (c) => {
    const body = z
      .object({
        id: z
          .string()
          .min(2)
          .regex(/^[a-z0-9_-]+$/i, 'Server ID must be alphanumeric/hyphen/underscore'),
        name: z.string().min(1),
        description: z.string().default('外部 MCP 服务'),
        transport: z.enum(['stdio', 'http']),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        url: z.string().optional(),
        headers: z.record(z.string()).optional(),
        enabled: z.boolean().default(true),
      })
      .parse(await c.req.json());

    const status = await app.mcp.registerServer(body);
    return c.json(
      {
        server: {
          ...status,
          tools: app.toolNamer.enrichTools(status.tools),
          config: {
            ...status.config,
            headers: status.config.headers
              ? Object.fromEntries(Object.keys(status.config.headers).map((k) => [k, '********']))
              : undefined,
          },
        },
      },
      201
    );
  });

  api.post('/api/mcp/servers/:id/reconnect', async (c) => {
    const id = c.req.param('id');
    const cfg = app.db.listMcpServers().find((s) => s.id === id);
    if (!cfg) return c.json({ error: 'MCP server not found' }, 404);
    const status = await app.mcp.connectServer(cfg);
    return c.json({ server: status });
  });

  api.delete('/api/mcp/servers/:id', (c) => {
    app.mcp.removeServer(c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/api/mcp/tools/call', async (c) => {
    const body = z
      .object({
        qualifiedName: z.string().min(1),
        arguments: z.record(z.unknown()).default({}),
      })
      .parse(await c.req.json());
    const result = await app.mcp.callTool(body.qualifiedName, body.arguments);
    return c.json(result);
  });

  // ---- Policy Rules ----
  api.get('/api/policy/rules', (c) => c.json({ rules: app.policy.listRules() }));

  api.put('/api/policy/rules/:id', async (c) => {
    const id = c.req.param('id');
    const existing = app.policy.listRules().find((r) => r.id === id);
    if (!existing) return c.json({ error: 'Policy rule not found' }, 404);
    const body = z
      .object({
        action: z.enum(['allow', 'require_approval', 'deny']).optional(),
        enabled: z.boolean().optional(),
        toolPattern: z.string().optional(),
      })
      .parse(await c.req.json());

    const updated = app.policy.upsertRule({ ...existing, ...body });
    return c.json({ rule: updated });
  });

  // ---- Eval Suite ----
  api.get('/api/eval/cases', (c) => c.json({ cases: app.evalRunner.listCases() }));
  api.get('/api/eval/runs', (c) => c.json({ runs: app.evalRunner.listRuns() }));

  api.post('/api/eval/run', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      caseIds?: string[];
      suite?: 'all' | 'core' | 'long_horizon';
    };
    const evalRun = await app.evalRunner.runSuite(body.caseIds, body.suite ?? 'all');
    return c.json({ evalRun }, 201);
  });

  // ---- Settings & Per-Provider Profiles ----
  api.get('/api/settings', (c) => {
    const profilesMap = app.db.getProviderProfiles();
    const profiles = Object.values(profilesMap)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(sanitizeProfileForClient);
    return c.json({
      settings: sanitizeConfigForClient(app.getProviderConfig()),
      profiles,
      networkStatus: sanitizeNetworkStatusForClient(app.getNetworkProxyStatus()),
    });
  });

  api.put('/api/settings', async (c) => {
    const body = z
      .object({
        provider: z.enum(['demo', 'openai', 'anthropic']).optional(),
        providerPreset: z.string().optional(),
        model: z.string().optional(),
        apiBase: z.string().optional(),
        apiKey: z.string().optional(),
        embedModel: z.string().optional(),
        embedApiBase: z.string().optional(),
        embedApiKey: z.string().optional(),
        vectorBackend: z.enum(['sqlite', 'qdrant']).optional(),
        qdrantUrl: z.string().optional(),
        qdrantApiKey: z.string().optional(),
        qdrantCollection: z.string().optional(),
        uiLanguage: z
          .enum(['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES'])
          .optional(),
        replyLanguage: z
          .enum(['auto', 'zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES'])
          .optional(),
        temperature: z.number().min(0).max(2).optional(),
        defaultMaxSteps: z.number().int().min(1).max(500).optional(),
        autoRecordMemory: z.boolean().optional(),
        enableObservationMasking: z.boolean().optional(),
        artifactOffloadChars: z.number().int().min(400).max(32000).optional(),
        deferredToolLoading: z.boolean().optional(),
        titleGenEnabled: z.boolean().optional(),
        titleGenMode: z.enum(['current', 'custom']).optional(),
        titleGenProviderId: z.string().optional(),
        titleGenModel: z.string().optional(),
        onboardingCompleted: z.boolean().optional(),
        userName: z.string().max(64).optional(),
        userRole: z.string().max(120).optional(),
        primaryUseCases: z.array(z.string().max(64)).max(12).optional(),
        useCaseNote: z.string().max(500).optional(),
        customSystemPrompt: z.string().max(120000).optional(),
        instructionFiles: z
          .array(
            z.object({
              id: z.string().min(1),
              filename: z.string().min(1),
              content: z.string(),
              enabled: z.boolean(),
              updatedAt: z.string(),
            })
          )
          .max(20)
          .optional(),
        maxContextTokens: z.number().int().min(4096).max(2000000).optional(),
        ragTokenBudget: z.number().int().min(200).max(128000).optional(),
        memoryGateThreshold: z.number().min(0.2).max(0.95).optional(),
        strictPolicy: z.boolean().optional(),
        shareBrowserContext: z.boolean().optional(),
        proxyMode: z.enum(['direct', 'system', 'custom']).optional(),
        proxyUrl: z.string().max(512).optional(),
        proxyBypass: z.string().max(2000).optional(),
      })
      .parse(await c.req.json());

    const currentCfg = app.getProviderConfig();
    const nextProxyMode = body.proxyMode ?? currentCfg.proxyMode ?? 'direct';
    const nextProxyUrlRaw = body.proxyUrl !== undefined ? body.proxyUrl : (currentCfg.proxyUrl ?? '');
    if (nextProxyMode === 'custom') {
      const check = normalizeProxyUrl(nextProxyUrlRaw);
      if (!check.ok) {
        return c.json({ error: check.error }, 400);
      }
      body.proxyUrl = check.url;
    } else if (body.proxyUrl !== undefined) {
      body.proxyUrl = body.proxyUrl.trim();
    }

    const effectiveApiKey =
      body.apiKey === '********'
        ? resolveEffectiveKey(app, '********', body.providerPreset)
        : body.apiKey;

    const next = app.updateProviderConfig({
      ...body,
      ...(effectiveApiKey !== undefined ? { apiKey: effectiveApiKey } : {}),
    });

    const profiles = Object.values(app.db.getProviderProfiles()).map(sanitizeProfileForClient);
    return c.json({
      settings: sanitizeConfigForClient(next),
      profiles,
      networkStatus: sanitizeNetworkStatusForClient(app.getNetworkProxyStatus()),
    });
  });

  // ---- Network & Proxy Diagnostics ----
  api.get('/api/network/proxy', (c) => {
    return c.json({ networkStatus: sanitizeNetworkStatusForClient(app.getNetworkProxyStatus()) });
  });

  api.post('/api/network/test', async (c) => {
    const body = z
      .object({
        proxyMode: z.enum(['direct', 'system', 'custom']).optional(),
        proxyUrl: z.string().max(512).optional(),
        proxyBypass: z.string().max(2000).optional(),
        targetUrl: z.string().max(512).optional(),
      })
      .parse(await c.req.json());

    const cur = app.getProviderConfig();
    const result = await testNetworkProxy(
      {
        proxyMode: body.proxyMode ?? cur.proxyMode ?? 'direct',
        proxyUrl: body.proxyUrl !== undefined ? body.proxyUrl : (cur.proxyUrl ?? ''),
        proxyBypass: body.proxyBypass !== undefined ? body.proxyBypass : (cur.proxyBypass ?? ''),
      },
      body.targetUrl
    );
    return c.json(result);
  });

  api.put('/api/providers/profiles/:id', async (c) => {
    const id = c.req.param('id').trim();
    if (!id) return c.json({ error: 'Profile ID is required' }, 400);

    const body = z
      .object({
        name: z.string().min(1),
        protocol: z.enum(['demo', 'openai', 'anthropic']),
        apiBase: z.string().default(''),
        apiKey: z.string().default(''),
        model: z.string().min(1),
        temperature: z.number().min(0).max(2).nullable().optional(),
        maxContextTokens: z.number().int().min(4096).max(2000000).nullable().optional(),
        defaultMaxSteps: z.number().int().min(1).max(500).nullable().optional(),
        embedModel: z.string().optional(),
        embedApiBase: z.string().optional(),
        embedApiKey: z.string().optional(),
        custom: z.boolean().optional(),
        activate: z.boolean().optional(),
      })
      .parse(await c.req.json());

    const existing = app.db.getProviderProfiles()[id];
    const resolvedKey =
      body.apiKey === '********' ? (existing?.apiKey ?? '') : body.apiKey;
    const resolvedEmbedKey =
      body.embedApiKey === '********' ? (existing?.embedApiKey ?? '') : (body.embedApiKey ?? '');

    const savedProfile: import('../core/types.js').SavedProviderProfile = {
      id,
      name: body.name,
      protocol: body.protocol,
      apiBase: body.apiBase.trim(),
      apiKey: resolvedKey,
      model: body.model.trim(),
      temperature: body.temperature === null ? undefined : (body.temperature ?? existing?.temperature),
      maxContextTokens:
        body.maxContextTokens === null ? undefined : (body.maxContextTokens ?? existing?.maxContextTokens),
      defaultMaxSteps:
        body.defaultMaxSteps === null ? undefined : (body.defaultMaxSteps ?? existing?.defaultMaxSteps),
      embedModel: body.embedModel?.trim() || undefined,
      embedApiBase: body.embedApiBase?.trim() || undefined,
      embedApiKey: resolvedEmbedKey || undefined,
      custom: body.custom ?? existing?.custom ?? false,
      updatedAt: new Date().toISOString(),
    };

    const allMap = app.db.saveProviderProfile(savedProfile);
    let activeSettings = app.getProviderConfig();

    if (body.activate) {
      activeSettings = app.updateProviderConfig({
        provider: savedProfile.protocol,
        providerPreset: savedProfile.id,
        apiBase: savedProfile.apiBase,
        apiKey: savedProfile.apiKey,
        model: savedProfile.model,
        ...(savedProfile.temperature !== undefined ? { temperature: savedProfile.temperature } : {}),
        ...(savedProfile.maxContextTokens !== undefined
          ? { maxContextTokens: savedProfile.maxContextTokens }
          : {}),
        ...(savedProfile.defaultMaxSteps !== undefined
          ? { defaultMaxSteps: savedProfile.defaultMaxSteps }
          : {}),
        embedModel: savedProfile.embedModel ?? activeSettings.embedModel,
        embedApiBase: savedProfile.embedApiBase ?? activeSettings.embedApiBase,
        embedApiKey: savedProfile.embedApiKey ?? activeSettings.embedApiKey,
      });
    }

    return c.json({
      profile: sanitizeProfileForClient(savedProfile),
      profiles: Object.values(allMap)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(sanitizeProfileForClient),
      settings: sanitizeConfigForClient(activeSettings),
    });
  });

  api.delete('/api/providers/profiles/:id', (c) => {
    const id = c.req.param('id');
    const allMap = app.db.deleteProviderProfile(id);
    return c.json({
      ok: true,
      profiles: Object.values(allMap)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(sanitizeProfileForClient),
    });
  });

  // ---- Provider Connectivity Test ----
  api.post('/api/providers/test', async (c) => {
    const body = z
      .object({
        presetId: z.string().optional(),
        protocol: z.enum(['demo', 'openai', 'anthropic']),
        apiBase: z.string().default(''),
        apiKey: z.string().default(''),
        model: z.string().default(''),
      })
      .parse(await c.req.json());

    const start = performance.now();
    if (body.protocol === 'demo') {
      return c.json({
        ok: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
        model: body.model || 'shoken-demo-v1',
        message: '离线推理引擎运行正常（已就绪）',
        contextWindow: 128_000,
        contextWindowSource: 'catalog' as const,
        maxOutputTokens: 8_192,
      });
    }

    const base = body.apiBase.trim().replace(/\/+$/, '');
    if (!base) {
      return c.json({ ok: false, latencyMs: 0, error: '请先填写接口 Base URL' });
    }
    const effectiveKey = resolveEffectiveKey(app, body.apiKey, body.presetId);
    const isLocalEndpoint = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(base);
    if (!isLocalEndpoint && !effectiveKey) {
      return c.json({ ok: false, latencyMs: 0, error: '未填写 API Key（本地 Ollama/vLLM 端点除外）' });
    }

    try {
      if (body.protocol === 'anthropic') {
        const res = await fetch(`${base}/v1/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': effectiveKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: body.model || 'claude-sonnet-5-5',
            max_tokens: 12,
            messages: [{ role: 'user', content: 'Reply OK' }],
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const latencyMs = Math.round(performance.now() - start);
        if (!res.ok) {
          const errText = await res.text();
          return c.json({
            ok: false,
            latencyMs,
            error: `HTTP ${res.status}: ${errText.slice(0, 220)}`,
          });
        }
        const data = (await res.json()) as { model?: string; content?: Array<{ text?: string }> };
        const resolvedModel = data.model || body.model || 'claude-sonnet-5-5';
        const meta = await probeModelContextMetadata({
          protocol: 'anthropic',
          apiBase: base,
          apiKey: effectiveKey,
          model: resolvedModel,
        });
        return c.json({
          ok: true,
          latencyMs,
          model: resolvedModel,
          message: `连接成功 · 响应: "${(data.content?.[0]?.text || 'OK').trim().slice(0, 40)}"`,
          ...(meta?.contextWindow
            ? { contextWindow: meta.contextWindow, contextWindowSource: meta.source }
            : {}),
          ...(meta?.maxOutputTokens ? { maxOutputTokens: meta.maxOutputTokens } : {}),
        });
      }

      // OpenAI-compatible chat completions lightweight probe (avoid forcing temperature=0 for reasoning models like Kimi k3.1-pro)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (effectiveKey) headers.Authorization = `Bearer ${effectiveKey}`;

      const probeBody: Record<string, unknown> = {
        model: body.model,
        messages: [{ role: 'user', content: 'Reply OK' }],
        max_tokens: 16,
      };

      let res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(probeBody),
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok && res.status === 400) {
        const firstErr = await res.text();
        if (/temperature/i.test(firstErr)) {
          const onlyMatch = /only\s+(\d+(?:\.\d+)?)\s+is\s+allowed/i.exec(firstErr);
          const retryBody = { ...probeBody, temperature: onlyMatch ? Number(onlyMatch[1]) : 1 };
          res = await fetch(`${base}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify(retryBody),
            signal: AbortSignal.timeout(15_000),
          });
        } else {
          const latencyMs = Math.round(performance.now() - start);
          return c.json({ ok: false, latencyMs, error: `HTTP 400: ${firstErr.slice(0, 220)}` });
        }
      }

      const latencyMs = Math.round(performance.now() - start);
      if (!res.ok) {
        const errText = await res.text();
        return c.json({
          ok: false,
          latencyMs,
          error: `HTTP ${res.status}: ${errText.slice(0, 220)}`,
        });
      }
      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
      };
      const resolvedModel = data.model || body.model;
      const preview = (data.choices?.[0]?.message?.content || 'OK').trim().slice(0, 40);
      const meta = await probeModelContextMetadata({
        protocol: 'openai',
        apiBase: base,
        apiKey: effectiveKey,
        model: resolvedModel,
      });
      return c.json({
        ok: true,
        latencyMs,
        model: resolvedModel,
        message: `连接成功 · 响应: "${preview}"`,
        ...(meta?.contextWindow
          ? { contextWindow: meta.contextWindow, contextWindowSource: meta.source }
          : {}),
        ...(meta?.maxOutputTokens ? { maxOutputTokens: meta.maxOutputTokens } : {}),
      });
    } catch (err) {
      const latencyMs = Math.round(performance.now() - start);
      return c.json({
        ok: false,
        latencyMs,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // ---- Dynamic Live Model List Fetcher (/models) ----
  api.post('/api/providers/models', async (c) => {
    const body = z
      .object({
        presetId: z.string().optional(),
        protocol: z.enum(['demo', 'openai', 'anthropic']),
        apiBase: z.string().default(''),
        apiKey: z.string().default(''),
      })
      .parse(await c.req.json());

    if (body.protocol === 'demo') {
      return c.json({
        models: ['shoken-demo-v1'],
        modelMeta: {
          'shoken-demo-v1': { contextWindow: 128_000, maxOutputTokens: 8_192, source: 'catalog' as const },
        },
      });
    }

    const effectiveKey = resolveEffectiveKey(app, body.apiKey, body.presetId);
    const base = body.apiBase.trim().replace(/\/+$/, '');
    if (!base) {
      return c.json({ error: '请先填写接口 Base URL' }, 400);
    }

    const endpoint = body.protocol === 'anthropic' ? `${base}/v1/models` : `${base}/models`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (body.protocol === 'anthropic') {
      if (effectiveKey) headers['x-api-key'] = effectiveKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (effectiveKey) {
      headers.Authorization = `Bearer ${effectiveKey}`;
    }

    const res = await fetch(endpoint, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const txt = await res.text();
      return c.json({ error: `拉取模型列表失败 (${res.status}): ${txt.slice(0, 180)}` }, 400);
    }
    const payload = (await res.json()) as {
      data?: Array<Record<string, unknown>>;
      models?: Array<Record<string, unknown>>;
    };
    const rawItems = (payload.data ?? payload.models ?? []).slice(0, 120);
    const seen = new Set<string>();
    const ids: string[] = [];
    const modelMeta: Record<string, ModelContextMetadata> = {};

    for (const item of rawItems) {
      const id = String(item.id ?? item.name ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      const apiMeta = extractModelMetadataFromObject(item);
      if (apiMeta?.contextWindow) {
        modelMeta[id] = apiMeta;
      } else {
        const catMeta = lookupCatalogModelMetadata(id);
        if (catMeta?.contextWindow) {
          modelMeta[id] = catMeta;
        }
      }
    }
    return c.json({ models: ids, modelMeta });
  });

  // ---- Agent Skills (SKILL.md Progressive Disclosure & Mid-Reasoning Retrieval) ----
  api.get('/api/skills', (c) => {
    const langParam = c.req.query('lang') as import('../core/types.js').UiLanguage | undefined;
    const rawSkills = app.skills.listSkills();
    const skills = app.skillNamer.enrichSkills(rawSkills, { lang: langParam });
    return c.json({
      skills,
      directories: app.skills.listRegisteredDirectories(),
      watcher: app.skills.getWatcherStatus(),
      stats: {
        total: skills.length,
        enabled: skills.filter((s) => s.enabled).length,
        pinned: skills.filter((s) => s.pinned).length,
        quarantined: skills.filter((s) => s.securityStatus === 'quarantined').length,
      },
    });
  });

  api.post('/api/skills/import-git', async (c) => {
    const body = z
      .object({
        url: z.string().min(8).max(500),
      })
      .parse(await c.req.json());
    try {
      const { skill, resolvedUrl } = await app.skills.importFromGitUrl(body.url);
      const [enriched] = app.skillNamer.enrichSkills([skill]);
      return c.json({ skill: enriched ?? skill, resolvedUrl }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // ---- Isolated Sub-Agent Workspace Sandboxes ----
  api.get('/api/subagents', (c) => {
    const sessionId = c.req.query('sessionId') || undefined;
    return c.json({ subagents: app.subagents.listRuns(sessionId) });
  });

  api.post('/api/subagents', async (c) => {
    const body = z
      .object({
        sessionId: z.string().min(1),
        parentRunId: z.string().nullable().optional(),
        title: z.string().max(100).optional(),
        prompt: z.string().min(2).max(4000),
        maxSteps: z.number().int().min(2).max(10).optional(),
      })
      .parse(await c.req.json());
    const subagent = await app.subagents.spawnIsolatedWorker({
      parentSessionId: body.sessionId,
      parentRunId: body.parentRunId ?? null,
      title: body.title,
      prompt: body.prompt,
      maxSteps: body.maxSteps,
    });
    return c.json({ subagent }, 201);
  });

  api.post('/api/subagents/:id/apply', (c) => {
    const res = app.subagents.applySubagentDiff(c.req.param('id'));
    if (!res.ok) return c.json({ error: res.error || 'Failed to apply diff' }, 400);
    return c.json(res);
  });

  api.post('/api/subagents/:id/discard', (c) => {
    const res = app.subagents.discardSubagent(c.req.param('id'));
    if (!res.ok) return c.json({ error: res.error || 'Failed to discard sandbox' }, 400);
    return c.json(res);
  });

  api.post('/api/skills/rename', async (c) => {
    const body = z
      .object({
        lang: z
          .enum(['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES'])
          .optional(),
        force: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .parse(await c.req.json().catch(() => ({})));
    const all = app.skills.listSkills();
    const res = await app.skillNamer.renameSkills(all, {
      lang: body.lang,
      force: body.force,
      maxTotal: body.limit ?? 72,
    });
    const enriched = app.skillNamer.enrichSkills(all, {
      lang: body.lang,
      autoTriggerBackground: false,
    });
    return c.json({
      updated: res.updated,
      remaining: res.remaining,
      usedModel: res.usedModel,
      skills: enriched,
    });
  });

  api.post('/api/skills', async (c) => {
    const body = z
      .object({
        rawMarkdown: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        body: z.string().optional(),
        triggers: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        allowedTools: z.array(z.string()).optional(),
        resources: z
          .array(
            z.object({
              relativePath: z.string().min(1),
              sizeBytes: z.number().int().nonnegative().optional(),
              kind: z.enum(['reference', 'script', 'asset', 'doc']).default('reference'),
              inlineContent: z.string().optional(),
            })
          )
          .optional(),
        enabled: z.boolean().optional(),
        pinned: z.boolean().optional(),
        version: z.string().optional(),
        author: z.string().nullable().optional(),
      })
      .parse(await c.req.json());

    if (!body.rawMarkdown?.trim() && !body.name?.trim()) {
      return c.json({ error: 'Either rawMarkdown (SKILL.md) or name is required' }, 400);
    }

    const resources = body.resources?.map((r) => ({
      relativePath: r.relativePath,
      sizeBytes: r.sizeBytes ?? Buffer.byteLength(r.inlineContent ?? '', 'utf8'),
      kind: r.kind,
      inlineContent: r.inlineContent,
    }));

    const skill = await app.skills.upsertUserSkill({ ...body, resources });
    const [enriched] = app.skillNamer.enrichSkills([skill]);
    return c.json({ skill: enriched ?? skill }, 201);
  });

  api.put('/api/skills/:name', async (c) => {
    const name = decodeURIComponent(c.req.param('name'));
    const body = z
      .object({
        description: z.string().optional(),
        body: z.string().optional(),
        triggers: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        allowedTools: z.array(z.string()).optional(),
        enabled: z.boolean().optional(),
        pinned: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const skill = await app.skills.updateSkillMeta(name, body);
    if (!skill) return c.json({ error: 'Skill not found' }, 404);
    const [enriched] = app.skillNamer.enrichSkills([skill], { autoTriggerBackground: false });
    return c.json({ skill: enriched ?? skill });
  });

  api.delete('/api/skills/:name', (c) => {
    const name = decodeURIComponent(c.req.param('name'));
    const res = app.skills.deleteSkill(name);
    if (!res.deleted) return c.json({ error: res.reason || 'Failed to delete skill' }, 400);
    return c.json({ ok: true });
  });

  api.post('/api/skills/search', async (c) => {
    const body = z
      .object({
        query: z.string().min(1),
        contextHint: z.string().optional(),
        topK: z.number().int().min(1).max(20).default(6),
        includeDisabled: z.boolean().default(false),
      })
      .parse(await c.req.json());
    const t0 = performance.now();
    const rawMatches = await app.skills.searchSkills(body.query, {
      topK: body.topK,
      contextHint: body.contextHint,
      includeDisabled: body.includeDisabled,
    });
    const enrichedBySlug = new Map(
      app.skillNamer
        .enrichSkills(
          rawMatches.map((m) => m.skill),
          { autoTriggerBackground: false }
        )
        .map((s) => [s.name, s])
    );
    const matches = rawMatches.map((m) => ({
      ...m,
      skill: enrichedBySlug.get(m.skill.name) ?? m.skill,
    }));
    return c.json({
      query: body.query,
      latencyMs: Math.round(performance.now() - t0),
      matches,
    });
  });

  api.post('/api/skills/reload', async (c) => {
    const raw = await app.skills.syncFromDisk();
    const skills = app.skillNamer.enrichSkills(raw);
    return c.json({
      skills,
      directories: app.skills.listRegisteredDirectories(),
      count: skills.length,
    });
  });

  api.get('/api/skills/:name/resource', (c) => {
    const name = decodeURIComponent(c.req.param('name'));
    const relPath = c.req.query('path') || '';
    if (!relPath) return c.json({ error: 'Missing resource path query param' }, 400);
    const res = app.skills.readResource(name, relPath);
    if (!res.ok) return c.json({ error: res.content }, 404);
    return c.json({ name, resourcePath: relPath, content: res.content });
  });

  // ---- Self-Evolving Custom Forged Tools ----
  api.get('/api/custom-tools', (c) => {
    return c.json({ tools: app.customTools.listTools(true) });
  });

  api.post('/api/custom-tools', async (c) => {
    const body = z
      .object({
        name: z.string().min(2).max(64),
        description: z.string().min(1).max(1000),
        runtime: z.enum(['python', 'node', 'shell']).default('python'),
        code: z.string().min(1).max(100_000),
        inputSchema: z.record(z.unknown()).optional(),
        riskTier: z.enum(['read', 'write', 'external', 'exec']).optional(),
        timeoutSeconds: z.number().int().min(2).max(300).optional(),
        enabled: z.boolean().optional(),
      })
      .parse(await c.req.json());

    try {
      const tool = app.customTools.upsertTool({ ...body, author: 'user' });
      await app.mcp.refreshServerTools('custom');
      return c.json({ tool, tools: app.customTools.listTools(true) }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.delete('/api/custom-tools/:name', async (c) => {
    const name = decodeURIComponent(c.req.param('name'));
    const res = app.customTools.deleteTool(name);
    await app.mcp.refreshServerTools('custom');
    if (!res.deleted) return c.json({ error: `Custom tool "${name}" not found` }, 404);
    return c.json({ ok: true, name: res.name, tools: app.customTools.listTools(true) });
  });

  // ---- Static Web Studio SPA Serving ----
  const webDistDir = path.join(app.rootDir, 'web', 'dist');
  api.get('*', (c) => {
    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const safeRel = reqPath.replace(/^\/+/, '');
    const fullPath = path.resolve(webDistDir, safeRel);

    if (fullPath.startsWith(webDistDir) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
      const bytes = fs.readFileSync(fullPath);
      return new Response(bytes, { headers: { 'Content-Type': mime } });
    }

    const indexPath = path.join(webDistDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      const html = fs.readFileSync(indexPath, 'utf8');
      return c.html(html);
    }

    return c.text('Shoken API is running. Run "npm run build:web" to build the Web Studio UI.', 200);
  });

  return api;
}

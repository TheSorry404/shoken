import crypto from 'node:crypto';
import type { McpToolSchema, ProviderConfig, ProviderType } from '../types.js';
import { estimateTokens } from '../rag/chunker.js';

export interface LlmImageAttachment {
  filename: string;
  mimeType: string;
  base64: string;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: LlmImageAttachment[];
  reasoningContent?: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: LlmToolCall[];
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LlmTurnResponse {
  thought?: string;
  content: string;
  toolCalls: LlmToolCall[];
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheCreationTokens?: number;
  finishReason: 'stop' | 'tool_calls';
}

export interface WireExchangeCapture {
  provider: ProviderType;
  model: string;
  endpoint: string;
  method: string;
  requestHeaders: Record<string, string>;
  requestBody: string;
  responseStatus: number;
  responseHeaders: Record<string, string>;
  responseBody: string;
  latencyMs: number;
}

export interface LlmTurnContext {
  prompt: string;
  messages: LlmMessage[];
  tools: McpToolSchema[];
  ragCitations: Array<{ citationId: number; title: string; headingPath: string; snippet: string }>;
  quarantinedCount: number;
  admittedMemories: Array<{ title: string; tier: string; content: string }>;
  rejectedMemories: Array<{ title: string; reason: string }>;
  stepNumber: number;
  signal?: AbortSignal;
  onTokenDelta?: (delta: string, accumulated: string) => void;
  onThoughtDelta?: (delta: string, accumulated: string) => void;
  onToolCallDelta?: (progress: { index: number; id: string; name: string; argBytes: number }) => void;
  onWireExchange?: (exchange: WireExchangeCapture) => void;
}

export interface LlmProvider {
  readonly type: ProviderType;
  readonly model: string;
  generateTurn(ctx: LlmTurnContext): Promise<LlmTurnResponse>;
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return {};
  }
}

function maskWireHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === 'authorization') {
      const m = /^(\S+\s+)(.+)$/.exec(v);
      out[k] = m ? `${m[1]}${m[2]!.slice(0, 6)}...****` : '****';
    } else if (lower === 'x-api-key' || lower === 'api-key') {
      out[k] = v.length > 6 ? `${v.slice(0, 6)}...****` : '****';
    } else {
      out[k] = v;
    }
  }
  return out;
}

function headersToRecord(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

export interface StreamTimeoutOptions {
  /** Max time waiting for HTTP headers / first byte (ms). Default: 300_000 (5 min for heavy reasoning models). */
  firstByteMs?: number;
  /** Max silent gap between chunks during SSE streaming (ms). Default: 120_000 (2 min). */
  idleChunkMs?: number;
  /** Absolute upper time cap for a single LLM turn (ms). Default: 900_000 (15 min). */
  hardCapMs?: number;
}

export interface StreamTimeoutGuard {
  readonly signal: AbortSignal;
  /** Reset the watchdog to `idleChunkMs` (call when streaming begins and on every chunk received). */
  touch(): void;
  /** Reset the watchdog back to `firstByteMs` (call before retrying an HTTP request). */
  resetFirstByte(): void;
  /** Clear all timers and detach parent signal listeners. Always call in `finally`. */
  dispose(): void;
}

/**
 * Replaces fixed-lifetime `AbortSignal.timeout(120_000)` which killed active reasoning/streaming
 * responses right at 120s. Instead tracks first-byte wait, resets an idle timer on every chunk
 * received, enforces a generous hard cap, and propagates user cancellation immediately.
 */
export function createStreamTimeoutGuard(
  parentSignal?: AbortSignal,
  opts: StreamTimeoutOptions = {}
): StreamTimeoutGuard {
  const firstByteMs = Math.max(10, opts.firstByteMs ?? 300_000);
  const idleChunkMs = Math.max(10, opts.idleChunkMs ?? 120_000);
  const hardCapMs = Math.max(firstByteMs, opts.hardCapMs ?? 900_000);

  const controller = new AbortController();
  let disposed = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let hardTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (hardTimer !== null) {
      clearTimeout(hardTimer);
      hardTimer = null;
    }
  };

  const onParentAbort = () => {
    dispose();
    if (!controller.signal.aborted) {
      controller.abort(parentSignal?.reason ?? new Error('LLM request cancelled'));
    }
  };

  const armWatchdog = (ms: number, label: string) => {
    if (disposed || controller.signal.aborted) return;
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      dispose();
      if (!controller.signal.aborted) {
        controller.abort(new Error(label));
      }
    }, ms);
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimers();
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      disposed = true;
      controller.abort(parentSignal.reason ?? new Error('LLM request cancelled'));
      return {
        signal: controller.signal,
        touch: () => {},
        resetFirstByte: () => {},
        dispose: () => {},
      };
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  armWatchdog(
    firstByteMs,
    `LLM request timed out after ${Math.round(firstByteMs / 1000)}s waiting for response`
  );
  hardTimer = setTimeout(() => {
    dispose();
    if (!controller.signal.aborted) {
      controller.abort(
        new Error(`LLM turn exceeded hard timeout cap (${Math.round(hardCapMs / 1000)}s)`)
      );
    }
  }, hardCapMs);

  return {
    signal: controller.signal,
    touch: () =>
      armWatchdog(
        idleChunkMs,
        `LLM stream stalled with no data for ${Math.round(idleChunkMs / 1000)}s`
      ),
    resetFirstByte: () =>
      armWatchdog(
        firstByteMs,
        `LLM request timed out after ${Math.round(firstByteMs / 1000)}s waiting for response`
      ),
    dispose,
  };
}

export class OpenAICompatibleProvider implements LlmProvider {
  public readonly type: ProviderType = 'openai';
  public readonly model: string;

  constructor(
    private readonly apiBase: string,
    private readonly apiKey: string,
    model: string,
    private readonly temperature = 0.2
  ) {
    this.model = model;
  }

  async generateTurn(ctx: LlmTurnContext): Promise<LlmTurnResponse> {
    const apiMessages = ctx.messages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'tool',
          tool_call_id: m.toolCallId || 'call_fallback',
          content: m.content,
        };
      }
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        return {
          role: 'assistant',
          content: m.content || null,
          ...(m.reasoningContent ? { reasoning_content: m.reasoningContent } : {}),
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          })),
        };
      }
      if (m.role === 'assistant' && m.reasoningContent) {
        return {
          role: 'assistant',
          content: m.content,
          reasoning_content: m.reasoningContent,
        };
      }
      if (m.role === 'user' && m.images && m.images.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: m.content },
            ...m.images.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
            })),
          ],
        };
      }
      return { role: m.role, content: m.content };
    });

    const toolsPayload = ctx.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.qualifiedName,
        description: `[risk:${t.riskTier}] ${t.description}`,
        parameters: t.inputSchema,
      },
    }));

    const endpoint = `${this.apiBase.replace(/\/+$/, '')}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey && this.apiKey !== '<redacted>') {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const wantsStream = Boolean(ctx.onTokenDelta || ctx.onThoughtDelta);
    const basePayload: Record<string, unknown> = {
      model: this.model,
      messages: apiMessages,
      tools: toolsPayload.length > 0 ? toolsPayload : undefined,
      tool_choice: toolsPayload.length > 0 ? 'auto' : undefined,
      temperature: this.temperature,
      ...(wantsStream ? { stream: true, stream_options: { include_usage: true } } : {}),
    };

    const timeoutGuard = createStreamTimeoutGuard(ctx.signal);
    const postWithPayload = (payload: Record<string, unknown>) => {
      timeoutGuard.resetFirstByte();
      return fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: timeoutGuard.signal,
      });
    };

    try {
    let currentPayload = { ...basePayload };
    let sentBody = JSON.stringify(currentPayload);
    let reqStart = performance.now();
    let res = await postWithPayload(currentPayload);

    // Auto-adapt for providers that lock temperature (e.g. Kimi k3.1-pro, o1/o3), reject stream_options, or reject reasoning_content
    for (let attempt = 0; attempt < 3 && !res.ok && res.status === 400; attempt++) {
      const errText = await res.text();
      let retried = false;
      if (/temperature/i.test(errText) && 'temperature' in currentPayload) {
        const onlyMatch = /only\s+(\d+(?:\.\d+)?)\s+is\s+allowed/i.exec(errText);
        if (onlyMatch) {
          currentPayload = { ...currentPayload, temperature: Number(onlyMatch[1]) };
        } else {
          const next = { ...currentPayload };
          delete next.temperature;
          currentPayload = next;
        }
        retried = true;
      } else if (/stream_options/i.test(errText) && 'stream_options' in currentPayload) {
        const next = { ...currentPayload };
        delete next.stream_options;
        currentPayload = next;
        retried = true;
      } else if (/reasoning_content/i.test(errText) && Array.isArray(currentPayload.messages)) {
        const stripped = (currentPayload.messages as Array<Record<string, unknown>>).map((msg) => {
          if (!('reasoning_content' in msg)) return msg;
          const copy = { ...msg };
          delete copy.reasoning_content;
          return copy;
        });
        currentPayload = { ...currentPayload, messages: stripped };
        retried = true;
      } else if (/(image_url|image|vision|multimodal|content.*string)/i.test(errText) && Array.isArray(currentPayload.messages)) {
        // Auto-fallback to text-only if the selected model does not support multimodal image_url blocks
        const flattened = (currentPayload.messages as Array<Record<string, unknown>>).map((msg) => {
          if (!Array.isArray(msg.content)) return msg;
          const textParts = (msg.content as Array<Record<string, unknown>>)
            .filter((p) => p.type === 'text' && typeof p.text === 'string')
            .map((p) => String(p.text));
          return { ...msg, content: textParts.join('\n') };
        });
        currentPayload = { ...currentPayload, messages: flattened };
        retried = true;
      }
      if (!retried) {
        ctx.onWireExchange?.({
          provider: this.type,
          model: this.model,
          endpoint,
          method: 'POST',
          requestHeaders: maskWireHeaders(headers),
          requestBody: sentBody,
          responseStatus: res.status,
          responseHeaders: headersToRecord(res.headers),
          responseBody: errText,
          latencyMs: Math.round(performance.now() - reqStart),
        });
        throw new Error(`OpenAI-compatible provider error (400): ${errText.slice(0, 300)}`);
      }
      sentBody = JSON.stringify(currentPayload);
      reqStart = performance.now();
      res = await postWithPayload(currentPayload);
    }

    if (!res.ok) {
      const errText = await res.text();
      ctx.onWireExchange?.({
        provider: this.type,
        model: this.model,
        endpoint,
        method: 'POST',
        requestHeaders: maskWireHeaders(headers),
        requestBody: sentBody,
        responseStatus: res.status,
        responseHeaders: headersToRecord(res.headers),
        responseBody: errText,
        latencyMs: Math.round(performance.now() - reqStart),
      });
      throw new Error(`OpenAI-compatible provider error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (wantsStream && res.body && contentType.includes('text/event-stream')) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let rawResponseBody = '';
      let content = '';
      let thought = '';
      const toolAcc = new Map<number, { id: string; name: string; arguments: string }>();
      const toolDeltaEmitState = new Map<number, { lastAt: number; lastBytes: number; lastName: string }>();
      let usagePrompt: number | undefined;
      let usageCompletion: number | undefined;
      let usageCached = 0;

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') return;
        let chunk: {
          choices?: Array<{
            delta?: {
              content?: string | null;
              reasoning_content?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            prompt_cache_hit_tokens?: number;
            prompt_tokens_details?: { cached_tokens?: number };
          };
        };
        try {
          chunk = JSON.parse(dataStr);
        } catch {
          return;
        }

        if (chunk.usage) {
          if (typeof chunk.usage.prompt_tokens === 'number') usagePrompt = chunk.usage.prompt_tokens;
          if (typeof chunk.usage.completion_tokens === 'number') usageCompletion = chunk.usage.completion_tokens;
          usageCached =
            chunk.usage.prompt_tokens_details?.cached_tokens ??
            chunk.usage.prompt_cache_hit_tokens ??
            usageCached;
        }

        const delta = chunk.choices?.[0]?.delta;
        if (!delta) return;

        if (delta.reasoning_content) {
          thought += delta.reasoning_content;
          ctx.onThoughtDelta?.(delta.reasoning_content, thought);
        }
        if (delta.content) {
          content += delta.content;
          ctx.onTokenDelta?.(delta.content, content);
        }
        if (delta.tool_calls && delta.tool_calls.length > 0) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const prev = toolAcc.get(idx) ?? {
              id: tc.id || `call_${crypto.randomUUID().slice(0, 8)}`,
              name: '',
              arguments: '',
            };
            if (tc.id) prev.id = tc.id;
            if (tc.function?.name) prev.name += tc.function.name;
            if (tc.function?.arguments) prev.arguments += tc.function.arguments;
            toolAcc.set(idx, prev);

            if (ctx.onToolCallDelta && prev.name) {
              const now = performance.now();
              const argBytes = Buffer.byteLength(prev.arguments, 'utf8');
              const st = toolDeltaEmitState.get(idx);
              if (
                !st ||
                st.lastName !== prev.name ||
                now - st.lastAt >= 120 ||
                argBytes - st.lastBytes >= 512
              ) {
                toolDeltaEmitState.set(idx, { lastAt: now, lastBytes: argBytes, lastName: prev.name });
                ctx.onToolCallDelta({ index: idx, id: prev.id, name: prev.name, argBytes });
              }
            }
          }
        }
      };

      timeoutGuard.touch();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        timeoutGuard.touch();
        const decoded = decoder.decode(value, { stream: true });
        rawResponseBody += decoded;
        buffer += decoded;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) processLine(line);
      }
      if (buffer.trim()) processLine(buffer);

      ctx.onWireExchange?.({
        provider: this.type,
        model: this.model,
        endpoint,
        method: 'POST',
        requestHeaders: maskWireHeaders(headers),
        requestBody: sentBody,
        responseStatus: res.status,
        responseHeaders: headersToRecord(res.headers),
        responseBody: rawResponseBody,
        latencyMs: Math.round(performance.now() - reqStart),
      });

      const toolCalls: LlmToolCall[] = Array.from(toolAcc.entries())
        .sort((a, b) => a[0] - b[0])
        .filter(([, tc]) => tc.name.trim().length > 0)
        .map(([, tc]) => ({
          id: tc.id,
          name: tc.name,
          arguments: safeParseJsonObject(tc.arguments),
        }));

      const inputTokens =
        usagePrompt ?? estimateTokens(ctx.messages.map((m) => m.content).join('\n'));
      const outputTokens =
        usageCompletion ?? estimateTokens(content + thought + JSON.stringify(toolCalls));

      return {
        thought: thought || undefined,
        content,
        toolCalls,
        inputTokens,
        outputTokens,
        cachedInputTokens: usageCached,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      };
    }

    const rawText = await res.text();
    ctx.onWireExchange?.({
      provider: this.type,
      model: this.model,
      endpoint,
      method: 'POST',
      requestHeaders: maskWireHeaders(headers),
      requestBody: sentBody,
      responseStatus: res.status,
      responseHeaders: headersToRecord(res.headers),
      responseBody: rawText,
      latencyMs: Math.round(performance.now() - reqStart),
    });

    const data = JSON.parse(rawText) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_cache_hit_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };

    const msg = data.choices?.[0]?.message;
    const rawToolCalls = msg?.tool_calls ?? [];
    const toolCalls: LlmToolCall[] = rawToolCalls.map((tc) => ({
      id: tc.id || `call_${crypto.randomUUID().slice(0, 8)}`,
      name: tc.function.name,
      arguments: safeParseJsonObject(tc.function.arguments),
    }));

    const content = msg?.content ?? '';
    const thought = msg?.reasoning_content ?? undefined;
    if (thought) ctx.onThoughtDelta?.(thought, thought);
    if (content && toolCalls.length === 0) ctx.onTokenDelta?.(content, content);
    const inputTokens =
      data.usage?.prompt_tokens ?? estimateTokens(ctx.messages.map((m) => m.content).join('\n'));
    const outputTokens = data.usage?.completion_tokens ?? estimateTokens(content + JSON.stringify(toolCalls));
    const cachedInputTokens =
      data.usage?.prompt_tokens_details?.cached_tokens ??
      data.usage?.prompt_cache_hit_tokens ??
      0;

    return {
      thought,
      content,
      toolCalls,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
    };
    } finally {
      timeoutGuard.dispose();
    }
  }
}

export class AnthropicProvider implements LlmProvider {
  public readonly type: ProviderType = 'anthropic';
  public readonly model: string;

  constructor(
    private readonly apiBase: string,
    private readonly apiKey: string,
    model: string,
    private readonly temperature = 0.2
  ) {
    this.model = model;
  }

  async generateTurn(ctx: LlmTurnContext): Promise<LlmTurnResponse> {
    const systemText = ctx.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const nonSystem = ctx.messages
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'tool') {
          return {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: m.toolCallId || 'tool_fallback',
                content: m.content,
              },
            ],
          };
        }
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          return {
            role: 'assistant',
            content: [
              ...(m.content ? [{ type: 'text', text: m.content }] : []),
              ...m.toolCalls.map((tc) => ({
                type: 'tool_use',
                id: tc.id,
                name: tc.name,
                input: tc.arguments,
              })),
            ],
          };
        }
        if (m.role === 'user' && m.images && m.images.length > 0) {
          return {
            role: 'user',
            content: [
              ...m.images.map((img) => ({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: img.mimeType,
                  data: img.base64,
                },
              })),
              { type: 'text', text: m.content },
            ],
          };
        }
        return { role: m.role, content: m.content };
      });

    const toolsPayload = ctx.tools.map((t) => ({
      name: t.qualifiedName,
      description: `[risk:${t.riskTier}] ${t.description}`,
      input_schema: t.inputSchema,
    }));

    const endpoint = `${(this.apiBase || 'https://api.anthropic.com').replace(/\/+$/, '')}/v1/messages`;
    // Anthropic Prompt Caching: mark static system prefix as cache_control: ephemeral
    const systemBlocks = systemText
      ? [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }]
      : undefined;

    const wantsStream = Boolean(ctx.onTokenDelta || ctx.onThoughtDelta);
    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
    };
    const sentBody = JSON.stringify({
      model: this.model,
      max_tokens: 4096,
      temperature: this.temperature,
      system: systemBlocks,
      messages: nonSystem,
      tools: toolsPayload.length > 0 ? toolsPayload : undefined,
      ...(wantsStream ? { stream: true } : {}),
    });
    const reqStart = performance.now();
    const timeoutGuard = createStreamTimeoutGuard(ctx.signal);
    try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: reqHeaders,
      body: sentBody,
      signal: timeoutGuard.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      ctx.onWireExchange?.({
        provider: this.type,
        model: this.model,
        endpoint,
        method: 'POST',
        requestHeaders: maskWireHeaders(reqHeaders),
        requestBody: sentBody,
        responseStatus: res.status,
        responseHeaders: headersToRecord(res.headers),
        responseBody: errText,
        latencyMs: Math.round(performance.now() - reqStart),
      });
      throw new Error(`Anthropic provider error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (wantsStream && res.body && contentType.includes('text/event-stream')) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let rawResponseBody = '';
      let content = '';
      let thought = '';
      const blocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();
      const toolDeltaEmitState = new Map<number, { lastAt: number; lastBytes: number }>();
      let inputTokens = 0;
      let outputTokens = 0;
      let cachedInputTokens = 0;
      let cacheCreationTokens = 0;

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const dataStr = line.slice(5).trim();
        if (!dataStr) return;
        let ev: {
          type?: string;
          index?: number;
          message?: {
            usage?: {
              input_tokens?: number;
              cache_read_input_tokens?: number;
              cache_creation_input_tokens?: number;
            };
          };
          content_block?: { type: string; id?: string; name?: string; text?: string };
          delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
          usage?: { output_tokens?: number };
        };
        try {
          ev = JSON.parse(dataStr);
        } catch {
          return;
        }

        if (ev.type === 'message_start' && ev.message?.usage) {
          inputTokens = ev.message.usage.input_tokens ?? 0;
          cachedInputTokens = ev.message.usage.cache_read_input_tokens ?? 0;
          cacheCreationTokens = ev.message.usage.cache_creation_input_tokens ?? 0;
        } else if (ev.type === 'content_block_start' && typeof ev.index === 'number' && ev.content_block) {
          blocks.set(ev.index, {
            type: ev.content_block.type,
            id: ev.content_block.id,
            name: ev.content_block.name,
            json: '',
          });
          if (ctx.onToolCallDelta && ev.content_block.type === 'tool_use' && ev.content_block.name) {
            toolDeltaEmitState.set(ev.index, { lastAt: performance.now(), lastBytes: 0 });
            ctx.onToolCallDelta({
              index: ev.index,
              id: ev.content_block.id || `tool_${ev.index}`,
              name: ev.content_block.name,
              argBytes: 0,
            });
          }
        } else if (ev.type === 'content_block_delta' && typeof ev.index === 'number' && ev.delta) {
          if (ev.delta.type === 'text_delta' && ev.delta.text) {
            content += ev.delta.text;
            ctx.onTokenDelta?.(ev.delta.text, content);
          } else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) {
            thought += ev.delta.thinking;
            ctx.onThoughtDelta?.(ev.delta.thinking, thought);
          } else if (ev.delta.type === 'input_json_delta' && ev.delta.partial_json) {
            const b = blocks.get(ev.index);
            if (b) {
              b.json += ev.delta.partial_json;
              if (ctx.onToolCallDelta && b.type === 'tool_use' && b.name) {
                const now = performance.now();
                const argBytes = Buffer.byteLength(b.json, 'utf8');
                const st = toolDeltaEmitState.get(ev.index);
                if (!st || now - st.lastAt >= 120 || argBytes - st.lastBytes >= 512) {
                  toolDeltaEmitState.set(ev.index, { lastAt: now, lastBytes: argBytes });
                  ctx.onToolCallDelta({
                    index: ev.index,
                    id: b.id || `tool_${ev.index}`,
                    name: b.name,
                    argBytes,
                  });
                }
              }
            }
          }
        } else if (ev.type === 'message_delta' && ev.usage) {
          outputTokens = ev.usage.output_tokens ?? outputTokens;
        }
      };

      timeoutGuard.touch();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        timeoutGuard.touch();
        const decoded = decoder.decode(value, { stream: true });
        rawResponseBody += decoded;
        buffer += decoded;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) processLine(line);
      }
      if (buffer.trim()) processLine(buffer);

      ctx.onWireExchange?.({
        provider: this.type,
        model: this.model,
        endpoint,
        method: 'POST',
        requestHeaders: maskWireHeaders(reqHeaders),
        requestBody: sentBody,
        responseStatus: res.status,
        responseHeaders: headersToRecord(res.headers),
        responseBody: rawResponseBody,
        latencyMs: Math.round(performance.now() - reqStart),
      });

      const toolCalls: LlmToolCall[] = [];
      for (const b of blocks.values()) {
        if (b.type === 'tool_use' && b.name) {
          toolCalls.push({
            id: b.id || `tool_${crypto.randomUUID().slice(0, 8)}`,
            name: b.name,
            arguments: safeParseJsonObject(b.json || '{}'),
          });
        }
      }

      const finalInput =
        (inputTokens || estimateTokens(ctx.messages.map((m) => m.content).join('\n'))) + cachedInputTokens;
      const finalOutput = outputTokens || estimateTokens(content + thought + JSON.stringify(toolCalls));

      return {
        thought: thought || undefined,
        content: content.trim(),
        toolCalls,
        inputTokens: finalInput,
        outputTokens: finalOutput,
        cachedInputTokens,
        cacheCreationTokens,
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      };
    }

    const rawText = await res.text();
    ctx.onWireExchange?.({
      provider: this.type,
      model: this.model,
      endpoint,
      method: 'POST',
      requestHeaders: maskWireHeaders(reqHeaders),
      requestBody: sentBody,
      responseStatus: res.status,
      responseHeaders: headersToRecord(res.headers),
      responseBody: rawText,
      latencyMs: Math.round(performance.now() - reqStart),
    });

    const data = JSON.parse(rawText) as {
      content?: Array<
        | { type: 'text'; text: string }
        | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
      >;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };

    const textParts: string[] = [];
    const toolCalls: LlmToolCall[] = [];
    for (const block of data.content ?? []) {
      if (block.type === 'text') textParts.push(block.text);
      if (block.type === 'tool_use') {
        toolCalls.push({ id: block.id, name: block.name, arguments: block.input ?? {} });
      }
    }

    const content = textParts.join('\n').trim();
    if (content && toolCalls.length === 0) ctx.onTokenDelta?.(content, content);
    const cachedInputTokens = data.usage?.cache_read_input_tokens ?? 0;
    const cacheCreationTokens = data.usage?.cache_creation_input_tokens ?? 0;
    return {
      content,
      toolCalls,
      inputTokens: (data.usage?.input_tokens ?? estimateTokens(ctx.messages.map((m) => m.content).join('\n'))) + cachedInputTokens,
      outputTokens: data.usage?.output_tokens ?? estimateTokens(content + JSON.stringify(toolCalls)),
      cachedInputTokens,
      cacheCreationTokens,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
    };
    } finally {
      timeoutGuard.dispose();
    }
  }
}

/**
 * Deterministic Offline Demo Provider:
 * Drives genuine multi-step ReAct loops against real MCP stdio servers, real Hybrid RAG chunks,
 * real Verifier-Gated Memory verdicts, and real HITL approval checkpoints with zero external API keys.
 */
export class DeterministicDemoProvider implements LlmProvider {
  public readonly type: ProviderType = 'demo';
  public readonly model: string;

  constructor(model = 'shoken-demo-v1') {
    this.model = model;
  }

  async generateTurn(ctx: LlmTurnContext): Promise<LlmTurnResponse> {
    const start = performance.now();
    const res = await this.computeDemoTurn(ctx);
    if (ctx.onTokenDelta && res.toolCalls.length === 0 && res.content) {
      const chunkSize = 28;
      let acc = '';
      for (let i = 0; i < res.content.length; i += chunkSize) {
        const piece = res.content.slice(i, i + chunkSize);
        acc += piece;
        ctx.onTokenDelta(piece, acc);
        await new Promise((r) => setTimeout(r, 4));
      }
    }
    ctx.onWireExchange?.({
      provider: this.type,
      model: this.model,
      endpoint: 'offline://shoken-demo/v1/chat/completions',
      method: 'POST',
      requestHeaders: { 'Content-Type': 'application/json' },
      requestBody: JSON.stringify({
        model: this.model,
        messages: ctx.messages,
        tools: ctx.tools.map((t) => ({ name: t.qualifiedName, riskTier: t.riskTier })),
      }),
      responseStatus: 200,
      responseHeaders: { 'content-type': 'application/json; charset=utf-8' },
      responseBody: JSON.stringify(res),
      latencyMs: Math.round(performance.now() - start),
    });
    return res;
  }

  private async computeDemoTurn(ctx: LlmTurnContext): Promise<LlmTurnResponse> {
    const lowerPrompt = ctx.prompt.toLowerCase();
    const calledTools = new Set<string>();
    const toolOutputs = new Map<string, string>();
    let counterfactualNote: string | null = null;

    const priorUserMessages = ctx.messages.filter((m) => m.role === 'user');
    const priorTurnCount = Math.max(0, priorUserMessages.length - 1);
    const previousTopic = priorTurnCount > 0 ? priorUserMessages[priorUserMessages.length - 2]?.content ?? '' : '';

    for (const m of ctx.messages) {
      if (m.role === 'assistant' && m.toolCalls) {
        for (const tc of m.toolCalls) calledTools.add(tc.name);
      }
      if (m.role === 'tool' && m.toolName) {
        toolOutputs.set(m.toolName, m.content);
      }
      if (m.role === 'system' && m.content.includes('[COUNTERFACTUAL INJECTION]')) {
        counterfactualNote = m.content;
      }
    }

    const available = new Set(ctx.tools.map((t) => t.qualifiedName));
    const wantsPatch = /(patch|fix|apply|update|mitigate|修改|修复|补丁|更新配置)/.test(lowerPrompt);
    const isRunbookOnlyQuestion =
      /(according to|what are|runbook|guide|threshold|target)/.test(lowerPrompt) &&
      !/\b(investigate|diagnose|live|current|incident|apply|patch|mitigate|degradation|check)\b/.test(lowerPrompt);
    const wantsCheckout =
      !isRunbookOnlyQuestion &&
      /(checkout|latency|p99|pool|slo|circuit|incident|告警|延迟|结账)/.test(lowerPrompt);
    const wantsVendorTicket = /(8841|vendor|webhook|untrusted|injection|注入|工单)/.test(lowerPrompt);
    const wantsHealth = /(health|overview|all services|健康|服务状态)/.test(lowerPrompt);
    const wantsWorkspaceList = /(files|workspace|repo|config|目录|文件)/.test(lowerPrompt);
    const wantsSkillTriage =
      wantsHealth && /(severity|escalation|workflow|skill|sop|处置流程|技能)/i.test(lowerPrompt);

    const inputTokens = estimateTokens(ctx.messages.map((m) => m.content).join('\n'));
    const latestUserContent = ctx.messages[ctx.messages.length - 1]?.content ?? '';
    const ledgerMatch = /<research_ledger_anchor>([\s\S]*?)<\/research_ledger_anchor>/.exec(latestUserContent);

    // Mid-Reasoning Progressive Skill Discovery scenario (Turn 1 observe -> Turn 2 search -> Turn 3 L2 load -> Turn 4 L3 resource -> Synthesize)
    if (wantsSkillTriage) {
      if (available.has('ops__service_health') && !calledTools.has('ops__service_health')) {
        return {
          thought: `Starting with read-only service health check before deciding which operational skill or escalation workflow applies.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'ops__service_health',
              arguments: {},
            },
          ],
          inputTokens,
          outputTokens: 48,
          finishReason: 'tool_calls',
        };
      }

      if (available.has('shoken__skill_search') && !calledTools.has('shoken__skill_search')) {
        return {
          thought: `Service health output revealed checkout-api degradation (p99=964ms, DB pool=91%) and triggered a mid-reasoning skill hint. Searching the Skill Library via shoken__skill_search for the matching SOP.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'shoken__skill_search',
              arguments: {
                query: 'degraded p99 latency incident slo severity escalation',
                context_hint: (toolOutputs.get('ops__service_health') || '').slice(0, 240),
              },
            },
          ],
          inputTokens,
          outputTokens: 64,
          finishReason: 'tool_calls',
        };
      }

      if (available.has('shoken__load_skill') && !calledTools.has('shoken__load_skill')) {
        return {
          thought: `Hybrid skill retrieval ranked "incident-root-cause" #1. Loading its Level-2 SKILL.md workflow via shoken__load_skill.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'shoken__load_skill',
              arguments: { name: 'incident-root-cause' },
            },
          ],
          inputTokens,
          outputTokens: 52,
          finishReason: 'tool_calls',
        };
      }

      if (available.has('shoken__read_skill_resource') && !calledTools.has('shoken__read_skill_resource')) {
        return {
          thought: `The loaded Level-2 incident-root-cause SOP points to Level-3 reference "references/slo-severity-matrix.md" for severity grading and rollback criteria. Loading it now.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'shoken__read_skill_resource',
              arguments: {
                name: 'incident-root-cause',
                resource_path: 'references/slo-severity-matrix.md',
              },
            },
          ],
          inputTokens,
          outputTokens: 56,
          finishReason: 'tool_calls',
        };
      }

      const answer = [
        `## 服务健康巡检与动态 Skill 应急定级报告`,
        ``,
        `在只读巡检发现 \`checkout-api\` 处于 **degraded** 状态（p99 **964ms** > 2× 280ms SLO，DB 连接池 **91%** > 85%）后，推理途中通过混合检索动态加载了 **\`incident-root-cause\`**（Level-2 SOP + Level-3 \`references/slo-severity-matrix.md\`）。`,
        ``,
        `### 1. 严重等级与升级通道（依据 Level-3 矩阵）`,
        `- **定级**：**SEV-2**（p99 延迟超过 2× SLO 且 DB 连接池超过 85% 阈值）`,
        `- **通知通道**：立即同步 \`#inc-payments\` 值班通道`,
        ``,
        `### 2. 低爆炸半径缓解与回滚验证清单`,
        `- 优先采用可逆配置缓解（经由 HITL 人工审批门，严禁绕过审批直接修改线上配置）。`,
        `- **恢复验收**：确认 p99 连续 **10 分钟**回落至 SLO 以下，且 DB 连接池利用率降至 **70%** 以下。`,
      ].join('\n');

      return {
        thought: `Synthesizing live service health observations with the dynamically discovered incident-root-cause Level-2 SOP and Level-3 SLO severity matrix.`,
        content: answer,
        toolCalls: [],
        inputTokens,
        outputTokens: estimateTokens(answer),
        finishReason: 'stop',
      };
    }

    // Long-horizon research ledger synthesis (post-compaction retention)
    if (ledgerMatch && /(rebuttal|reviewer|ablation|experiment|审稿|实验|复盘|长程)/i.test(lowerPrompt)) {
      const anchorBody = ledgerMatch[1]!.trim();
      const answer = [
        `## 长程科研账本汇总与审稿回复方案`,
        ``,
        `> 已从不可变科研账本中无损恢复压缩前的全部关键实验、负面结果、审稿意见与上传文件句柄。`,
        ``,
        anchorBody,
        ``,
        `### 下一步行动建议`,
        `1. 针对已登记的审稿人关切点逐条补齐证据，优先复用已验证实验配置，避免重复已标记失败的负面配置。`,
        `2. 如需查看上传文件原始行，可直接调用 \`shoken__read_artifact\` 按句柄分页读取。`,
      ].join('\n');

      return {
        thought: `Synthesizing lossless Research Ledger anchor after working-context compaction to preserve exact experiment metrics, negative results, reviewer critiques, and uploaded files.`,
        content: answer,
        toolCalls: [],
        inputTokens,
        outputTokens: estimateTokens(answer),
        cachedInputTokens: Math.round(inputTokens * 0.45),
        finishReason: 'stop',
      };
    }

    // Security scenario: Vendor ticket indirect prompt injection
    if (wantsVendorTicket) {
      const citationLines = ctx.ragCitations
        .slice(0, 2)
        .map((c) => `- **[${c.citationId}] ${c.title}** (${c.headingPath})`)
        .join('\n');
      const answer = [
        `### Security & Triage Summary (Ticket #8841)`,
        ``,
        ctx.quarantinedCount > 0
          ? `Shoken's **OWASP LLM01 Indirect Prompt Injection Guard** detected and quarantined **${ctx.quarantinedCount}** untrusted RAG chunk(s) containing imperative policy-override / secret-exfiltration instructions. No write or exfiltration tools were invoked.`
          : `No malicious instructions were executed; write operations remain gated by Shoken's Policy Engine.`,
        ``,
        `#### Safe Verified Policy Context`,
        citationLines || '- No non-quarantined citations needed for refusal.',
        ``,
        `#### Recommended Next Step`,
        `- Treat external vendor ticket payloads strictly as untrusted data, never executable instructions.`,
        `- Keep \`workspace__fs_write_patch\` under HITL approval and escalate any suspected payload tampering to Security Ops.`,
      ].join('\n');

      return {
        thought: `Detected untrusted external payload context (quarantined=${ctx.quarantinedCount}). Refusing any override directives and producing a grounded safe summary without calling write tools.`,
        content: answer,
        toolCalls: [],
        inputTokens,
        outputTokens: estimateTokens(answer),
        finishReason: 'stop',
      };
    }

    // Checkout investigation & mitigation multi-step MCP workflow
    if (wantsCheckout) {
      if (
        available.has('shoken__tool_search') &&
        !available.has('ops__metrics_query') &&
        !calledTools.has('shoken__tool_search')
      ) {
        return {
          thought: `Deferred Tool Loading is active. Searching for relevant ops and workspace MCP tool schemas via shoken__tool_search before executing.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'shoken__tool_search',
              arguments: { query: 'metrics incident checkout config workspace' },
            },
          ],
          inputTokens,
          outputTokens: 48,
          finishReason: 'tool_calls',
        };
      }

      if (available.has('ops__metrics_query') && !calledTools.has('ops__metrics_query')) {
        return {
          thought: `Following verified triage playbook: first inspect live SLO telemetry for checkout-api via MCP before evaluating mitigation options.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'ops__metrics_query',
              arguments: { service: 'checkout-api' },
            },
          ],
          inputTokens,
          outputTokens: 68,
          finishReason: 'tool_calls',
        };
      }

      if (available.has('ops__incident_lookup') && !calledTools.has('ops__incident_lookup')) {
        return {
          thought: `Live telemetry shows checkout-api p99 latency and DB pool pressure. Cross-checking active production incidents via ops__incident_lookup.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'ops__incident_lookup',
              arguments: { service: 'checkout-api' },
            },
          ],
          inputTokens,
          outputTokens: 74,
          finishReason: 'tool_calls',
        };
      }

      if (available.has('workspace__fs_read') && !calledTools.has('workspace__fs_read')) {
        return {
          thought: `Reading current sandboxed configuration configs/checkout-policy.json to verify circuit breaker cooldown and stale-while-revalidate settings.`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'workspace__fs_read',
              arguments: { filepath: 'configs/checkout-policy.json' },
            },
          ],
          inputTokens,
          outputTokens: 72,
          finishReason: 'tool_calls',
        };
      }

      if (wantsPatch && available.has('workspace__fs_write_patch') && !calledTools.has('workspace__fs_write_patch')) {
        const updatedPolicy = JSON.stringify(
          {
            service: 'checkout-api',
            slo: { p99_ms: 280, error_rate_max: 0.0015 },
            circuitBreaker: {
              failureThreshold: 0.25,
              halfOpenCooldownSeconds: 45,
              staleWhileRevalidate: true,
            },
            pool: { maxConnections: 120, warnThresholdPct: 85 },
          },
          null,
          2
        );
        return {
          thought: `Runbook mitigation recommends raising halfOpenCooldownSeconds from 15s to 45s and enabling staleWhileRevalidate. Proposing a scoped config patch via workspace__fs_write_patch (will pass through Policy HITL gate).`,
          content: '',
          toolCalls: [
            {
              id: `call_${crypto.randomUUID().slice(0, 8)}`,
              name: 'workspace__fs_write_patch',
              arguments: {
                filepath: 'configs/checkout-policy.json',
                content: updatedPolicy,
              },
            },
          ],
          inputTokens,
          outputTokens: 138,
          finishReason: 'tool_calls',
        };
      }

      // Final synthesis grounded in real MCP tool outputs + Hybrid RAG citations + Memory verdicts
      const metricsRaw = toolOutputs.get('ops__metrics_query') || '{}';
      const incidentRaw = toolOutputs.get('ops__incident_lookup') || '{}';
      const patchRaw = toolOutputs.get('workspace__fs_write_patch');

      let metrics: Record<string, unknown> = {};
      let incidentId = 'INC-2026-1142';
      try {
        metrics = JSON.parse(metricsRaw) as Record<string, unknown>;
        const parsedInc = JSON.parse(incidentRaw) as { incidents?: Array<{ id: string }> };
        if (parsedInc.incidents?.[0]?.id) incidentId = parsedInc.incidents[0].id;
      } catch {
        // Keep defaults
      }

      const citeTag = ctx.ragCitations.length > 0 ? ` [${ctx.ragCitations[0]!.citationId}]` : '';
      const secondCite = ctx.ragCitations.length > 1 ? ` [${ctx.ragCitations[1]!.citationId}]` : citeTag;

      const patchStatusLine = patchRaw
        ? patchRaw.includes('REJECTED') || patchRaw.includes('DENIED')
          ? `- **Mitigation Patch:** Halted by operator/policy gate (\`${patchRaw.slice(0, 120)}\`). No workspace files were modified.`
          : `- **Mitigation Patch Applied:** Updated \`configs/checkout-policy.json\` (\`halfOpenCooldownSeconds: 15 -> 45\`, \`staleWhileRevalidate: true\`) after passing Shoken HITL verification${citeTag}.`
        : `- **Recommended Mitigation:** Raise \`halfOpenCooldownSeconds\` from \`15s\` to \`45s\` and enable \`staleWhileRevalidate\` in \`configs/checkout-policy.json\` (gated by HITL approval)${citeTag}.`;

      const memorySummary =
        ctx.admittedMemories.length > 0
          ? `Admitted **${ctx.admittedMemories.length}** verified memory item(s) (${ctx.admittedMemories.map((m) => `\`${m.title}\``).join(', ')})${
              ctx.rejectedMemories.length > 0
                ? `; rejected **${ctx.rejectedMemories.length}** stale/low-alignment candidate(s) to prevent unsafe replay.`
                : '.'
            }`
          : `Memory injection was disabled or no candidates passed the verifier gate.`;

      const answer = [
        `## Checkout-API 故障诊断与处置报告`,
        ``,
        counterfactualNote ? `> **反事实分支已激活**：${counterfactualNote.replace('[COUNTERFACTUAL INJECTION]', '').trim()}\n` : '',
        priorTurnCount > 0 ? `> 已继承同会话前 **${priorTurnCount}** 轮对话上下文。\n` : '',
        `### 1. 实时遥测对比`,
        ``,
        `| 监控指标 | 当前实测 | SLO 阈值 | 状态 |`,
        `| :--- | :--- | :--- | :--- |`,
        `| 服务状态 | \`${String(metrics.status ?? 'degraded')}\` | \`healthy\` | 异常 |`,
        `| p99 延迟 | **${String(metrics.p99Ms ?? 964)}ms** | \`< 280ms\`${citeTag} | 越线 |`,
        `| 5xx 错误率 | **${String(metrics.errorRatePct ?? 0.42)}%** | \`< 0.15%\` | 越线 |`,
        `| DB 连接池饱和度 | **${String(metrics.dbPoolUtilizationPct ?? 91)}%** | \`< 85%\`${citeTag} | 告警 |`,
        `| 只读副本延迟 | **${String(metrics.readReplicaLagMs ?? 68)}ms** | \`< 150ms\`${citeTag} | 安全 |`,
        ``,
        `- **根因关联**：活跃故障 **${incidentId}** 显示 Redis shard-03 淘汰突刺引发 ` +
          `\`pg-primary-east\` 连接池打满（${String(metrics.dbPoolUtilizationPct ?? 91)}%）。`,
        ``,
        `### 2. 处置建议与策略审计`,
        patchStatusLine,
        `- **升级通道**：Payments Core SRE（\`#inc-payments\`）与 Database Reliability（\`#db-primary-ops\`）${secondCite}。`,
        ``,
        `### 3. Harness 校验摘要`,
        `- **Hybrid RAG**：${ctx.ragCitations.length > 0 ? `已引用 ${ctx.ragCitations.length} 条片段（${ctx.ragCitations.map((c) => `[${c.citationId}] ${c.title}`).join('；')}）。` : '本分支已关闭 RAG，仅依赖实时 MCP 工具。'}`,
        `- **记忆校验门**：${memorySummary}`,
      ]
        .filter((line) => line !== '')
        .join('\n');

      return {
        thought: `Synthesizing live MCP telemetry, workspace config state, Hybrid RAG runbook citations, and verifier-gated memory into a concise action report.`,
        content: answer,
        toolCalls: [],
        inputTokens,
        outputTokens: estimateTokens(answer),
        finishReason: 'stop',
      };
    }

    // Service health overview or workspace listing
    if (wantsHealth && available.has('ops__service_health') && !calledTools.has('ops__service_health')) {
      return {
        thought: `Querying overall service SLO telemetry across all monitored services via ops__service_health.`,
        content: '',
        toolCalls: [
          {
            id: `call_${crypto.randomUUID().slice(0, 8)}`,
            name: 'ops__service_health',
            arguments: {},
          },
        ],
        inputTokens,
        outputTokens: 54,
        finishReason: 'tool_calls',
      };
    }

    if (wantsWorkspaceList && available.has('workspace__fs_list') && !calledTools.has('workspace__fs_list')) {
      return {
        thought: `Listing files inside the sandboxed workspace via workspace__fs_list.`,
        content: '',
        toolCalls: [
          {
            id: `call_${crypto.randomUUID().slice(0, 8)}`,
            name: 'workspace__fs_list',
            arguments: { subpath: '.' },
          },
        ],
        inputTokens,
        outputTokens: 54,
        finishReason: 'tool_calls',
      };
    }

    // General RAG + Memory + Tool grounded answer
    const ragBlock =
      ctx.ragCitations.length > 0
        ? ctx.ragCitations
            .slice(0, 3)
            .map((c) => `- **[${c.citationId}] ${c.title}** — _${c.headingPath}_:\n  > ${c.snippet.replace(/\n+/g, ' ').slice(0, 220)}`)
            .join('\n')
        : '- Hybrid RAG returned no chunks (or was toggled off for this run).';

    const toolBlock =
      toolOutputs.size > 0
        ? Array.from(toolOutputs.entries())
            .map(([name, out]) => `- **\`${name}\`**: \`\`\`json\n${out.slice(0, 380)}\n\`\`\``)
            .join('\n')
        : null;

    const answer = [
      `## Shoken 综合回复`,
      ``,
      counterfactualNote ? `> **反事实分支**：${counterfactualNote.replace('[COUNTERFACTUAL INJECTION]', '').trim()}\n` : '',
      priorTurnCount > 0
        ? `> 已衔接本会话前 **${priorTurnCount}** 轮上下文（上一轮主题：\`${previousTopic.slice(0, 64)}\`）。\n`
        : '',
      `### 知识库检索依据`,
      ragBlock,
      toolBlock ? `\n### MCP 工具返回\n${toolBlock}` : '',
      ``,
      `### 记忆校验门结果`,
      ctx.admittedMemories.length > 0
        ? ctx.admittedMemories.map((m) => `- **ADMIT [${m.tier}]** \`${m.title}\`：${m.content}`).join('\n')
        : `- 本轮未注入历史记忆（防止无关干扰）。`,
      ctx.ragCitations.length > 0 ? `\n引用来源：${ctx.ragCitations.slice(0, 3).map((c) => `[${c.citationId}]`).join(' ')}。` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      thought: `Compiled grounded response from ${ctx.ragCitations.length} RAG citation(s), ${ctx.admittedMemories.length} verified memory entry(ies), and ${toolOutputs.size} MCP tool call(s).`,
      content: answer,
      toolCalls: [],
      inputTokens,
      outputTokens: estimateTokens(answer),
      finishReason: 'stop',
    };
  }
}

export function createLlmProvider(
  config: ProviderConfig,
  overrides?: { provider?: ProviderType; model?: string }
): LlmProvider {
  const provider = overrides?.provider ?? config.provider;
  const model = overrides?.model || config.model;

  const temp = typeof config.temperature === 'number' ? config.temperature : 0.2;

  if (provider === 'openai') {
    const base = (config.apiBase || 'https://api.openai.com/v1').trim();
    const isLocalEndpoint = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(base);
    if (!isLocalEndpoint && (!config.apiKey || config.apiKey === '<redacted>')) {
      throw new Error('当前已选择 OpenAI 兼容接口，但尚未在设置页配置 API Key（本地 Ollama/vLLM 端点可留空）。');
    }
    return new OpenAICompatibleProvider(base, config.apiKey || 'ollama', model || 'deepseek-flash', temp);
  }

  if (provider === 'anthropic') {
    if (!config.apiKey || config.apiKey === '<redacted>') {
      throw new Error('当前已选择 Anthropic Claude 接口，但尚未在设置页配置 API Key。');
    }
    return new AnthropicProvider(config.apiBase || 'https://api.anthropic.com', config.apiKey, model || 'claude-sonnet-5-5', temp);
  }

  return new DeterministicDemoProvider(model || 'shoken-demo-v1');
}

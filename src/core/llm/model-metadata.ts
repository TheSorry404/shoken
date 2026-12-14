import type { ProviderType } from '../types.js';

export type ContextWindowSource = 'api' | 'catalog';

export interface ModelContextMetadata {
  contextWindow?: number;
  maxOutputTokens?: number;
  source: ContextWindowSource;
}

const MIN_CONTEXT_TOKENS = 4096;
const MAX_CONTEXT_TOKENS = 2_000_000;

function toValidContextWindow(val: unknown): number | undefined {
  const n = typeof val === 'string' ? Number(val) : typeof val === 'number' ? val : NaN;
  if (!Number.isFinite(n)) return undefined;
  const rounded = Math.round(n);
  if (rounded < MIN_CONTEXT_TOKENS || rounded > MAX_CONTEXT_TOKENS) return undefined;
  return rounded;
}

function toValidOutputTokens(val: unknown): number | undefined {
  const n = typeof val === 'string' ? Number(val) : typeof val === 'number' ? val : NaN;
  if (!Number.isFinite(n)) return undefined;
  const rounded = Math.round(n);
  if (rounded < 256 || rounded > 512_000) return undefined;
  return rounded;
}

/**
 * Extracts context window & max output token metadata from heterogeneous
 * OpenAI-compatible / vLLM / OpenRouter / Groq / Moonshot / SiliconFlow / Anthropic model objects.
 */
export function extractModelMetadataFromObject(raw: unknown): ModelContextMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const topProvider =
    obj.top_provider && typeof obj.top_provider === 'object'
      ? (obj.top_provider as Record<string, unknown>)
      : null;
  const limits =
    obj.limits && typeof obj.limits === 'object' ? (obj.limits as Record<string, unknown>) : null;
  const architecture =
    obj.architecture && typeof obj.architecture === 'object'
      ? (obj.architecture as Record<string, unknown>)
      : null;

  // Ordered by specificity across OpenRouter, Moonshot, vLLM, Groq, Gemini, llama.cpp, Anthropic, LiteLLM
  const ctxCandidates: unknown[] = [
    obj.context_length,
    obj.max_model_len,
    obj.context_window,
    obj.max_context_length,
    obj.max_context_tokens,
    obj.max_input_tokens,
    obj.input_token_limit,
    obj.inputTokenLimit,
    obj.n_ctx,
    topProvider?.context_length,
    limits?.context,
    limits?.context_window,
    limits?.max_input_tokens,
    architecture?.context_length,
  ];

  let contextWindow: number | undefined;
  for (const cand of ctxCandidates) {
    const parsed = toValidContextWindow(cand);
    if (parsed !== undefined) {
      contextWindow = parsed;
      break;
    }
  }

  // Some proxies expose `max_tokens` for context length only when >= 16384 and no explicit output-only key is absent
  if (contextWindow === undefined && obj.max_tokens !== undefined) {
    const maybe = toValidContextWindow(obj.max_tokens);
    if (maybe !== undefined && maybe >= 16384) {
      contextWindow = maybe;
    }
  }

  const outCandidates: unknown[] = [
    obj.max_completion_tokens,
    obj.max_output_tokens,
    obj.output_token_limit,
    obj.outputTokenLimit,
    topProvider?.max_completion_tokens,
    limits?.output,
    limits?.max_output_tokens,
  ];
  let maxOutputTokens: number | undefined;
  for (const cand of outCandidates) {
    const parsed = toValidOutputTokens(cand);
    if (parsed !== undefined) {
      maxOutputTokens = parsed;
      break;
    }
  }

  if (contextWindow === undefined && maxOutputTokens === undefined) return null;
  return {
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    source: 'api',
  };
}

/**
 * Curated fallback catalog for mainstream models whose /models endpoints omit `context_length`
 * (e.g. OpenAI & Anthropic official endpoints). Always lower priority than live API metadata.
 */
const MODEL_CONTEXT_PATTERNS: Array<{ re: RegExp; contextWindow: number; maxOutputTokens?: number }> = [
  // Explicit suffix hints like -1m, -256k, -128k, -32k, -8k
  { re: /(?:^|[-_/])2m(?:$|[-_/])/i, contextWindow: 2_000_000 },
  { re: /(?:^|[-_/])1m(?:$|[-_/])/i, contextWindow: 1_000_000 },
  { re: /(?:^|[-_/])512k(?:$|[-_/])/i, contextWindow: 524_288 },
  { re: /(?:^|[-_/])256k(?:$|[-_/])/i, contextWindow: 262_144 },
  { re: /(?:^|[-_/])200k(?:$|[-_/])/i, contextWindow: 200_000 },
  { re: /(?:^|[-_/])128k(?:$|[-_/])/i, contextWindow: 131_072 },
  { re: /(?:^|[-_/])64k(?:$|[-_/])/i, contextWindow: 65_536 },
  { re: /(?:^|[-_/])32k(?:$|[-_/])/i, contextWindow: 32_768 },
  { re: /(?:^|[-_/])16k(?:$|[-_/])/i, contextWindow: 16_384 },
  { re: /(?:^|[-_/])8k(?:$|[-_/])/i, contextWindow: 8_192 },

  // Moonshot / Kimi
  { re: /(?:^|\/)(?:kimi-)?k3(?:\.\d+)?/i, contextWindow: 1_000_000, maxOutputTokens: 65_536 },
  { re: /(?:^|\/)(?:kimi-)?k2(?:\.\d+)?/i, contextWindow: 262_144, maxOutputTokens: 32_768 },
  { re: /kimi-latest/i, contextWindow: 131_072 },

  // Anthropic Claude
  { re: /claude-(?:opus|sonnet|haiku)-[45]/i, contextWindow: 200_000, maxOutputTokens: 64_000 },
  { re: /claude-3[.-][57]/i, contextWindow: 200_000, maxOutputTokens: 8_192 },
  { re: /claude-3/i, contextWindow: 200_000, maxOutputTokens: 4_096 },

  // OpenAI GPT / o-series
  { re: /(?:^|\/)gpt-6/i, contextWindow: 1_000_000, maxOutputTokens: 65_536 },
  { re: /(?:^|\/)gpt-5/i, contextWindow: 400_000, maxOutputTokens: 128_000 },
  { re: /(?:^|\/)gpt-4\.1/i, contextWindow: 1_047_576, maxOutputTokens: 32_768 },
  { re: /(?:^|\/)gpt-4o/i, contextWindow: 128_000, maxOutputTokens: 16_384 },
  { re: /(?:^|\/)gpt-4-turbo/i, contextWindow: 128_000, maxOutputTokens: 4_096 },
  { re: /(?:^|\/)o[134](?:-|$)/i, contextWindow: 200_000, maxOutputTokens: 100_000 },

  // Google Gemini
  { re: /gemini-[23](?:\.\d+)?/i, contextWindow: 1_048_576, maxOutputTokens: 65_536 },
  { re: /gemini-1\.5-pro/i, contextWindow: 2_000_000, maxOutputTokens: 8_192 },
  { re: /gemini-1\.5-flash/i, contextWindow: 1_048_576, maxOutputTokens: 8_192 },

  // DeepSeek
  { re: /deepseek-(?:v[34]|r1|chat|reasoner|flash|coder)/i, contextWindow: 131_072, maxOutputTokens: 16_384 },

  // Alibaba Qwen
  { re: /qwen-?long/i, contextWindow: 1_000_000 },
  { re: /qwen3(?:\.\d+)?/i, contextWindow: 262_144, maxOutputTokens: 32_768 },
  { re: /qwen-?(?:max|plus|turbo|2\.5|coder)/i, contextWindow: 131_072, maxOutputTokens: 8_192 },

  // Zhipu GLM
  { re: /glm-?[45]/i, contextWindow: 131_072, maxOutputTokens: 16_384 },

  // xAI Grok
  { re: /grok-4/i, contextWindow: 256_000 },
  { re: /grok-3/i, contextWindow: 131_072 },

  // MiniMax / Doubao / Hunyuan
  { re: /minimax-(?:m[12]|text-01)/i, contextWindow: 1_000_000 },
  { re: /doubao/i, contextWindow: 131_072 },
  { re: /hunyuan/i, contextWindow: 131_072 },

  // Meta Llama / Mistral
  { re: /llama-?4/i, contextWindow: 1_048_576 },
  { re: /llama-?3\.[123]/i, contextWindow: 131_072 },
  { re: /mistral-large|codestral/i, contextWindow: 131_072 },
];

export function lookupCatalogModelMetadata(modelId: string): ModelContextMetadata | null {
  const trimmed = modelId.trim();
  if (!trimmed) return null;
  for (const item of MODEL_CONTEXT_PATTERNS) {
    if (item.re.test(trimmed)) {
      return {
        contextWindow: item.contextWindow,
        ...(item.maxOutputTokens !== undefined ? { maxOutputTokens: item.maxOutputTokens } : {}),
        source: 'catalog',
      };
    }
  }
  return null;
}

/**
 * Extracts `model_info["<arch>.context_length"]` from Ollama's `/api/show` JSON response.
 */
export function extractOllamaShowContextWindow(raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const info = obj.model_info && typeof obj.model_info === 'object'
    ? (obj.model_info as Record<string, unknown>)
    : null;
  if (info) {
    for (const [k, v] of Object.entries(info)) {
      if (k.endsWith('.context_length') || k === 'context_length') {
        const parsed = toValidContextWindow(v);
        if (parsed !== undefined) return parsed;
      }
    }
  }
  return toValidContextWindow(obj.context_length);
}

function buildAuthHeaders(protocol: ProviderType, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (protocol === 'anthropic') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function matchesModelId(candidateId: string, targetModel: string): boolean {
  const a = candidateId.trim().toLowerCase();
  const b = targetModel.trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  // Match stripped vendor prefix (e.g. "moonshotai/kimi-k2" vs "kimi-k2")
  const aShort = a.includes('/') ? a.split('/').pop()! : a;
  const bShort = b.includes('/') ? b.split('/').pop()! : b;
  return aShort === bShort;
}

/**
 * Probes live provider metadata endpoints to discover the model's context window:
 * 1) `GET /models/<model>` (or `/v1/models/<model>` for Anthropic)
 * 2) `GET /models` list lookup (for OpenRouter, vLLM, Moonshot, SiliconFlow, Groq, proxies)
 * 3) Ollama `POST <origin>/api/show` fallback for local Ollama endpoints
 * 4) Curated model catalog fallback when the provider API omits context_length
 * Never throws; returns null cleanly if nothing can be determined.
 */
export async function probeModelContextMetadata(input: {
  protocol: ProviderType;
  apiBase: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}): Promise<ModelContextMetadata | null> {
  const targetModel = input.model.trim();
  if (!targetModel) return null;
  if (input.protocol === 'demo') {
    return { contextWindow: 128_000, maxOutputTokens: 8_192, source: 'catalog' };
  }

  const base = input.apiBase.trim().replace(/\/+$/, '');
  const timeoutMs = input.timeoutMs ?? 4500;
  const headers = buildAuthHeaders(input.protocol, input.apiKey);

  if (base) {
    const modelsBase = input.protocol === 'anthropic' ? `${base}/v1/models` : `${base}/models`;

    // 1) Try direct single-model endpoint GET /models/<model>
    try {
      const res = await fetch(`${modelsBase}/${encodeURIComponent(targetModel)}`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        const payload = await res.json().catch(() => null);
        const directMeta = extractModelMetadataFromObject(payload);
        if (directMeta?.contextWindow) return directMeta;
      }
    } catch {
      // Fall through to /models list
    }

    // 2) Try GET /models list and locate matching model entry
    try {
      const res = await fetch(modelsBase, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          data?: Array<Record<string, unknown>>;
          models?: Array<Record<string, unknown>>;
        } | null;
        const list = payload?.data ?? payload?.models ?? [];
        const match = list.find((item) => {
          const id = String(item.id ?? item.name ?? '');
          return matchesModelId(id, targetModel);
        });
        if (match) {
          const listMeta = extractModelMetadataFromObject(match);
          if (listMeta?.contextWindow) return listMeta;
        }
      }
    } catch {
      // Fall through
    }

    // 3) Try Ollama native POST /api/show if base looks like local/Ollama endpoint
    try {
      const parsed = new URL(base);
      const looksLikeOllama =
        parsed.port === '11434' ||
        /ollama/i.test(parsed.hostname) ||
        /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i.test(parsed.hostname);
      if (looksLikeOllama && input.protocol === 'openai') {
        const showRes = await fetch(`${parsed.origin}/api/show`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: targetModel }),
          signal: AbortSignal.timeout(Math.min(timeoutMs, 3000)),
        });
        if (showRes.ok) {
          const showData = await showRes.json().catch(() => null);
          const ollamaCtx = extractOllamaShowContextWindow(showData);
          if (ollamaCtx) {
            return { contextWindow: ollamaCtx, source: 'api' };
          }
        }
      }
    } catch {
      // Fall through to catalog
    }
  }

  // 4) Curated catalog fallback when provider omits context length in /models
  return lookupCatalogModelMetadata(targetModel);
}

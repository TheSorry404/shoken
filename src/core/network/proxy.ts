import { execFileSync } from 'node:child_process';
import {
  Agent,
  EnvHttpProxyAgent,
  fetch as undiciFetch,
  setGlobalDispatcher,
  type Dispatcher,
} from 'undici';
import type { ProxyMode } from '../types.js';

export const DEFAULT_PROXY_BYPASS = 'localhost,127.0.0.1,::1,local.shoken.app';

export interface NetworkProxyConfig {
  proxyMode: ProxyMode;
  proxyUrl: string;
  proxyBypass: string;
}

export interface DetectedSystemProxy {
  source: 'env' | 'windows' | 'macos' | 'none';
  httpProxy: string | null;
  httpsProxy: string | null;
  noProxy: string;
}

export interface EffectiveNetworkProxyStatus {
  mode: ProxyMode;
  active: boolean;
  source: 'direct' | 'custom' | 'env' | 'windows' | 'macos' | 'none';
  httpProxy: string | null;
  httpsProxy: string | null;
  displayProxyUrl: string | null;
  noProxy: string;
  detectedSystemProxy: {
    source: DetectedSystemProxy['source'];
    displayUrl: string | null;
  };
  error?: string;
}

export interface NetworkProxyTestResult {
  ok: boolean;
  targetUrl: string;
  statusCode?: number;
  latencyMs: number;
  viaProxy: boolean;
  proxyDisplayUrl: string | null;
  error?: string;
}

let activeGlobalDispatcher: Dispatcher | null = null;
let currentEffectiveStatus: EffectiveNetworkProxyStatus | null = null;

export function maskProxyUrlForDisplay(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.username || u.password) {
      const user = u.username ? `${decodeURIComponent(u.username)}:` : '';
      return `${u.protocol}//${user}****@${u.host}`;
    }
    return `${u.protocol}//${u.host}`;
  } catch {
    return raw;
  }
}

export function normalizeProxyUrl(
  raw: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: '代理地址不能为空（例如 http://127.0.0.1:7890）' };
  }
  if (/^socks[45]h?:\/\//i.test(trimmed)) {
    return {
      ok: false,
      error:
        '暂不支持 socks:// 协议；Clash / v2rayN / Sing-box 等客户端请在同混合端口填写 http://127.0.0.1:<端口>',
    };
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: `不支持的代理协议 "${parsed.protocol}"，请使用 http:// 或 https://` };
    }
    if (!parsed.hostname) {
      return { ok: false, error: '代理地址缺少主机名' };
    }
    return { ok: true, url: parsed.toString().replace(/\/+$/, '') };
  } catch {
    return { ok: false, error: `代理地址格式无效："${trimmed}"` };
  }
}

export function isHostBypassed(hostname: string, noProxy: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().trim();
  if (!host || !noProxy) return false;
  for (const raw of noProxy.split(/[,;\s]+/)) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === '*') return true;
    const rule = token.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1').replace(/:\d+$/, '');
    if (!rule) continue;
    if (rule.startsWith('.')) {
      const bare = rule.slice(1);
      if (host === bare || host.endsWith(rule)) return true;
    } else if (host === rule || host.endsWith(`.${rule}`)) {
      return true;
    }
  }
  return false;
}

export function mergeNoProxyList(...lists: Array<string | null | undefined>): string {
  const items: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const raw of list.split(/[,;\s]+/)) {
      const token = raw.trim();
      if (!token) continue;
      if (token.toLowerCase() === '<local>') {
        for (const loc of ['localhost', '127.0.0.1', '::1', 'local.shoken.app']) {
          if (!seen.has(loc)) {
            seen.add(loc);
            items.push(loc);
          }
        }
        continue;
      }
      const key = token.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        items.push(token);
      }
    }
  }
  return items.join(',');
}

function parseWindowsProxyServer(raw: string): { httpProxy: string | null; httpsProxy: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { httpProxy: null, httpsProxy: null };
  if (!trimmed.includes('=')) {
    const norm = normalizeProxyUrl(trimmed);
    return norm.ok ? { httpProxy: norm.url, httpsProxy: norm.url } : { httpProxy: null, httpsProxy: null };
  }
  let httpProxy: string | null = null;
  let httpsProxy: string | null = null;
  for (const part of trimmed.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const scheme = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (!val) continue;
    const norm = normalizeProxyUrl(val);
    if (!norm.ok) continue;
    if (scheme === 'http') httpProxy = norm.url;
    if (scheme === 'https') httpsProxy = norm.url;
  }
  if (!httpsProxy && httpProxy) httpsProxy = httpProxy;
  if (!httpProxy && httpsProxy) httpProxy = httpsProxy;
  return { httpProxy, httpsProxy };
}

export function detectSystemProxy(env: NodeJS.ProcessEnv = process.env): DetectedSystemProxy {
  // 1. Explicit environment variables take precedence
  const envHttps = (env.HTTPS_PROXY || env.https_proxy || '').trim();
  const envHttp = (env.HTTP_PROXY || env.http_proxy || '').trim();
  const envAll = (env.ALL_PROXY || env.all_proxy || '').trim();
  const envNo = (env.NO_PROXY || env.no_proxy || '').trim();

  const pickValid = (candidate: string): string | null => {
    if (!candidate) return null;
    const norm = normalizeProxyUrl(candidate);
    return norm.ok ? norm.url : null;
  };

  const resolvedHttp = pickValid(envHttp) || pickValid(envHttps) || pickValid(envAll);
  const resolvedHttps = pickValid(envHttps) || pickValid(envHttp) || pickValid(envAll);
  if (resolvedHttp || resolvedHttps) {
    return {
      source: 'env',
      httpProxy: resolvedHttp,
      httpsProxy: resolvedHttps,
      noProxy: mergeNoProxyList(DEFAULT_PROXY_BYPASS, envNo),
    };
  }

  // 2. Windows Internet Settings registry (Clash Verge / v2rayN / Mihomo / system proxy)
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'reg',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
        { encoding: 'utf8', timeout: 1500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const enabledMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out);
      const enabled = enabledMatch ? parseInt(enabledMatch[1]!, 16) === 1 : false;
      if (enabled) {
        const serverMatch = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(out);
        const overrideMatch = /ProxyOverride\s+REG_SZ\s+(.+)/i.exec(out);
        const parsed = parseWindowsProxyServer(serverMatch?.[1] ?? '');
        if (parsed.httpProxy || parsed.httpsProxy) {
          return {
            source: 'windows',
            httpProxy: parsed.httpProxy,
            httpsProxy: parsed.httpsProxy,
            noProxy: mergeNoProxyList(DEFAULT_PROXY_BYPASS, overrideMatch?.[1] ?? ''),
          };
        }
      }
    } catch {
      // ignore registry read failures
    }
  }

  // 3. macOS scutil --proxy
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('scutil', ['--proxy'], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const getVal = (key: string): string => {
        const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm').exec(out);
        return m ? m[1]!.trim() : '';
      };
      let httpProxy: string | null = null;
      let httpsProxy: string | null = null;
      if (getVal('HTTPEnable') === '1' && getVal('HTTPProxy') && getVal('HTTPPort')) {
        httpProxy = `http://${getVal('HTTPProxy')}:${getVal('HTTPPort')}`;
      }
      if (getVal('HTTPSEnable') === '1' && getVal('HTTPSProxy') && getVal('HTTPSPort')) {
        httpsProxy = `http://${getVal('HTTPSProxy')}:${getVal('HTTPSPort')}`;
      }
      if (httpProxy || httpsProxy) {
        return {
          source: 'macos',
          httpProxy: httpProxy || httpsProxy,
          httpsProxy: httpsProxy || httpProxy,
          noProxy: DEFAULT_PROXY_BYPASS,
        };
      }
    } catch {
      // ignore scutil failures
    }
  }

  return {
    source: 'none',
    httpProxy: null,
    httpsProxy: null,
    noProxy: DEFAULT_PROXY_BYPASS,
  };
}

export function resolveEffectiveProxy(
  cfg: Partial<NetworkProxyConfig>,
  env: NodeJS.ProcessEnv = process.env
): EffectiveNetworkProxyStatus {
  const mode: ProxyMode =
    cfg.proxyMode === 'system' || cfg.proxyMode === 'custom' || cfg.proxyMode === 'direct'
      ? cfg.proxyMode
      : 'direct';
  const detected = detectSystemProxy(env);
  const detectedSummary = {
    source: detected.source,
    displayUrl: maskProxyUrlForDisplay(detected.httpsProxy || detected.httpProxy),
  };

  if (mode === 'direct') {
    return {
      mode: 'direct',
      active: false,
      source: 'direct',
      httpProxy: null,
      httpsProxy: null,
      displayProxyUrl: null,
      noProxy: mergeNoProxyList(DEFAULT_PROXY_BYPASS, cfg.proxyBypass),
      detectedSystemProxy: detectedSummary,
    };
  }

  if (mode === 'custom') {
    const norm = normalizeProxyUrl(cfg.proxyUrl || '');
    if (!norm.ok) {
      return {
        mode: 'custom',
        active: false,
        source: 'none',
        httpProxy: null,
        httpsProxy: null,
        displayProxyUrl: null,
        noProxy: mergeNoProxyList(DEFAULT_PROXY_BYPASS, cfg.proxyBypass),
        detectedSystemProxy: detectedSummary,
        error: norm.error,
      };
    }
    return {
      mode: 'custom',
      active: true,
      source: 'custom',
      httpProxy: norm.url,
      httpsProxy: norm.url,
      displayProxyUrl: maskProxyUrlForDisplay(norm.url),
      noProxy: mergeNoProxyList(DEFAULT_PROXY_BYPASS, cfg.proxyBypass),
      detectedSystemProxy: detectedSummary,
    };
  }

  // mode === 'system'
  if (detected.httpProxy || detected.httpsProxy) {
    return {
      mode: 'system',
      active: true,
      source: detected.source,
      httpProxy: detected.httpProxy,
      httpsProxy: detected.httpsProxy,
      displayProxyUrl: maskProxyUrlForDisplay(detected.httpsProxy || detected.httpProxy),
      noProxy: mergeNoProxyList(DEFAULT_PROXY_BYPASS, detected.noProxy, cfg.proxyBypass),
      detectedSystemProxy: detectedSummary,
    };
  }

  return {
    mode: 'system',
    active: false,
    source: 'none',
    httpProxy: null,
    httpsProxy: null,
    displayProxyUrl: null,
    noProxy: mergeNoProxyList(DEFAULT_PROXY_BYPASS, cfg.proxyBypass),
    detectedSystemProxy: detectedSummary,
  };
}

function createDispatcherForStatus(status: EffectiveNetworkProxyStatus): Dispatcher {
  if (status.active && (status.httpProxy || status.httpsProxy)) {
    return new EnvHttpProxyAgent({
      httpProxy: status.httpProxy ?? undefined,
      httpsProxy: status.httpsProxy ?? undefined,
      noProxy: status.noProxy || DEFAULT_PROXY_BYPASS,
      headersTimeout: 300_000,
      bodyTimeout: 0,
    });
  }
  return new Agent({
    headersTimeout: 300_000,
    bodyTimeout: 0,
  });
}

/**
 * Installs the appropriate global undici dispatcher for Node's built-in `fetch()`
 * immediately at runtime without requiring a server restart.
 */
export function applyGlobalNetworkProxy(cfg: Partial<NetworkProxyConfig>): EffectiveNetworkProxyStatus {
  const status = resolveEffectiveProxy(cfg);
  const nextDispatcher = createDispatcherForStatus(status);
  const prev = activeGlobalDispatcher;
  setGlobalDispatcher(nextDispatcher);
  activeGlobalDispatcher = nextDispatcher;
  currentEffectiveStatus = status;
  if (prev && prev !== nextDispatcher) {
    void prev.close().catch(() => {});
  }
  return status;
}

export function getEffectiveNetworkProxyStatus(
  cfg?: Partial<NetworkProxyConfig>
): EffectiveNetworkProxyStatus {
  if (cfg) return resolveEffectiveProxy(cfg);
  return currentEffectiveStatus ?? resolveEffectiveProxy({ proxyMode: 'direct', proxyUrl: '', proxyBypass: DEFAULT_PROXY_BYPASS });
}

/**
 * Produces sanitized environment variables for child stdio MCP servers so tools like
 * `research__arxiv_search` and `research__web_fetch` obey the exact same proxy policy.
 */
export function buildChildProxyEnv(
  cfg: Partial<NetworkProxyConfig>,
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const status = resolveEffectiveProxy(cfg, baseEnv);
  const next: NodeJS.ProcessEnv = { ...baseEnv };
  const proxyKeys = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy'];
  for (const k of proxyKeys) {
    delete next[k];
  }
  next.SHOKEN_PROXY_MODE = status.mode;
  next.SHOKEN_PROXY_BYPASS = status.noProxy;

  if (status.active && (status.httpProxy || status.httpsProxy)) {
    const httpVal = status.httpProxy || status.httpsProxy!;
    const httpsVal = status.httpsProxy || status.httpProxy!;
    next.HTTP_PROXY = httpVal;
    next.http_proxy = httpVal;
    next.HTTPS_PROXY = httpsVal;
    next.https_proxy = httpsVal;
    next.NO_PROXY = status.noProxy;
    next.no_proxy = status.noProxy;
    next.NODE_USE_ENV_PROXY = '1';
    next.SHOKEN_PROXY_URL = httpsVal;
  } else {
    delete next.SHOKEN_PROXY_URL;
    next.NODE_USE_ENV_PROXY = '0';
  }
  return next;
}

/** Helper called by child stdio MCP workers (e.g. research-server) at process startup. */
export function applyNetworkProxyFromEnv(env: NodeJS.ProcessEnv = process.env): EffectiveNetworkProxyStatus {
  const modeRaw = (env.SHOKEN_PROXY_MODE || '').trim().toLowerCase();
  const mode: ProxyMode =
    modeRaw === 'custom' || modeRaw === 'system' || modeRaw === 'direct' ? modeRaw : 'direct';
  return applyGlobalNetworkProxy({
    proxyMode: mode,
    proxyUrl: env.SHOKEN_PROXY_URL || env.HTTPS_PROXY || env.HTTP_PROXY || '',
    proxyBypass: env.SHOKEN_PROXY_BYPASS || env.NO_PROXY || DEFAULT_PROXY_BYPASS,
  });
}

/**
 * Probes an HTTP/HTTPS target URL using an isolated dispatcher built from the
 * supplied draft proxy settings (never mutates the active global dispatcher).
 */
export async function testNetworkProxy(
  cfg: Partial<NetworkProxyConfig>,
  targetUrl = 'https://api.github.com'
): Promise<NetworkProxyTestResult> {
  const trimmedTarget = targetUrl.trim() || 'https://api.github.com';
  let parsedTarget: URL;
  try {
    parsedTarget = new URL(trimmedTarget);
    if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
      throw new Error('Only http:// and https:// test URLs are supported');
    }
  } catch (err) {
    return {
      ok: false,
      targetUrl: trimmedTarget,
      latencyMs: 0,
      viaProxy: false,
      proxyDisplayUrl: null,
      error: err instanceof Error ? err.message : 'Invalid target URL',
    };
  }

  const status = resolveEffectiveProxy(cfg);
  if (status.mode === 'custom' && status.error) {
    return {
      ok: false,
      targetUrl: parsedTarget.toString(),
      latencyMs: 0,
      viaProxy: false,
      proxyDisplayUrl: null,
      error: status.error,
    };
  }

  const dispatcher = createDispatcherForStatus(status);
  const bypassed = status.active && isHostBypassed(parsedTarget.hostname, status.noProxy);
  const effectiveViaProxy = status.active && !bypassed;
  const start = performance.now();
  try {
    const res = await undiciFetch(parsedTarget.toString(), {
      method: 'GET',
      headers: {
        'User-Agent': 'Shoken-Harness/0.4',
        Accept: '*/*',
      },
      dispatcher,
      signal: AbortSignal.timeout(10_000),
    });
    // Drain body cleanly to avoid leaking keep-alive sockets
    await res.body?.cancel().catch(() => {});
    const latencyMs = Math.max(1, Math.round(performance.now() - start));
    return {
      ok: res.status >= 200 && res.status < 500,
      targetUrl: parsedTarget.toString(),
      statusCode: res.status,
      latencyMs,
      viaProxy: effectiveViaProxy,
      proxyDisplayUrl: effectiveViaProxy ? status.displayProxyUrl : null,
      ...(res.status >= 500 ? { error: `Upstream HTTP ${res.status}` } : {}),
    };
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - start));
    const msg =
      err instanceof Error
        ? err.cause instanceof Error
          ? `${err.message}: ${err.cause.message}`
          : err.message
        : String(err);
    return {
      ok: false,
      targetUrl: parsedTarget.toString(),
      latencyMs,
      viaProxy: effectiveViaProxy,
      proxyDisplayUrl: effectiveViaProxy ? status.displayProxyUrl : null,
      error: msg,
    };
  } finally {
    void dispatcher.close().catch(() => {});
  }
}

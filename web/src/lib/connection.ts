const TOKEN_KEY = 'shoken-pairing-token';
const PORT_KEY = 'shoken-daemon-port';
const DAEMON_URL_KEY = 'shoken-daemon-url';

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function isRemoteShell(): boolean {
  if (typeof window === 'undefined') return false;
  return !isLoopbackHost(window.location.hostname);
}

/**
 * Captures `#token=...&port=...&daemon=...` from URL fragment on startup
 * (fragment never reaches the CDN/Cloudflare server!) and scrubs the URL bar.
 */
export function initDaemonPairingFromHash(): void {
  if (typeof window === 'undefined') return;
  const rawHash = window.location.hash.replace(/^#/, '');
  if (!rawHash) return;

  const params = new URLSearchParams(rawHash);
  const token = params.get('token')?.trim();
  const portRaw = params.get('port')?.trim();
  const daemonRaw = params.get('daemon')?.trim();

  let consumed = false;
  if (token) {
    try {
      sessionStorage.setItem(TOKEN_KEY, token);
      consumed = true;
    } catch {
      // ignore
    }
  }
  if (portRaw && /^\d{2,5}$/.test(portRaw)) {
    try {
      sessionStorage.setItem(PORT_KEY, portRaw);
      localStorage.setItem(PORT_KEY, portRaw);
      consumed = true;
    } catch {
      // ignore
    }
  }
  if (daemonRaw && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d{2,5})?$/i.test(daemonRaw)) {
    try {
      sessionStorage.setItem(DAEMON_URL_KEY, daemonRaw.replace(/\/+$/, ''));
      consumed = true;
    } catch {
      // ignore
    }
  }

  if (consumed) {
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
  }
}

export function getDaemonPort(): number {
  if (typeof window === 'undefined') return 4390;
  try {
    const p = Number(sessionStorage.getItem(PORT_KEY) || localStorage.getItem(PORT_KEY) || '4390');
    return Number.isFinite(p) && p >= 80 && p <= 65535 ? p : 4390;
  } catch {
    return 4390;
  }
}

export function getPairingToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return sessionStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function getDaemonBaseUrl(): string {
  if (!isRemoteShell()) return '';
  try {
    const custom = sessionStorage.getItem(DAEMON_URL_KEY);
    if (custom) return custom.replace(/\/+$/, '');
  } catch {
    // ignore
  }
  return `http://127.0.0.1:${getDaemonPort()}`;
}

export function saveDaemonConnection(opts: { port?: number; token: string }): void {
  if (typeof window === 'undefined') return;
  try {
    if (opts.token.trim()) {
      sessionStorage.setItem(TOKEN_KEY, opts.token.trim());
    }
    if (opts.port && opts.port >= 80 && opts.port <= 65535) {
      sessionStorage.setItem(PORT_KEY, String(opts.port));
      localStorage.setItem(PORT_KEY, String(opts.port));
      sessionStorage.removeItem(DAEMON_URL_KEY);
    }
  } catch {
    // ignore
  }
}

export function buildApiUrl(path: string): string {
  const base = getDaemonBaseUrl();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function buildAuthHeaders(): Record<string, string> {
  if (!isRemoteShell()) return {};
  const token = getPairingToken();
  return token ? { 'X-Shoken-Token': token } : {};
}

export function buildEventStreamUrl(path: string): string {
  const full = buildApiUrl(path);
  if (!isRemoteShell()) return full;
  const token = getPairingToken();
  if (!token) return full;
  const sep = full.includes('?') ? '&' : '?';
  return `${full}${sep}token=${encodeURIComponent(token)}`;
}

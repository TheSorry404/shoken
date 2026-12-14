import type {
  ClientContextSnapshot,
  ClientDiagnosticEvent,
  ExecutionMode,
  PermissionMode,
} from './types';
import { isRemoteShell } from './connection';

const MAX_DIAGNOSTICS = 10;
const diagnosticsBuffer: ClientDiagnosticEvent[] = [];
let listenersInstalled = false;

function scrubSecretText(raw: string): string {
  return raw
    .replace(/\b(sk-[a-zA-Z0-9_-]{8,}|shk_[a-f0-9]{8,}|ghp_[a-zA-Z0-9]{10,})\b/gi, '<REDACTED>')
    .replace(/(bearer\s+)[a-z0-9._-]{8,}/gi, '$1<REDACTED>')
    .replace(/(token=)[^&\s#]+/gi, '$1<REDACTED>')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 280);
}

function pushDiagnostic(ev: ClientDiagnosticEvent): void {
  diagnosticsBuffer.push({
    ...ev,
    message: scrubSecretText(ev.message),
    ...(ev.source ? { source: scrubSecretText(ev.source).slice(0, 140) } : {}),
  });
  if (diagnosticsBuffer.length > MAX_DIAGNOSTICS) {
    diagnosticsBuffer.splice(0, diagnosticsBuffer.length - MAX_DIAGNOSTICS);
  }
}

export function recordHttpDiagnosticError(path: string, status: number, message: string): void {
  const safePath = path.split('?')[0]?.split('#')[0] || path;
  pushDiagnostic({
    kind: 'http_error',
    status,
    source: safePath,
    message,
    timestamp: new Date().toISOString(),
  });
}

export function getRecentClientDiagnostics(): ClientDiagnosticEvent[] {
  return [...diagnosticsBuffer];
}

export function clearClientDiagnostics(): void {
  diagnosticsBuffer.length = 0;
}

export function installClientDiagnosticListeners(): void {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;

  window.addEventListener('error', (event) => {
    pushDiagnostic({
      kind: 'error',
      message: event.message || 'Uncaught window error',
      source: event.filename ? `${event.filename.split('/').pop()}:${event.lineno ?? 0}` : undefined,
      timestamp: new Date().toISOString(),
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason =
      event.reason instanceof Error
        ? event.reason.message
        : typeof event.reason === 'string'
          ? event.reason
          : 'Unhandled promise rejection';
    pushDiagnostic({
      kind: 'unhandledrejection',
      message: reason,
      timestamp: new Date().toISOString(),
    });
  });

  const origConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    try {
      const msg = args
        .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a)))
        .join(' ');
      if (msg.trim()) {
        pushDiagnostic({
          kind: 'console_error',
          message: msg,
          timestamp: new Date().toISOString(),
        });
      }
    } catch {
      // ignore serialization failure
    }
    origConsoleError(...args);
  };
}

export function captureClientContext(input: {
  theme: 'paper' | 'obsidian';
  activeView: string;
  activeSessionId?: string | null;
  permissionMode?: PermissionMode;
  executionMode?: ExecutionMode;
}): ClientContextSnapshot {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const win = typeof window !== 'undefined' ? window : null;

  const timezone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const colorScheme: ClientContextSnapshot['colorScheme'] = win?.matchMedia
    ? win.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : win.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'no-preference'
    : 'no-preference';

  const conn = nav as (Navigator & { connection?: { effectiveType?: string } }) | null;
  const pageUrl = win ? `${win.location.origin}${win.location.pathname}` : 'local';

  return {
    capturedAt: new Date().toISOString(),
    language: nav?.language || 'en-US',
    languages: nav?.languages ? Array.from(nav.languages).slice(0, 6) : undefined,
    timezone,
    utcOffsetMinutes: -new Date().getTimezoneOffset(),
    theme: input.theme,
    colorScheme,
    viewport: {
      width: win?.innerWidth ?? 0,
      height: win?.innerHeight ?? 0,
      devicePixelRatio: Number((win?.devicePixelRatio ?? 1).toFixed(2)),
    },
    platform: nav?.platform || 'unknown',
    userAgent: (nav?.userAgent || 'unknown').slice(0, 260),
    online: nav?.onLine ?? true,
    connectionType: conn?.connection?.effectiveType,
    isCloudShell: isRemoteShell(),
    pageUrl,
    activeView: input.activeView,
    activeSessionId: input.activeSessionId ?? null,
    permissionMode: input.permissionMode,
    executionMode: input.executionMode,
    recentDiagnostics: getRecentClientDiagnostics(),
  };
}

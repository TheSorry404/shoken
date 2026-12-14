import type { ClientContextSnapshot } from '../types.js';
import { scanUntrustedText } from '../policy/engine.js';

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface RuntimeClockSnapshot {
  localIso: string;
  localDate: string;
  localTime: string;
  weekday: string;
  timezone: string;
  utcOffset: string;
  utcIso: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatUtcOffset(date: Date = new Date()): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = pad2(Math.floor(abs / 60));
  const mm = pad2(abs % 60);
  return `${sign}${hh}:${mm}`;
}

export function formatLocalIso(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mo = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mi = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return `${yyyy}-${mo}-${dd}T${hh}:${mi}:${ss}${formatUtcOffset(date)}`;
}

export function getRuntimeClockSnapshot(date: Date = new Date()): RuntimeClockSnapshot {
  const yyyy = date.getFullYear();
  const mo = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mi = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  const utcOffset = formatUtcOffset(date);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || `UTC${utcOffset}`;
  const weekday = WEEKDAYS[date.getDay()] ?? 'Unknown';

  return {
    localIso: `${yyyy}-${mo}-${dd}T${hh}:${mi}:${ss}${utcOffset}`,
    localDate: `${yyyy}-${mo}-${dd}`,
    localTime: `${hh}:${mi}:${ss}`,
    weekday,
    timezone,
    utcOffset,
    utcIso: date.toISOString(),
  };
}

/**
 * Renders a compact per-turn runtime clock block for dynamic tail injection.
 * Kept OUT of the static system prompt (messages[0]) so KV-Cache prefix hits
 * remain 100% stable across turns while every turn has authoritative local & UTC time.
 */
export function buildRuntimeClockBlock(date: Date = new Date()): string {
  const snap = getRuntimeClockSnapshot(date);
  return [
    `<current_time>`,
    `Local: ${snap.localIso} (${snap.weekday}, ${snap.localDate} ${snap.localTime})`,
    `Timezone: ${snap.timezone} (UTC${snap.utcOffset})`,
    `UTC: ${snap.utcIso}`,
    `</current_time>`,
  ].join('\n');
}

function scrubTelemetryString(raw: string | undefined | null, maxLen = 160): string {
  if (!raw) return '';
  const cleaned = scanUntrustedText(raw)
    .sanitizedText.replace(/[\r\n<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLen);
}

/**
 * Formats opt-in browser & client telemetry into a compact, privacy-scrubbed
 * `<client_environment>` XML block for dynamic per-turn tail injection.
 * Keeps `messages[0]` immutable for KV-Cache prefix hits while giving the agent
 * live browser, viewport, theme, locale, connectivity, and recent client error visibility.
 */
export function buildClientEnvironmentBlock(ctx?: ClientContextSnapshot | null): string {
  if (!ctx) return '';
  const safeUrl = scrubTelemetryString(ctx.pageUrl.split('#')[0]?.split('?')[0], 180);
  const safeUa = scrubTelemetryString(ctx.userAgent, 180);
  const safePlatform = scrubTelemetryString(ctx.platform, 64);
  const safeTz = scrubTelemetryString(ctx.timezone, 64);
  const safeLang = scrubTelemetryString(ctx.language, 32);
  const safeView = scrubTelemetryString(ctx.activeView, 32);

  const lines = [
    `<client_environment>`,
    `Page: ${safeUrl || 'local'} (view=${safeView || 'chat'}, shell=${ctx.isCloudShell ? 'cloud-shell' : 'local-studio'})`,
    `Locale & TZ: ${safeLang} / ${safeTz} (offset=${ctx.utcOffsetMinutes}m)`,
    `Display: ${ctx.viewport.width}x${ctx.viewport.height} @${ctx.viewport.devicePixelRatio}x · theme=${ctx.theme}${ctx.colorScheme ? ` (os=${ctx.colorScheme})` : ''}`,
    `Client: ${safePlatform || 'unknown'} · online=${ctx.online}${ctx.connectionType ? ` (${scrubTelemetryString(ctx.connectionType, 24)})` : ''} · UA=${safeUa}`,
  ];

  const diags = (ctx.recentDiagnostics ?? []).slice(-6);
  if (diags.length > 0) {
    lines.push(`Recent Client Diagnostics (${diags.length}):`);
    for (const d of diags) {
      const msg = scrubTelemetryString(d.message, 180);
      const src = d.source ? ` [${scrubTelemetryString(d.source, 80)}]` : '';
      const st = d.status ? ` HTTP ${d.status}` : '';
      lines.push(`- [${d.kind}${st} @ ${scrubTelemetryString(d.timestamp, 32)}]${src} ${msg}`);
    }
  } else {
    lines.push(`Recent Client Diagnostics: none (0 errors)`);
  }

  lines.push(`</client_environment>`);
  return lines.join('\n');
}

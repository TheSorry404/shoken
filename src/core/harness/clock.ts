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

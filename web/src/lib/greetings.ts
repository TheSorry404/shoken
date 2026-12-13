export type TimeBucket = 'dawn' | 'morning' | 'noon' | 'afternoon' | 'evening' | 'lateNight';

const DEFAULT_NAME_ZH = '用户';
const DEFAULT_NAME_EN = 'there';

const ZH_GREETINGS: Record<TimeBucket, string[]> = {
  dawn: [
    '早安，{name}',
    '清晨好，{name}',
    '早安，{name}，先从哪件事开始？',
    '新的一天开始了，{name}',
    '晨光正好，{name}，今天想推进什么？',
  ],
  morning: [
    '上午好，{name}',
    '上午好，{name}，今天想推进什么？',
    '上午好，{name}，从哪一步开始？',
    '{name}，上午好，准备好开始了吗？',
    '上午好，{name}，今天有什么计划？',
  ],
  noon: [
    '中午好，{name}',
    '午安，{name}',
    '中午好，{name}，现在想处理什么？',
    '{name}，午间好，有什么想法先记下来？',
    '中午好，{name}，继续推进还是查点资料？',
  ],
  afternoon: [
    '下午好，{name}',
    '下午好，{name}，接下来处理哪一块？',
    '下午好，{name}，继续推进今天的进度',
    '{name}，下午好，想研究点什么？',
    '下午好，{name}，有什么需要协助的？',
  ],
  evening: [
    '晚上好，{name}',
    '傍晚好，{name}',
    '晚上好，{name}，今晚想推进什么？',
    '晚上好，{name}，今天还想收尾哪一块？',
    '{name}，晚上好，随时可以开始',
  ],
  lateNight: [
    '夜深了，{name}',
    '深夜好，{name}',
    '夜深了，{name}，先把关键想法记下来',
    '{name}，这么晚还在忙，注意休息',
    '深夜安静，{name}，快速处理完这一步吧',
  ],
};

const EN_GREETINGS: Record<TimeBucket, string[]> = {
  dawn: [
    'Good morning, {name}',
    'Early start, {name}',
    'Good morning, {name} — what is first today?',
    'Morning, {name}. Ready to begin?',
  ],
  morning: [
    'Good morning, {name}',
    'Morning, {name} — what are we working on?',
    'Good morning, {name}. Where shall we start?',
    'Ready when you are, {name}',
  ],
  noon: [
    'Good afternoon, {name}',
    'Midday check-in, {name}',
    'Hello, {name} — what is next?',
    'Good noon, {name}',
  ],
  afternoon: [
    'Good afternoon, {name}',
    'Afternoon, {name} — what is on the desk?',
    'Good afternoon, {name}. What shall we tackle?',
    'Hello, {name} — ready to continue?',
  ],
  evening: [
    'Good evening, {name}',
    'Evening, {name} — what would you like to wrap up?',
    'Good evening, {name}. Where shall we start?',
    'Evening, {name}',
  ],
  lateNight: [
    'Late night focus, {name}',
    'Still up, {name}?',
    'Quiet hours, {name} — what are we solving?',
    'Good late evening, {name}',
  ],
};

export function getBrowserTimeBucket(date: Date = new Date()): TimeBucket {
  const h = date.getHours();
  if (h >= 5 && h < 9) return 'dawn';
  if (h >= 9 && h < 12) return 'morning';
  if (h >= 12 && h < 14) return 'noon';
  if (h >= 14 && h < 18) return 'afternoon';
  if (h >= 18 && h < 23) return 'evening';
  return 'lateNight';
}

export function pickTimeGreeting(options: {
  isEn: boolean;
  userName?: string;
  seed?: number;
  date?: Date;
}): string {
  const bucket = getBrowserTimeBucket(options.date);
  const pool = options.isEn ? EN_GREETINGS[bucket] : ZH_GREETINGS[bucket];
  const idx =
    typeof options.seed === 'number'
      ? Math.abs(Math.floor(options.seed)) % pool.length
      : Math.floor(Math.random() * pool.length);
  const template = pool[idx] ?? pool[0]!;
  const cleanName = (options.userName ?? '').trim() || (options.isEn ? DEFAULT_NAME_EN : DEFAULT_NAME_ZH);
  return template.replace(/\{name\}/g, cleanName);
}

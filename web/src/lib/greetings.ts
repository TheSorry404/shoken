import type { UiLanguage } from './types';

export type TimeBucket = 'dawn' | 'morning' | 'noon' | 'afternoon' | 'evening' | 'lateNight';

const DEFAULT_NAMES: Record<UiLanguage, string> = {
  'zh-CN': '用户',
  'zh-TW': '使用者',
  'en-US': 'there',
  'ja-JP': 'ユーザー',
  'ko-KR': '사용자',
  'fr-FR': 'ami',
  'de-DE': 'dort',
  'es-ES': 'amigo',
};

const GREETINGS_BY_LANG: Record<UiLanguage, Record<TimeBucket, string[]>> = {
  'zh-CN': {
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
  },
  'zh-TW': {
    dawn: [
      '早安，{name}',
      '清晨好，{name}',
      '早安，{name}，今天先從哪件事開始？',
      '新的一天開始了，{name}',
      '晨光正好，{name}，今天想推進什麼？',
    ],
    morning: [
      '早安，{name}',
      '上午好，{name}，今天想推進什麼？',
      '上午好，{name}，從哪一步開始？',
      '{name}，上午好，準備好開始了嗎？',
      '上午好，{name}，今天有什麼計畫？',
    ],
    noon: [
      '午安，{name}',
      '中午好，{name}',
      '午安，{name}，現在想處理什麼？',
      '{name}，午間好，有什麼想法先記下來？',
      '午安，{name}，繼續推進還是查點資料？',
    ],
    afternoon: [
      '午安，{name}',
      '下午好，{name}，接下來處理哪一塊？',
      '下午好，{name}，繼續推進今天的進度',
      '{name}，下午好，想研究點什麼？',
      '下午好，{name}，有什麼需要協助的？',
    ],
    evening: [
      '晚上好，{name}',
      '傍晚好，{name}',
      '晚上好，{name}，今晚想推進什麼？',
      '晚上好，{name}，今天還想收尾哪一塊？',
      '{name}，晚上好，隨時可以開始',
    ],
    lateNight: [
      '夜深了，{name}',
      '深夜好，{name}',
      '夜深了，{name}，先把關鍵想法記下來',
      '{name}，這麼晚還在忙，記得休息',
      '深夜安靜，{name}，快速完成這一步吧',
    ],
  },
  'en-US': {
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
  },
  'ja-JP': {
    dawn: [
      'おはようございます、{name}さん',
      '早いスタートですね、{name}さん',
      'おはようございます、{name}さん。今日は何から始めましょうか？',
      '朝の静かな時間ですね、{name}さん。準備はいかがですか？',
    ],
    morning: [
      'おはようございます、{name}さん',
      'おはようございます、{name}さん。今日はどの作業を進めますか？',
      '良い午前ですね、{name}さん。どこから取りかかりましょうか？',
      '{name}さん、いつでも始められます',
    ],
    noon: [
      'こんにちは、{name}さん',
      'お昼の時間ですね、{name}さん。次は何を進めましょうか？',
      'こんにちは、{name}さん。アイデアをメモしておきますか？',
      'お疲れさまです、{name}さん。午後に向けて整理しましょうか？',
    ],
    afternoon: [
      'こんにちは、{name}さん',
      '午後もお疲れさまです、{name}さん。次はどこに取り組みますか？',
      'こんにちは、{name}さん。今日の進捗をさらに進めましょう',
      '{name}さん、何か調べたいことや検証したいことはありますか？',
    ],
    evening: [
      'こんばんは、{name}さん',
      '今日もお疲れさまです、{name}さん。今夜は何を仕上げましょうか？',
      'こんばんは、{name}さん。いつでも始められます',
      '夕方のひと区切りですね、{name}さん。続きを進めますか？',
    ],
    lateNight: [
      '遅くまでお疲れさまです、{name}さん',
      '静かな夜ですね、{name}さん。大事な発見を先に記録しましょう',
      '深夜の集中タイムですね、{name}さん。何をお手伝いしましょうか？',
      '{name}さん、無理せず進めてくださいね',
    ],
  },
  'ko-KR': {
    dawn: [
      '좋은 아침이에요, {name}님',
      '이른 시작이네요, {name}님',
      '좋은 아침이에요, {name}님. 오늘은 무엇부터 시작할까요?',
      '상쾌한 아침이에요, {name}님. 준비되셨나요?',
    ],
    morning: [
      '좋은 오전이에요, {name}님',
      '안녕하세요, {name}님. 오늘 어떤 작업을 진행할까요?',
      '{name}님, 어디서부터 시작해 볼까요?',
      '준비되시면 언제든 시작해요, {name}님',
    ],
    noon: [
      '안녕하세요, {name}님',
      '점심 시간이에요, {name}님. 다음으로 무엇을 처리할까요?',
      '{name}님, 떠오른 아이디어를 먼저 기록해 둘까요?',
      '오후 작업을 이어가 볼까요, {name}님?',
    ],
    afternoon: [
      '좋은 오후예요, {name}님',
      '오후에도 힘내세요, {name}님. 어떤 부분을 도와드릴까요?',
      '{name}님, 오늘의 진행 상황을 이어서 정리해 볼까요?',
      '안녕하세요, {name}님. 무엇을 조사해 볼까요?',
    ],
    evening: [
      '좋은 저녁이에요, {name}님',
      '오늘도 수고하셨어요, {name}님. 저녁에는 무엇을 마무리할까요?',
      '안녕하세요, {name}님. 언제든 시작할 수 있어요',
      '저녁 시간이네요, {name}님. 이어서 진행해 볼까요?',
    ],
    lateNight: [
      '늦은 밤까지 수고가 많으세요, {name}님',
      '조용한 밤이네요, {name}님. 핵심 아이디어를 먼저 남겨 두세요',
      '심야 집중 시간이네요, {name}님. 무엇을 해결해 볼까요?',
      '{name}님, 너무 무리하지 마시고 쉬어가며 하세요',
    ],
  },
  'fr-FR': {
    dawn: [
      'Bonjour, {name}',
      'Matinée matinale, {name}',
      'Bonjour, {name} — par quoi commençons-nous aujourd’hui ?',
      'Une nouvelle journée commence, {name}. Prêt à démarrer ?',
    ],
    morning: [
      'Bonjour, {name}',
      'Bonjour, {name} — sur quoi travaillons-nous ?',
      'Bonjour, {name}. Par quelle étape commencer ?',
      'Prêt quand vous l’êtes, {name}',
    ],
    noon: [
      'Bonjour, {name}',
      'Point de mi-journée, {name} — quelle est la suite ?',
      'Bonjour, {name}. Une idée à noter maintenant ?',
      'Bon appétit ou on continue, {name} ?',
    ],
    afternoon: [
      'Bon après-midi, {name}',
      'Bon après-midi, {name} — que voulez-vous avancer ?',
      'Bonjour, {name}. Prêt à poursuivre ?',
      'Bon après-midi, {name}. Comment puis-je vous aider ?',
    ],
    evening: [
      'Bonsoir, {name}',
      'Bonsoir, {name} — que souhaitez-vous finaliser ce soir ?',
      'Bonsoir, {name}. Par où commençons-nous ?',
      'Prêt pour la session du soir, {name}',
    ],
    lateNight: [
      'Session nocturne, {name}',
      'Toujours debout, {name} ?',
      'Heures calmes, {name} — que résolvons-nous ?',
      'Bonne nuit de concentration, {name}',
    ],
  },
  'de-DE': {
    dawn: [
      'Guten Morgen, {name}',
      'Früher Start, {name}',
      'Guten Morgen, {name} — womit fangen wir heute an?',
      'Ein neuer Tag beginnt, {name}. Bereit loszulegen?',
    ],
    morning: [
      'Guten Morgen, {name}',
      'Guten Morgen, {name} — woran arbeiten wir heute?',
      'Hallo, {name}. Wo sollen wir anfangen?',
      'Bereit, wenn du es bist, {name}',
    ],
    noon: [
      'Guten Tag, {name}',
      'Mittags-Check-in, {name} — was steht als Nächstes an?',
      'Hallo, {name}. Möchtest du zuerst eine Idee festhalten?',
      'Weiter geht’s, {name} — wobei kann ich helfen?',
    ],
    afternoon: [
      'Guten Nachmittag, {name}',
      'Hallo, {name} — was liegt als Nächstes auf dem Tisch?',
      'Guten Nachmittag, {name}. Woran machen wir weiter?',
      'Hallo, {name} — bereit fortzufahren?',
    ],
    evening: [
      'Guten Abend, {name}',
      'Guten Abend, {name} — was möchtest du heute noch abschließen?',
      'Guten Abend, {name}. Womit starten wir?',
      'Abendrunde, {name} — jederzeit bereit',
    ],
    lateNight: [
      'Späte Fokuszeit, {name}',
      'Noch wach, {name}?',
      'Ruhige Stunden, {name} — welches Problem lösen wir?',
      'Gute Nachtarbeit, {name} — vergiss die Pause nicht',
    ],
  },
  'es-ES': {
    dawn: [
      'Buenos días, {name}',
      'Buen madrugón, {name}',
      'Buenos días, {name} — ¿por dónde empezamos hoy?',
      'Comienza un nuevo día, {name}. ¿Listo para empezar?',
    ],
    morning: [
      'Buenos días, {name}',
      'Hola, {name} — ¿en qué trabajamos hoy?',
      'Buenos días, {name}. ¿Cuál es el primer paso?',
      'Listo cuando quieras, {name}',
    ],
    noon: [
      'Buenas tardes, {name}',
      'Mediodía, {name} — ¿qué sigue ahora?',
      'Hola, {name}. ¿Anotamos una idea antes de seguir?',
      '¿Seguimos avanzando o investigamos algo, {name}?',
    ],
    afternoon: [
      'Buenas tardes, {name}',
      'Hola, {name} — ¿qué abordamos a continuación?',
      'Buenas tardes, {name}. ¿Listo para continuar?',
      'Buenas tardes, {name}. ¿En qué te puedo ayudar?',
    ],
    evening: [
      'Buenas tardes, {name}',
      'Buenas noches, {name} — ¿qué te gustaría cerrar hoy?',
      'Buenas noches, {name}. ¿Por dónde empezamos?',
      'Listo para la sesión de esta noche, {name}',
    ],
    lateNight: [
      'Enfoque nocturno, {name}',
      '¿Aún despierto, {name}?',
      'Horas tranquilas, {name} — ¿qué resolvemos ahora?',
      'Buena sesión nocturna, {name}',
    ],
  },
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
  lang?: UiLanguage;
  isEn?: boolean;
  userName?: string;
  seed?: number;
  date?: Date;
}): string {
  const lang: UiLanguage = options.lang ?? (options.isEn ? 'en-US' : 'zh-CN');
  const bucket = getBrowserTimeBucket(options.date);
  const table = GREETINGS_BY_LANG[lang] ?? GREETINGS_BY_LANG['en-US'];
  const pool = table[bucket];
  const idx =
    typeof options.seed === 'number'
      ? Math.abs(Math.floor(options.seed)) % pool.length
      : Math.floor(Math.random() * pool.length);
  const template = pool[idx] ?? pool[0]!;
  const cleanName = (options.userName ?? '').trim() || DEFAULT_NAMES[lang] || 'there';
  return template.replace(/\{name\}/g, cleanName);
}

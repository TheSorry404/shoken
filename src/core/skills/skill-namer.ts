import type { ProviderConfig, SkillRecord, UiLanguage } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';
import { createLlmProvider } from '../llm/provider.js';

export interface SkillFriendlyMeta {
  displayName: string;
  friendlySummary: string;
  source: 'llm' | 'curated' | 'fallback';
  updatedAt: string;
}

const SETTING_KEY = 'skill_display_names_v1';

const LANGUAGE_PROMPT_INSTRUCTIONS: Record<UiLanguage, { langName: string; titleRule: string; summaryRule: string }> = {
  'zh-CN': {
    langName: '简体中文',
    titleRule: '4到10个汉字的简洁自然中文短名（如“系统化排障协议”“代码审查规范”）',
    summaryRule: '一句不超过28字、直观易懂的简体中文用途摘要',
  },
  'zh-TW': {
    langName: '繁體中文',
    titleRule: '4到10個字的簡潔自然繁體中文短名（如「系統化除錯流程」「程式碼審查規範」）',
    summaryRule: '一句不超過28字、清楚直覺的繁體中文用途摘要',
  },
  'en-US': {
    langName: 'English',
    titleRule: 'a crisp 2–5 word Title Case name (e.g. "Systematic Debugging", "Incident Root Cause")',
    summaryRule: 'a concise one-sentence English summary under 100 characters',
  },
  'ja-JP': {
    langName: '日本語',
    titleRule: '簡潔で自然な日本語タイトル（例：「体系的デバッグ手順」「障害原因調査 SOP」）',
    summaryRule: '40文字以内の分かりやすい日本語の用途要約',
  },
  'ko-KR': {
    langName: '한국어',
    titleRule: '간결하고 자연스러운 한국어 제목 (예: "체계적 디버깅 절차", "장애 원인 분석 SOP")',
    summaryRule: '45자 이내의 명확한 한국어 요약 설명',
  },
  'fr-FR': {
    langName: 'Français',
    titleRule: 'un titre français concis de 2 à 5 mots (ex. « Débogage systématique », « Audit de revue de code »)',
    summaryRule: 'un résumé clair en français en une phrase (max 100 caractères)',
  },
  'de-DE': {
    langName: 'Deutsch',
    titleRule: 'einen prägnanten deutschen Titel mit 2–4 Wörtern (z. B. „Systematisches Debugging“)',
    summaryRule: 'eine klare einzeilige deutsche Zusammenfassung (max. 100 Zeichen)',
  },
  'es-ES': {
    langName: 'Español',
    titleRule: 'un título conciso en español de 2 a 5 palabras (p. ej. "Depuración sistemática")',
    summaryRule: 'un resumen claro en español en una frase (máx. 100 caracteres)',
  },
};

const CURATED_BUILTIN_NAMES: Record<
  string,
  Partial<Record<UiLanguage, { displayName: string; friendlySummary: string }>>
> = {
  'systematic-debugging': {
    'zh-CN': {
      displayName: '系统化排障协议',
      friendlySummary: '按“复现→最小化→假设→验证→修复→回归测试”闭环定位疑难缺陷与报错',
    },
    'zh-TW': {
      displayName: '系統化除錯流程',
      friendlySummary: '依「重現→最小化→假設→驗證→修正→回歸測試」閉環定位程式錯誤與異常',
    },
    'en-US': {
      displayName: 'Systematic Debugging',
      friendlySummary: 'Reproduce, minimize, hypothesize, instrument, fix, and regression-test bugs methodically.',
    },
    'ja-JP': {
      displayName: '体系的デバッグ手順',
      friendlySummary: '再現・最小化・仮説検証・最小修正・回帰テストの順で原因を特定する手順',
    },
    'ko-KR': {
      displayName: '체계적 디버깅 절차',
      friendlySummary: '재현→최소화→가설→계측→수정→회귀 테스트 순으로 오류 원인을 추적합니다',
    },
    'fr-FR': {
      displayName: 'Débogage systématique',
      friendlySummary: 'Boucle rigoureuse : reproduire, isoler, tester une hypothèse, corriger et valider.',
    },
    'de-DE': {
      displayName: 'Systematisches Debugging',
      friendlySummary: 'Strukturierter Ablauf: Reproduzieren, Eingrenzen, Hypothese prüfen, Beheben, Testen.',
    },
    'es-ES': {
      displayName: 'Depuración sistemática',
      friendlySummary: 'Ciclo disciplinado: reproducir, aislar, formular hipótesis, corregir y probar regresiones.',
    },
  },
  'incident-root-cause': {
    'zh-CN': {
      displayName: '线上故障应急排障',
      friendlySummary: '先只读排查监控与告警，结合 SEV 分级矩阵给出低风险缓解与回滚方案',
    },
    'zh-TW': {
      displayName: '線上故障根因排查',
      friendlySummary: '先以唯讀方式巡檢監控與告警，依 SEV 分級提出低風險緩解與回滾計畫',
    },
    'en-US': {
      displayName: 'Incident Root-Cause SOP',
      friendlySummary: 'Read-only telemetry triage, SEV grading matrix, safe mitigation, and rollback plan.',
    },
    'ja-JP': {
      displayName: '障害原因調査 SOP',
      friendlySummary: '読み取り専用の監視確認から SEV 判定・安全な緩和策とロールバック計画までを実施',
    },
    'ko-KR': {
      displayName: '장애 원인 분석 SOP',
      friendlySummary: '읽기 전용 지표 점검 후 SEV 등급 매트릭스에 따라 안전한 완화·롤백 계획을 수립합니다',
    },
    'fr-FR': {
      displayName: 'Analyse d’incident (SOP)',
      friendlySummary: 'Triage en lecture seule, gravité SEV, atténuation sûre et plan de retour arrière.',
    },
    'de-DE': {
      displayName: 'Incident-Ursachenanalyse',
      friendlySummary: 'Nur-Lese-Triage, SEV-Schweregradmatrix, sichere Gegenmaßnahmen und Rollback-Plan.',
    },
    'es-ES': {
      displayName: 'SOP de incidentes en producción',
      friendlySummary: 'Triaje de solo lectura, matriz SEV, mitigación segura y plan de reversión.',
    },
  },
  'code-review-audit': {
    'zh-CN': {
      displayName: '工程代码审查清单',
      friendlySummary: '围绕正确性、边界条件、并发安全、OWASP 防护与最小改动输出分级评审意见',
    },
    'zh-TW': {
      displayName: '工程程式碼審查清單',
      friendlySummary: '從正確性、邊界條件、並發安全、OWASP 防護與最小差異提出分級審查建議',
    },
    'en-US': {
      displayName: 'Code Review Audit',
      friendlySummary: 'Structured review across correctness, edge cases, concurrency, OWASP security, and minimal diffs.',
    },
    'ja-JP': {
      displayName: 'コードレビュー監査',
      friendlySummary: '正確性・境界条件・並行性・OWASP セキュリティ・最小差分の観点でコードを確認',
    },
    'ko-KR': {
      displayName: '코드 리뷰 감사 체크리스트',
      friendlySummary: '정확성, 경계 조건, 동시성, OWASP 보안 및 최소 변경 기준으로 코드를 점검합니다',
    },
    'fr-FR': {
      displayName: 'Audit de revue de code',
      friendlySummary: 'Revue structurée : exactitude, cas limites, concurrence, sécurité OWASP et diff minimal.',
    },
    'de-DE': {
      displayName: 'Code-Review-Checkliste',
      friendlySummary: 'Prüfung auf Korrektheit, Randfälle, Nebenläufigkeit, OWASP-Sicherheit und minimalen Diff.',
    },
    'es-ES': {
      displayName: 'Auditoría de revisión de código',
      friendlySummary: 'Revisión de corrección, casos límite, concurrencia, seguridad OWASP y cambios mínimos.',
    },
  },
  'research-experiment-protocol': {
    'zh-CN': {
      displayName: '科研实验严谨协议',
      friendlySummary: '在进度板锚定实验指标、审稿意见与负面失败配置，严防长程压缩遗忘与编造引用',
    },
    'zh-TW': {
      displayName: '科研實驗嚴謹協議',
      friendlySummary: '於進度板釘選實驗指標、審稿意見與負面失敗配置，防止長程壓縮遺忘與虛構引用',
    },
    'en-US': {
      displayName: 'Research Experiment Protocol',
      friendlySummary: 'Anchor metrics, negative results, and reviewer points in the ledger to prevent long-horizon drift.',
    },
    'ja-JP': {
      displayName: '研究・実験リガー手順',
      friendlySummary: '実験指標・査読指摘・失敗記録を進捗ボードに固定し、長文脈での忘却と捏造を防止',
    },
    'ko-KR': {
      displayName: '연구 실험 엄밀성 프로토콜',
      friendlySummary: '실험 지표, 리뷰 코멘트, 실패 기록을 진행 보드에 고정해 장기 문맥 손실을 방지합니다',
    },
    'fr-FR': {
      displayName: 'Protocole de recherche rigoureux',
      friendlySummary: 'Ancre métriques, résultats négatifs et remarques de relecteurs sans perte sur long contexte.',
    },
    'de-DE': {
      displayName: 'Forschungs- & Experimentprotokoll',
      friendlySummary: 'Verankert Metriken, Negativergebnisse und Review-Punkte verlustfrei über lange Sitzungen.',
    },
    'es-ES': {
      displayName: 'Protocolo de investigación y experimentos',
      friendlySummary: 'Fija métricas, resultados negativos y revisiones en el tablero sin pérdidas de contexto.',
    },
  },
  'skill-authoring-guide': {
    'zh-CN': {
      displayName: 'Skill 编写规范指南',
      friendlySummary: '指导按开放 SKILL.md 规范设计触发描述、渐进披露结构与 Level-3 参考资料',
    },
    'zh-TW': {
      displayName: 'Skill 撰寫規範指南',
      friendlySummary: '指導依開放 SKILL.md 規範設計觸發描述、漸進揭露結構與 Level-3 參考資源',
    },
    'en-US': {
      displayName: 'Skill Authoring Guide',
      friendlySummary: 'Create portable SKILL.md workflows with crisp triggers, progressive disclosure, and Level-3 refs.',
    },
    'ja-JP': {
      displayName: 'スキル作成ガイド',
      friendlySummary: 'オープンな SKILL.md 規格に沿ってトリガー設計・段階的開示・Level-3 資料を構成する指針',
    },
    'ko-KR': {
      displayName: '스킬 작성 가이드',
      friendlySummary: '개방형 SKILL.md 표준에 맞춰 트리거 설명, 점진적 공개, Level-3 자료를 설계합니다',
    },
    'fr-FR': {
      displayName: 'Guide de création de Skills',
      friendlySummary: 'Concevoir des fichiers SKILL.md portables avec déclencheurs précis et ressources Niveau 3.',
    },
    'de-DE': {
      displayName: 'Leitfaden für Skill-Erstellung',
      friendlySummary: 'Erstellen portabler SKILL.md-Workflows mit klaren Auslösern und Stufe-3-Ressourcen.',
    },
    'es-ES': {
      displayName: 'Guía para crear habilidades',
      friendlySummary: 'Diseña archivos SKILL.md portables con disparadores claros y recursos de Nivel 3.',
    },
  },
};

function cacheKey(lang: UiLanguage, skillName: string): string {
  return `${lang}:${skillName}`;
}

function heuristicSkillName(skill: SkillRecord, lang: UiLanguage): SkillFriendlyMeta {
  const curated = CURATED_BUILTIN_NAMES[skill.name]?.[lang] ?? CURATED_BUILTIN_NAMES[skill.name]?.['en-US'];
  if (curated) {
    return {
      displayName: curated.displayName,
      friendlySummary: curated.friendlySummary,
      source: 'curated',
      updatedAt: skill.updatedAt,
    };
  }
  const title = skill.name
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ''))
    .join(' ');
  return {
    displayName: title || skill.name,
    friendlySummary: skill.description,
    source: 'fallback',
    updatedAt: skill.updatedAt,
  };
}

export class SkillAutoNamer {
  private inflight = new Set<string>();

  constructor(
    private readonly db: ShokenDatabase,
    private readonly getProviderConfig: () => ProviderConfig
  ) {}

  getCache(): Record<string, SkillFriendlyMeta> {
    return this.db.getSetting<Record<string, SkillFriendlyMeta>>(SETTING_KEY) ?? {};
  }

  private saveCache(map: Record<string, SkillFriendlyMeta>): void {
    this.db.setSetting(SETTING_KEY, map);
  }

  lookupCached(skillName: string, lang?: UiLanguage): SkillFriendlyMeta | null {
    const targetLang = lang ?? this.getProviderConfig().uiLanguage ?? 'zh-CN';
    const cache = this.getCache();
    return cache[cacheKey(targetLang, skillName)] ?? null;
  }

  enrichSkills(
    skills: SkillRecord[],
    options: { lang?: UiLanguage; autoTriggerBackground?: boolean } = {}
  ): SkillRecord[] {
    const cfg = this.getProviderConfig();
    const lang: UiLanguage = options.lang ?? cfg.uiLanguage ?? 'zh-CN';
    const cache = this.getCache();
    const missingForLlm: SkillRecord[] = [];

    const enriched = skills.map((s) => {
      const hit = cache[cacheKey(lang, s.name)];
      if (hit) {
        if (hit.source === 'fallback') {
          missingForLlm.push(s);
        }
        return {
          ...s,
          displayName: hit.displayName,
          friendlySummary: hit.friendlySummary || s.description,
        };
      }

      const fb = heuristicSkillName(s, lang);
      if (fb.source === 'fallback') {
        missingForLlm.push(s);
      }
      return {
        ...s,
        displayName: fb.displayName,
        friendlySummary: fb.friendlySummary,
      };
    });

    // Gently trigger one non-blocking background batch (up to 24 skills) when a real LLM is active
    if (options.autoTriggerBackground !== false && missingForLlm.length > 0 && cfg.provider !== 'demo') {
      void this.renameSkills(missingForLlm.slice(0, 24), { lang, force: false, batchSize: 24 }).catch(
        () => null
      );
    }

    return enriched;
  }

  async renameSkills(
    skills: SkillRecord[],
    options: { lang?: UiLanguage; force?: boolean; batchSize?: number; maxTotal?: number } = {}
  ): Promise<{ updated: number; remaining: number; usedModel: string | null }> {
    if (skills.length === 0) return { updated: 0, remaining: 0, usedModel: null };

    const cfg = this.getProviderConfig();
    const lang: UiLanguage = options.lang ?? cfg.uiLanguage ?? 'zh-CN';
    const batchSize = Math.min(30, Math.max(4, options.batchSize ?? 24));
    const maxTotal = Math.max(batchSize, options.maxTotal ?? 72);
    const cache = this.getCache();

    const allCandidates = skills.filter((s) => {
      const k = cacheKey(lang, s.name);
      if (this.inflight.has(k)) return false;
      if (options.force) return true;
      const existing = cache[k];
      if (existing && (existing.source === 'llm' || existing.source === 'curated')) return false;
      const curated = CURATED_BUILTIN_NAMES[s.name]?.[lang];
      if (curated && !options.force) return false;
      return true;
    });

    if (allCandidates.length === 0) {
      return { updated: 0, remaining: 0, usedModel: null };
    }

    const targets = allCandidates.slice(0, maxTotal);
    const remaining = Math.max(0, allCandidates.length - targets.length);

    let effectiveCfg: ProviderConfig = cfg;
    if (cfg.titleGenMode === 'custom') {
      const profiles = this.db.getProviderProfiles();
      const chosen = cfg.titleGenProviderId ? profiles[cfg.titleGenProviderId] : undefined;
      effectiveCfg = {
        ...cfg,
        provider: chosen?.protocol ?? cfg.provider,
        apiBase: chosen?.apiBase ?? cfg.apiBase,
        apiKey: chosen?.apiKey ?? cfg.apiKey,
        model: cfg.titleGenModel?.trim() || chosen?.model || cfg.model,
      };
    }

    if (effectiveCfg.provider === 'demo') {
      const now = new Date().toISOString();
      for (const s of targets) {
        const fb = heuristicSkillName(s, lang);
        cache[cacheKey(lang, s.name)] = { ...fb, updatedAt: now };
      }
      this.saveCache(cache);
      return { updated: targets.length, remaining, usedModel: 'fallback' };
    }

    const langSpec = LANGUAGE_PROMPT_INSTRUCTIONS[lang] ?? LANGUAGE_PROMPT_INSTRUCTIONS['zh-CN'];
    let totalUpdated = 0;
    let usedModel: string | null = null;

    for (let offset = 0; offset < targets.length; offset += batchSize) {
      const chunk = targets.slice(offset, offset + batchSize);
      const keys = chunk.map((s) => cacheKey(lang, s.name));
      for (const k of keys) this.inflight.add(k);

      try {
        const llm = createLlmProvider(effectiveCfg);
        usedModel = llm.model;
        const spec = chunk.map((s) => ({
          id: s.name,
          description: s.description.slice(0, 220),
          triggers: s.triggers.slice(0, 6),
        }));

        const resp = await llm.generateTurn({
          prompt: `Translate and summarize Agent Skill names into ${langSpec.langName}.`,
          messages: [
            {
              role: 'system',
              content:
                `You are a product localization editor. For each Agent Skill, generate:\n` +
                `1. "displayName": ${langSpec.titleRule}\n` +
                `2. "friendlySummary": ${langSpec.summaryRule}\n` +
                `Preserve technical product/protocol names where appropriate. Return STRICT JSON ONLY (no markdown fences, no commentary): ` +
                `{"<id>":{"displayName":"...","friendlySummary":"..."}}`,
            },
            {
              role: 'user',
              content: JSON.stringify(spec),
            },
          ],
          tools: [],
          ragCitations: [],
          quarantinedCount: 0,
          admittedMemories: [],
          rejectedMemories: [],
          stepNumber: 0,
        });

        const raw = resp.content.trim();
        const jsonMatch = /\{[\s\S]*\}/.exec(raw);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]) as Record<
            string,
            { displayName?: string; friendlySummary?: string }
          >;
          const now = new Date().toISOString();
          const freshCache = this.getCache();
          for (const s of chunk) {
            const entry = parsed[s.name];
            if (entry?.displayName && entry.displayName.trim()) {
              freshCache[cacheKey(lang, s.name)] = {
                displayName: entry.displayName.trim().slice(0, 48),
                friendlySummary: (entry.friendlySummary || s.description).trim().slice(0, 140),
                source: 'llm',
                updatedAt: now,
              };
              totalUpdated += 1;
            }
          }
          this.saveCache(freshCache);
        }
      } catch {
        // Skip failed batch gracefully without breaking other batches
      } finally {
        for (const k of keys) this.inflight.delete(k);
      }
    }

    return { updated: totalUpdated, remaining, usedModel };
  }
}

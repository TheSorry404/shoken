import React, { createContext, useContext, useEffect } from 'react';
import type { UiLanguage } from './types';
import { LOCALE_CATALOGS } from './locales';

export interface LanguageMeta {
  code: UiLanguage;
  nativeName: string;
  shortLabel: string;
  htmlLang: string;
}

export const SUPPORTED_LANGUAGES: LanguageMeta[] = [
  { code: 'zh-CN', nativeName: '简体中文', shortLabel: '简中', htmlLang: 'zh-CN' },
  { code: 'zh-TW', nativeName: '繁體中文', shortLabel: '繁中', htmlLang: 'zh-TW' },
  { code: 'en-US', nativeName: 'English', shortLabel: 'EN', htmlLang: 'en' },
  { code: 'ja-JP', nativeName: '日本語', shortLabel: '日本語', htmlLang: 'ja' },
  { code: 'ko-KR', nativeName: '한국어', shortLabel: '한국어', htmlLang: 'ko' },
  { code: 'fr-FR', nativeName: 'Français', shortLabel: 'FR', htmlLang: 'fr' },
  { code: 'de-DE', nativeName: 'Deutsch', shortLabel: 'DE', htmlLang: 'de' },
  { code: 'es-ES', nativeName: 'Español', shortLabel: 'ES', htmlLang: 'es' },
];

const SUPPORTED_SET = new Set<string>(SUPPORTED_LANGUAGES.map((l) => l.code));

export function isSupportedLanguage(value: string | null | undefined): value is UiLanguage {
  return Boolean(value && SUPPORTED_SET.has(value));
}

export function normalizeUiLanguage(value: string | null | undefined): UiLanguage {
  if (!value) return 'zh-CN';
  if (isSupportedLanguage(value)) return value;
  const lower = value.toLowerCase();
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk') || lower.startsWith('zh-mo') || lower.includes('hant')) {
    return 'zh-TW';
  }
  if (lower.startsWith('zh')) return 'zh-CN';
  if (lower.startsWith('ja')) return 'ja-JP';
  if (lower.startsWith('ko')) return 'ko-KR';
  if (lower.startsWith('fr')) return 'fr-FR';
  if (lower.startsWith('de')) return 'de-DE';
  if (lower.startsWith('es')) return 'es-ES';
  if (lower.startsWith('en')) return 'en-US';
  return 'en-US';
}

export function detectBrowserLanguage(): UiLanguage {
  if (typeof navigator === 'undefined') return 'zh-CN';
  const candidates = [...(navigator.languages ?? []), navigator.language].filter(Boolean);
  for (const cand of candidates) {
    const lower = cand.toLowerCase();
    if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk') || lower.startsWith('zh-mo') || lower.includes('hant')) {
      return 'zh-TW';
    }
    if (lower.startsWith('zh')) return 'zh-CN';
    if (lower.startsWith('ja')) return 'ja-JP';
    if (lower.startsWith('ko')) return 'ko-KR';
    if (lower.startsWith('fr')) return 'fr-FR';
    if (lower.startsWith('de')) return 'de-DE';
    if (lower.startsWith('es')) return 'es-ES';
    if (lower.startsWith('en')) return 'en-US';
  }
  return 'en-US';
}

export function getLanguageMeta(code: UiLanguage): LanguageMeta {
  return SUPPORTED_LANGUAGES.find((l) => l.code === code) ?? SUPPORTED_LANGUAGES[0]!;
}

export function translateBi(lang: UiLanguage, zh: string, en: string): string {
  if (lang === 'zh-CN') return zh;
  if (lang === 'en-US') return en;
  const catalog = LOCALE_CATALOGS[lang];
  if (!catalog) return en;
  return catalog[en] ?? catalog[zh] ?? en;
}

export function translateFormat(
  lang: UiLanguage,
  zhTemplate: string,
  enTemplate: string,
  vars: Record<string, string | number>
): string {
  const tpl = translateBi(lang, zhTemplate, enTemplate);
  return tpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) =>
    key in vars ? String(vars[key]) : match
  );
}

interface I18nContextValue {
  lang: UiLanguage;
  isEn: boolean;
  setLang: (lang: UiLanguage) => void;
  bi: (zh: string, en: string) => string;
  tf: (zhTemplate: string, enTemplate: string, vars: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'zh-CN',
  isEn: false,
  setLang: () => undefined,
  bi: (zh) => zh,
  tf: (zhTemplate, _enTemplate, vars) =>
    zhTemplate.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)),
});

export const I18nProvider: React.FC<{
  lang: UiLanguage;
  setLang: (lang: UiLanguage) => void;
  children: React.ReactNode;
}> = ({ lang, setLang, children }) => {
  const isEn = lang !== 'zh-CN';

  useEffect(() => {
    const meta = getLanguageMeta(lang);
    document.documentElement.lang = meta.htmlLang;
  }, [lang]);

  const bi = (zh: string, en: string) => translateBi(lang, zh, en);
  const tf = (zhTemplate: string, enTemplate: string, vars: Record<string, string | number>) =>
    translateFormat(lang, zhTemplate, enTemplate, vars);

  return (
    <I18nContext.Provider value={{ lang, isEn, setLang, bi, tf }}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

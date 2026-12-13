import type { UiLanguage } from '../types';
import { ZH_TW_LOCALE } from './zh-TW';
import { JA_JP_LOCALE } from './ja-JP';
import { KO_KR_LOCALE } from './ko-KR';
import { FR_FR_LOCALE } from './fr-FR';
import { DE_DE_LOCALE } from './de-DE';
import { ES_ES_LOCALE } from './es-ES';

export const LOCALE_CATALOGS: Partial<Record<UiLanguage, Record<string, string>>> = {
  'zh-TW': ZH_TW_LOCALE,
  'ja-JP': JA_JP_LOCALE,
  'ko-KR': KO_KR_LOCALE,
  'fr-FR': FR_FR_LOCALE,
  'de-DE': DE_DE_LOCALE,
  'es-ES': ES_ES_LOCALE,
};

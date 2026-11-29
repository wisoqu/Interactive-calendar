export const LANGUAGE_CODES = ["ru", "en", "ko", "ja", "zh", "fr", "ar"] as const;

export type LanguageCode = (typeof LANGUAGE_CODES)[number];
export type Language = LanguageCode;
export type Theme = "light" | "dark";

export interface LanguageOption {
  code: Language;
  native: string;
  english: string;
  short: string;
  dir: "ltr" | "rtl";
  locale: string;
}

export const LANGUAGE_OPTIONS: LanguageOption[] = [
  { code: "ru", native: "Русский", english: "Russian", short: "RU", dir: "ltr", locale: "ru-RU" },
  { code: "en", native: "English", english: "English", short: "EN", dir: "ltr", locale: "en-US" },
  { code: "ko", native: "한국어", english: "Korean", short: "KO", dir: "ltr", locale: "ko-KR" },
  { code: "ja", native: "日本語", english: "Japanese", short: "JA", dir: "ltr", locale: "ja-JP" },
  { code: "zh", native: "中文", english: "Chinese", short: "ZH", dir: "ltr", locale: "zh-CN" },
  { code: "fr", native: "Français", english: "French", short: "FR", dir: "ltr", locale: "fr-FR" },
  { code: "ar", native: "العربية", english: "Arabic", short: "AR", dir: "rtl", locale: "ar-EG" },
];

export const LANGUAGE_BY_CODE: Record<Language, LanguageOption> = Object.fromEntries(
  LANGUAGE_OPTIONS.map((option) => [option.code, option])
) as Record<Language, LanguageOption>;

export function isLanguageCode(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGE_CODES as readonly string[]).includes(value);
}

/**
 * Resolve the language on first paint: an explicit saved choice wins, then the
 * browser's ordered preferences, then Russian (the historical default).
 */
export function resolveLanguage(
  saved: string | null | undefined,
  browserCandidates: readonly string[] = []
): Language {
  if (isLanguageCode(saved)) return saved;
  for (const candidate of browserCandidates) {
    if (!candidate) continue;
    const base = candidate.toLowerCase().split("-")[0];
    if (isLanguageCode(base)) return base;
  }
  return "ru";
}

export function localeFor(lang: Language): string {
  return LANGUAGE_BY_CODE[lang].locale;
}

export function isRtlLanguage(lang: Language): boolean {
  return LANGUAGE_BY_CODE[lang].dir === "rtl";
}

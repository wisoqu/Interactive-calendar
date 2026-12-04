import React, { createContext, useContext, useState, useEffect } from "react";
import {
  isRtlLanguage,
  resolveLanguage,
  translationDict,
  type Language,
  type Theme,
  type Translations,
} from "../i18n/index.ts";

export type { Language, Theme, Translations };
export { translationDict };

interface ThemeLanguageContextType {
  lang: Language;
  setLang: (lang: Language) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  t: Translations;
}

const ThemeLanguageContext = createContext<ThemeLanguageContextType | undefined>(undefined);

function safeGetStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / sandbox restrictions in cross-origin iframes
  }
}

export const ThemeLanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>(() =>
    resolveLanguage(
      safeGetStorage("preferred_lang"),
      navigator.languages?.length ? navigator.languages : [navigator.language]
    )
  );

  const [theme, setThemeState] = useState<Theme>(() => {
    const saved = safeGetStorage("preferred_theme");
    return saved === "dark" || saved === "light" ? saved : "light";
  });

  const setLang = (newLang: Language) => {
    setLangState(newLang);
    safeSetStorage("preferred_lang", newLang);
  };

  const setTheme = (newTheme: Theme) => {
    setThemeState(newTheme);
    safeSetStorage("preferred_theme", newTheme);
  };

  useEffect(() => {
    const root = window.document.documentElement;
    root.lang = lang;
    root.dir = isRtlLanguage(lang) ? "rtl" : "ltr";
  }, [lang]);

  useEffect(() => {
    const root = window.document.documentElement;
    root.style.colorScheme = theme;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    themeColor?.setAttribute("content", theme === "dark" ? "#09090b" : "#ffffff");
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [theme]);

  const t = translationDict[lang];

  return (
    <ThemeLanguageContext.Provider value={{ lang, setLang, theme, setTheme, t }}>
      {children}
    </ThemeLanguageContext.Provider>
  );
};

export const useThemeLanguage = () => {
  const context = useContext(ThemeLanguageContext);
  if (!context) {
    throw new Error("useThemeLanguage must be used within a ThemeLanguageProvider");
  }
  return context;
};

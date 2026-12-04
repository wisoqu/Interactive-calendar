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

function readInitialTheme(): { theme: Theme; explicit: boolean } {
  const saved = safeGetStorage("preferred_theme");
  if (saved === "dark" || saved === "light") {
    return { theme: saved, explicit: true };
  }
  // First visit follows the OS/appearance setting instead of forcing light.
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return { theme: prefersDark ? "dark" : "light", explicit: false };
}

export const ThemeLanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>(() =>
    resolveLanguage(
      safeGetStorage("preferred_lang"),
      navigator.languages?.length ? navigator.languages : [navigator.language]
    )
  );

  const [initialTheme] = useState(readInitialTheme);
  const [theme, setThemeState] = useState<Theme>(initialTheme.theme);
  const [themeIsExplicit, setThemeIsExplicit] = useState(initialTheme.explicit);

  const setLang = (newLang: Language) => {
    setLangState(newLang);
    safeSetStorage("preferred_lang", newLang);
  };

  const setTheme = (newTheme: Theme) => {
    setThemeState(newTheme);
    setThemeIsExplicit(true);
    safeSetStorage("preferred_theme", newTheme);
  };

  useEffect(() => {
    // Until the person picks a theme explicitly, follow the OS live.
    if (themeIsExplicit || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) =>
      setThemeState(event.matches ? "dark" : "light");
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, [themeIsExplicit]);

  useEffect(() => {
    const root = window.document.documentElement;
    root.lang = lang;
    root.dir = isRtlLanguage(lang) ? "rtl" : "ltr";
  }, [lang]);

  useEffect(() => {
    const root = window.document.documentElement;
    root.style.colorScheme = theme;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    themeColor?.setAttribute("content", theme === "dark" ? "#09090b" : "#fafafa");
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [theme]);

  useEffect(() => {
    // Paper is always light: dark cards and white event text would otherwise
    // be printed as-is. Restore the chosen theme when the dialog closes.
    const setPrintTheme = (dark: boolean) => {
      const root = window.document.documentElement;
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute("content", dark ? "#09090b" : "#fafafa");
    };
    const beforePrint = () => setPrintTheme(false);
    const afterPrint = () => setPrintTheme(theme === "dark");
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", afterPrint);
    };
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

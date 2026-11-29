import { ar } from "./ar.ts";
import { en } from "./en.ts";
import { fr } from "./fr.ts";
import { ja } from "./ja.ts";
import { ko } from "./ko.ts";
import { ru } from "./ru.ts";
import { zh } from "./zh.ts";
import type { TranslationDict } from "./types.ts";

export * from "./languages.ts";
export type { Translations } from "./types.ts";

export const translationDict: TranslationDict = { ru, en, ko, ja, zh, fr, ar };

import React from "react";
import { Check, CheckCheck } from "lucide-react";
import type { ReadReceipt as ReadReceiptData } from "../../types.ts";
import type { Translations } from "../../i18n/types.ts";
import type { Language } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";

interface ReadReceiptProps {
  readBy?: ReadReceiptData[];
  total: number;
  createdAt: string;
  lang: Language;
  t: Translations;
}

export const ReadReceipt: React.FC<ReadReceiptProps> = ({
  readBy = [],
  total,
  createdAt,
  lang,
  t,
}) => {
  const readCount = readBy.length;
  const all = total > 0 && readCount >= total;
  const label =
    readCount === 0
      ? t.read_receipt_none
      : all
      ? t.read_receipt_all
      : t.read_receipt_some
          .replace("{read}", String(readCount))
          .replace("{total}", String(total));

  const time = new Date(createdAt);
  const timeLabel = Number.isNaN(time.getTime())
    ? ""
    : time.toLocaleTimeString(localeFor(lang), { hour: "2-digit", minute: "2-digit" });

  return (
    <span
      className="mt-1 inline-flex items-center gap-1 text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500"
      title={`${label}${timeLabel ? ` · ${timeLabel}` : ""}`}
    >
      {readCount === 0 ? (
        <Check className="h-3 w-3" aria-hidden="true" />
      ) : (
        <CheckCheck
          className={`h-3 w-3 ${all ? "text-sky-500 dark:text-sky-400" : ""}`}
          aria-hidden="true"
        />
      )}
      <span>{label}</span>
      {timeLabel && <span aria-hidden="true">· {timeLabel}</span>}
    </span>
  );
};

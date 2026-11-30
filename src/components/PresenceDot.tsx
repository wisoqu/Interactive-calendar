import React from "react";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { isOnline, lastSeenMinutes } from "../utils/presence.ts";

interface PresenceDotProps {
  lastSeenAt?: string | null;
  className?: string;
  withLabel?: boolean;
}

export const PresenceDot: React.FC<PresenceDotProps> = ({
  lastSeenAt,
  className = "",
  withLabel = false,
}) => {
  const { t } = useThemeLanguage();
  const online = isOnline(lastSeenAt);
  const minutes = lastSeenMinutes(lastSeenAt);
  const label = online
    ? t.online
    : minutes > 0
    ? t.last_seen.replace("{n}", String(minutes))
    : t.offline;

  return (
    <span
      className={`inline-flex items-center gap-1.5 ${className}`}
      title={label}
      aria-label={label}
    >
      <span
        className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white dark:ring-zinc-900 ${
          online
            ? "bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.18)]"
            : "bg-zinc-300 dark:bg-zinc-600"
        }`}
      />
      {withLabel && (
        <span
          className={`text-[10px] font-semibold ${
            online ? "text-emerald-600 dark:text-emerald-400" : "text-zinc-400 dark:text-zinc-500"
          }`}
        >
          {label}
        </span>
      )}
    </span>
  );
};

import React, { useEffect } from "react";
import { Lock, Users, ShieldAlert, AlertTriangle, CheckCircle2, X } from "lucide-react";

export type NoticeVariant = "closed" | "limit" | "error" | "warning" | "success";

export interface NoticeModalState {
  title: string;
  message: string;
  variant?: NoticeVariant;
  actionLabel?: string;
}

interface NoticeModalProps {
  notice: NoticeModalState | null;
  onClose: () => void;
  defaultActionLabel?: string;
}

export const NoticeModal: React.FC<NoticeModalProps> = ({
  notice,
  onClose,
  defaultActionLabel = "Понятно",
}) => {
  useEffect(() => {
    if (!notice) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [notice, onClose]);

  if (!notice) return null;

  const variant = notice.variant || "error";

  const renderIcon = () => {
    switch (variant) {
      case "closed":
        return <Lock className="h-5 w-5 text-red-600 dark:text-red-400" />;
      case "limit":
        return <Users className="h-5 w-5 text-amber-600 dark:text-amber-400" />;
      case "warning":
        return <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />;
      case "success":
        return <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />;
      default:
        return <ShieldAlert className="h-5 w-5 text-red-600 dark:text-red-400" />;
    }
  };

  const accentBorder =
    variant === "closed" || variant === "error"
      ? "border-red-600/25 bg-red-50/80 dark:bg-red-950/40"
      : variant === "limit" || variant === "warning"
      ? "border-amber-500/30 bg-amber-50/80 dark:bg-amber-950/40"
      : "border-emerald-600/25 bg-emerald-50/80 dark:bg-emerald-950/40";

  return (
    <div
      id="notice-popup-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="notice-popup-title"
      onClick={onClose}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-md"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md rounded-[28px] border border-white/70 bg-white/85 p-6 text-zinc-900 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/85 dark:text-zinc-100"
      >
        <button
          id="notice-popup-close-x"
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-900/5 hover:text-zinc-900 focus:outline-none dark:hover:bg-white/10 dark:hover:text-zinc-100"
          aria-label="Close"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-start gap-4 pr-6">
          <div
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border shadow-sm ${accentBorder}`}
          >
            {renderIcon()}
          </div>

          <div className="min-w-0 flex-1">
            <h3
              id="notice-popup-title"
              className="text-base font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-lg"
            >
              {notice.title}
            </h3>
            <p
              id="notice-popup-message"
              className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300 sm:text-sm"
            >
              {notice.message}
            </p>
          </div>
        </div>

        <div className="mt-6 flex justify-end border-t border-zinc-200/70 pt-4 dark:border-zinc-800/80">
          <button
            id="notice-popup-ok-btn"
            type="button"
            autoFocus
            onClick={onClose}
            className="rounded-2xl bg-zinc-900 px-6 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/20 transition-colors hover:bg-zinc-800 focus:outline-none dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            {notice.actionLabel || defaultActionLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

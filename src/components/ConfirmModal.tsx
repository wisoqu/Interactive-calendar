import React, { useEffect } from "react";

export interface ConfirmModalState {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
}

interface ConfirmModalProps {
  id?: string;
  state: ConfirmModalState | null;
  cancelLabel: string;
  onClose: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  id = "confirm-modal",
  state,
  cancelLabel,
  onClose,
}) => {
  useEffect(() => {
    if (!state) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [state, onClose]);

  if (!state) return null;

  return (
    <div
      id={id}
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[120] flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-md"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-[28px] border border-white/70 bg-white/85 p-6 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/85"
      >
        <h3 className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
          {state.title}
        </h3>
        <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
          {state.message}
        </p>
        <div className="mt-6 flex gap-2">
          <button
            id="modal-cancel-btn"
            type="button"
            onClick={onClose}
            className="min-h-11 flex-1 rounded-2xl bg-white/70 px-4 py-2.5 text-xs font-bold text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-white dark:bg-zinc-800/70 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
          >
            {cancelLabel}
          </button>
          <button
            id="modal-confirm-btn"
            type="button"
            onClick={async () => {
              const cb = state.onConfirm;
              onClose();
              await cb();
            }}
            className="min-h-11 flex-1 rounded-2xl bg-red-600 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-red-600/20 transition hover:bg-red-700"
          >
            {state.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

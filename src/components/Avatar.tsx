import React, { useEffect, useState } from "react";

type AvatarSize = "xs" | "sm" | "md" | "lg";

interface AvatarProps {
  username: string;
  url?: string | null;
  size?: AvatarSize;
  className?: string;
}

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "h-6 w-6 text-[9px]",
  sm: "h-7 w-7 text-[10px]",
  md: "h-9 w-9 text-xs",
  lg: "h-16 w-16 text-lg",
};

function initials(username: string): string {
  const clean = (username || "?").trim();
  if (!clean) return "?";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Round monochrome avatar matching the app's soft UI. Falls back to
 * initials when the user has not uploaded a picture. The image is rendered as a
 * normal <img> (never as background/HTML), so a malformed avatar cannot inject
 * markup.
 */
export const Avatar: React.FC<AvatarProps> = ({ username, url, size = "md", className = "" }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-zinc-900 font-extrabold text-white ring-1 ring-zinc-900/10 dark:bg-zinc-100 dark:text-zinc-900 dark:ring-white/15 ${SIZE_CLASSES[size]} ${className}`}
      aria-hidden="true"
      title={username}
    >
      {url && !failed ? (
        <img
          key={url}
          src={url}
          alt=""
          className="h-full w-full object-cover"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="select-none leading-none">{initials(username)}</span>
      )}
    </span>
  );
};

import { useEffect, useState } from "react";

/**
 * Reactive media query. Defaults to `false` during SSR and in jsdom, where
 * `matchMedia` is not implemented; the desktop markup is the safe default there.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    // Safari < 14 still uses the deprecated listener API.
    media.addListener?.(update);
    return () => media.removeListener?.(update);
  }, [query]);

  return matches;
}

/**
 * Phones in portrait, plus touch devices in landscape that are too short for
 * the desktop grid (e.g. 844x390). Tablets keep the wide layouts.
 */
export function useIsMobile(): boolean {
  return useMediaQuery(
    "(max-width: 767px), (hover: none) and (pointer: coarse) and (max-height: 500px)"
  );
}

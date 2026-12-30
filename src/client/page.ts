import { useSyncExternalStore } from "react";

const root = () => document.documentElement;

function watchTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(root(), { attributeFilter: ["class"] });
  return () => observer.disconnect();
}

function watchVisibility(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/** Whether bb shows its light theme; it marks the dark one on the page's root. */
export const useIsDay = () => useSyncExternalStore(watchTheme, () => !root().classList.contains("dark"));

/** False while the tab is hidden. */
export const useIsPageVisible = () => useSyncExternalStore(watchVisibility, () => !document.hidden);

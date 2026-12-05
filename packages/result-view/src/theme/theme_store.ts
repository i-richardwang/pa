export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const THEME_STORAGE_KEY = "pa-theme";

type Listener = () => void;

const listeners = new Set<Listener>();
let current = false;
let stopWatching: (() => void) | null = null;

function isResolvedTheme(value: string | undefined | null): value is ResolvedTheme {
  return value === "light" || value === "dark";
}

function readStoredPreference(): ThemePreference | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage?.getItem(THEME_STORAGE_KEY);
    return isResolvedTheme(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredPreference(preference: ThemePreference): void {
  if (typeof window === "undefined") return;
  try {
    if (preference === "system") {
      window.localStorage?.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage?.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    // Sandboxed iframes and private contexts may block storage access.
  }
}

function readTheme(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  const root = document.documentElement;
  const dataTheme = root?.dataset?.theme;
  if (isResolvedTheme(dataTheme)) return dataTheme === "dark";
  const colorScheme = root?.style?.colorScheme;
  if (isResolvedTheme(colorScheme)) return colorScheme === "dark";
  return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false;
}

function refresh(): void {
  const next = readTheme();
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function startWatching(): void {
  if (stopWatching || typeof document === "undefined" || typeof window === "undefined") return;
  current = readTheme();
  const canObserve =
    typeof MutationObserver === "function" &&
    !!document.documentElement &&
    (typeof Node === "undefined" || document.documentElement instanceof Node);
  const observer = canObserve ? new MutationObserver(refresh) : null;
  let observing = false;
  if (observer && document.documentElement) {
    try {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "style"],
      });
      observing = true;
    } catch {
      // Partial DOM shims in non-browser environments may not support MutationObserver targets.
    }
  }
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener?.("change", refresh);
  stopWatching = () => {
    if (observing) observer?.disconnect();
    media?.removeEventListener?.("change", refresh);
    stopWatching = null;
  };
}

export function applyDocumentTheme(theme: ThemePreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root) return;
  if (theme === "system") {
    if (root.dataset) delete root.dataset.theme;
    root.style?.removeProperty?.("color-scheme");
  } else {
    if (root.dataset) root.dataset.theme = theme;
    if (root.style) root.style.colorScheme = theme;
  }
  refresh();
}

export function getThemePreference(): ThemePreference {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    if (isResolvedTheme(root?.dataset?.theme)) return root.dataset.theme;
    if (isResolvedTheme(root?.style?.colorScheme)) return root.style.colorScheme;
  }
  return readStoredPreference() ?? "system";
}

export function setThemePreference(preference: ThemePreference): void {
  writeStoredPreference(preference);
  applyDocumentTheme(preference);
}

export function subscribeTheme(listener: Listener): () => void {
  listeners.add(listener);
  if (listeners.size === 1) startWatching();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopWatching?.();
  };
}

export function themeSnapshot(): boolean {
  if (!stopWatching) current = readTheme();
  return current;
}

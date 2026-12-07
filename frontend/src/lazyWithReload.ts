import { lazy, type ComponentType } from "react";

// After a deployment the built files get new names and the old ones are gone.
// A page opened before the deployment still asks for the old names when it
// loads a part on demand (the 3D view), gets "not found", and the part fails.
// The cure is to load the page again, once, so it picks up the new names.

const KEY = "karnex:reloaded-for-new-version";

export function isChunkLoadError(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError|Loading chunk/i.test(text);
}

/** Reload the page to pick up a new deployment; at most once a minute, so a real outage cannot loop. */
export function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

// Vite reports a file of a dynamic import that failed to preload; the same cure.
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (ev) => {
    if (reloadForNewVersion()) ev.preventDefault();
  });
}

/** React.lazy that reloads the page once when the part's file is gone after a deployment. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithReload<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch (err) {
      if (isChunkLoadError(err) && reloadForNewVersion()) return new Promise<never>(() => {});
      throw err;
    }
  });
}

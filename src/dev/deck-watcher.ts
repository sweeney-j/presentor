import fs, { type FSWatcher } from "node:fs";
import path from "node:path";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import type { LoadedDeckBundle } from "../stage/types.js";

export interface DeckWatcherOptions {
  deckDir: string;
  initialWatchedFiles?: ReadonlyArray<string>;
  debounceMs?: number;
  onReload: (deck: LoadedDeckBundle) => void | Promise<void>;
  onError?: (error: unknown) => void | Promise<void>;
}

export interface DeckWatcher {
  triggerReload(): Promise<void>;
  close(): Promise<void>;
}

export function createDeckWatcher(options: DeckWatcherOptions): DeckWatcher {
  const resolvedDeckDir = path.resolve(options.deckDir);
  const debounceMs = options.debounceMs ?? 15;

  let trackedFiles = new Set<string>(
    (options.initialWatchedFiles ?? [path.join(resolvedDeckDir, "deck.json")]).map((p) =>
      path.resolve(p),
    ),
  );
  trackedFiles.add(path.join(resolvedDeckDir, "deck.json"));

  const dirWatchers = new Map<string, FSWatcher>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeReloadPromise: Promise<void> | null = null;
  let reloadQueued = false;
  let closed = false;

  function scheduleReload(): void {
    if (closed) {
      return;
    }
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void runReloadPass();
    }, debounceMs);
  }

  function syncDirectoryWatchers(): void {
    if (closed) {
      return;
    }
    const desiredDirs = new Set<string>([resolvedDeckDir]);
    for (const filePath of trackedFiles) {
      desiredDirs.add(path.dirname(filePath));
    }

    for (const [dir, watcher] of dirWatchers.entries()) {
      if (!desiredDirs.has(dir)) {
        watcher.close();
        dirWatchers.delete(dir);
      }
    }

    for (const dir of desiredDirs) {
      if (dirWatchers.has(dir)) {
        continue;
      }
      try {
        const watcher = fs.watch(dir, (_eventType, filename) => {
          if (closed) {
            return;
          }
          if (!filename) {
            scheduleReload();
            return;
          }
          const candidatePath = path.resolve(dir, String(filename));
          if (trackedFiles.has(candidatePath)) {
            scheduleReload();
          }
        });
        watcher.on("error", () => {
          // Directory may have been temporarily removed during refactor; keep other watchers alive
        });
        dirWatchers.set(dir, watcher);
      } catch {
        // Directory does not exist yet (e.g. broken path in deck.json); parent deckDir remains watched
      }
    }
  }

  async function executeSingleReload(): Promise<void> {
    if (closed) {
      return;
    }
    const attemptTracked = new Set<string>();
    let nextBundle: LoadedDeckBundle;
    try {
      nextBundle = await loadDeckFromDirectory(resolvedDeckDir, {
        trackedFiles: attemptTracked,
      });
    } catch (err) {
      for (const p of attemptTracked) {
        trackedFiles.add(path.resolve(p));
      }
      syncDirectoryWatchers();
      if (!closed) {
        await options.onError?.(err);
      }
      return;
    }

    trackedFiles = new Set(Array.from(attemptTracked, (p) => path.resolve(p)));
    trackedFiles.add(path.join(resolvedDeckDir, "deck.json"));
    syncDirectoryWatchers();

    if (closed) {
      return;
    }

    try {
      await options.onReload(nextBundle);
    } catch (err) {
      if (!closed) {
        await options.onError?.(err);
      }
    }
  }

  async function runReloadPass(): Promise<void> {
    if (closed) {
      return;
    }
    if (activeReloadPromise) {
      reloadQueued = true;
      return activeReloadPromise;
    }

    activeReloadPromise = (async () => {
      do {
        reloadQueued = false;
        await executeSingleReload();
      } while (reloadQueued && !closed);
    })().finally(() => {
      activeReloadPromise = null;
    });

    return activeReloadPromise;
  }

  syncDirectoryWatchers();

  return {
    triggerReload() {
      return runReloadPass();
    },
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      for (const watcher of dirWatchers.values()) {
        watcher.close();
      }
      dirWatchers.clear();
      if (activeReloadPromise) {
        try {
          await activeReloadPromise;
        } catch {
          // Ignore errors during shutdown
        }
      }
    },
  };
}

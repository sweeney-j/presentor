import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
import { parseCliArgs, type LaunchMode } from "../cli-args.js";
import { createDeckWatcher, type DeckWatcher } from "../dev/deck-watcher.js";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import { createPreflightController } from "../preflight/preflight-runner.js";
import { toDevAuthoringError } from "../stage/mount-stage.js";
import type { LoadedDeckBundle } from "../stage/types.js";
import { createEphemeralStageSession } from "./session-partition.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

function resolveTargetLaunch(): { mode: LaunchMode; deckDir: string } {
  if (process.env.PRESENTOR_DECK_DIR) {
    const envMode = process.env.PRESENTOR_MODE === "dev" ? "dev" : "present";
    return {
      mode: envMode,
      deckDir: path.resolve(process.env.PRESENTOR_DECK_DIR),
    };
  }
  return parseCliArgs(process.argv.slice(1), process.cwd());
}

async function createStageWindow(_deckBundle: LoadedDeckBundle): Promise<BrowserWindow> {
  const stageSession = createEphemeralStageSession();

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: "#000000",
    webPreferences: {
      session: stageSession,
      preload: path.join(currentDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setMenuBarVisibility(false);

  const rendererHtmlPath = path.join(currentDir, "..", "renderer", "index.html");
  await win.loadFile(rendererHtmlPath);
  return win;
}

function broadcastToStageWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

async function bootstrap(): Promise<void> {
  const { mode, deckDir } = resolveTargetLaunch();
  let deckBundle = await loadDeckFromDirectory(deckDir);

  const preflightController = createPreflightController(deckBundle, {
    skip: mode === "dev",
    onUpdate: (snapshot) => {
      broadcastToStageWindows("presentor:preflight-update", snapshot);
    },
  });

  let deckWatcher: DeckWatcher | null = null;
  if (mode === "dev") {
    deckWatcher = createDeckWatcher({
      deckDir,
      initialWatchedFiles: deckBundle.watchedFiles,
      onReload: (nextBundle) => {
        deckBundle = nextBundle;
        preflightController.updateDeck(nextBundle);
        broadcastToStageWindows("presentor:dev-deck-update", nextBundle);
      },
      onError: (err) => {
        const maybeErrno = err as NodeJS.ErrnoException | undefined;
        broadcastToStageWindows(
          "presentor:dev-deck-error",
          toDevAuthoringError(err, maybeErrno?.path),
        );
      },
    });
  }

  ipcMain.handle("presentor:get-launch-mode", () => mode);
  ipcMain.handle("presentor:get-deck", () => deckBundle);
  ipcMain.handle("presentor:get-preflight-state", () => preflightController.getSnapshot());
  ipcMain.handle("presentor:retry-preflight", () => preflightController.retry());
  ipcMain.handle("presentor:skip-preflight", () => {
    if (mode !== "dev") {
      throw new Error("Preflight is mandatory in present mode and cannot be skipped.");
    }
    return preflightController.skip();
  });

  let cleanupStarted = false;
  let cleanupFinished = false;

  app.on("before-quit", (event) => {
    if (cleanupFinished) {
      return;
    }
    event.preventDefault();
    if (cleanupStarted) {
      return;
    }
    cleanupStarted = true;
    void Promise.all([deckWatcher?.close(), preflightController.close()]).finally(() => {
      cleanupFinished = true;
      app.quit();
    });
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  void preflightController.start();

  await app.whenReady();
  await createStageWindow(deckBundle);
}

bootstrap().catch((err) => {
  console.error("Failed to launch Presentor Stage:", err);
  app.exit(1);
});

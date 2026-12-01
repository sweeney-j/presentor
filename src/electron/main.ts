import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  type WebContents,
  type WebFrameMain,
} from "electron";
import { parseCliArgs, type LaunchMode } from "../cli-args.js";
import { createDeckWatcher, type DeckWatcher } from "../dev/deck-watcher.js";
import {
  applyKeybindingUpdate,
  createDefaultKeybindingsConfig,
  matchGlobalKeybinding,
  resolveKeybindings,
  type KeybindingUpdate,
  type RawKeybindingsConfig,
  type ResolvedKeybindings,
} from "../keybindings/keybindings.js";
import {
  loadKeybindingsFile,
  resolveDefaultKeybindingsPath,
  saveKeybindingsFile,
} from "../keybindings/load-keybindings-file.js";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import { createPreflightController } from "../preflight/preflight-runner.js";
import type {
  PresenterAction,
  PresenterStateSnapshot,
} from "../presenter/presenter-view.js";
import { toDevAuthoringError } from "../stage/mount-stage.js";
import type { LoadedDeckBundle } from "../stage/types.js";
import { createEphemeralStageSession } from "./session-partition.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

let pendingMacOpenPath: string | undefined;
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  if (filePath.trim().length > 0) {
    pendingMacOpenPath = filePath.trim();
  }
});

async function normalizeDeckTargetPath(candidatePath: string): Promise<string> {
  const resolved = path.resolve(candidatePath);
  if (path.basename(resolved) === "deck.json") {
    return path.dirname(resolved);
  }
  try {
    const stat = await fs.stat(resolved);
    if (stat.isFile()) {
      return path.dirname(resolved);
    }
  } catch {
    // Let loadDeckFromDirectory report missing/invalid paths cleanly
  }
  return resolved;
}

function resolveInitialLaunchArgs(): {
  mode: LaunchMode;
  deckDir?: string;
  keybindingsPath: string;
  runPreflight: boolean;
  windowed: boolean;
} {
  if (process.env.PRESENTOR_DECK_DIR) {
    const envMode = process.env.PRESENTOR_MODE === "dev" ? "dev" : "present";
    const envPreflight =
      process.env.PRESENTOR_PREFLIGHT === "1" || process.env.PRESENTOR_PREFLIGHT === "true";
    const envWindowed =
      process.env.PRESENTOR_WINDOWED === "1" || process.env.PRESENTOR_WINDOWED === "true";
    return {
      mode: envMode,
      deckDir: path.resolve(process.env.PRESENTOR_DECK_DIR),
      keybindingsPath: resolveDefaultKeybindingsPath(),
      runPreflight: envPreflight,
      windowed: envWindowed,
    };
  }
  const parsed = parseCliArgs(process.argv.slice(1), process.cwd(), {
    allowMissingDeckDir: true,
  });
  return {
    mode: parsed.mode,
    deckDir: parsed.deckDir,
    keybindingsPath: parsed.keybindingsPath ?? resolveDefaultKeybindingsPath(),
    runPreflight: Boolean(parsed.runPreflight),
    windowed: Boolean(parsed.windowed),
  };
}

function findChildFrameByName(
  sender: WebContents,
  sessionName: string,
): WebFrameMain | undefined {
  if (sender.isDestroyed()) {
    return undefined;
  }
  return sender.mainFrame.framesInSubtree.find(
    (frame) => frame !== sender.mainFrame && frame.name === sessionName,
  );
}

async function createStageWindow(
  _deckBundle: LoadedDeckBundle,
  getResolvedKeybindings: () => ResolvedKeybindings,
): Promise<BrowserWindow> {
  const stageSession = createEphemeralStageSession();

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    useContentSize: true,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          trafficLightPosition: { x: 14, y: 11 },
        }
      : { frame: false }),
    fullscreenable: true,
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

  // Intercept global-tier presenter shortcuts before focused cross-origin Sessions can swallow them
  win.webContents.on("before-input-event", (event, input) => {
    if (input.isComposing) {
      return;
    }
    const matched = matchGlobalKeybinding(
      {
        key: input.key,
        code: input.code,
        metaKey: input.meta,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
      },
      getResolvedKeybindings(),
    );
    if (!matched) {
      return;
    }

    event.preventDefault();
    if (input.type === "keyDown") {
      win.webContents.send("presentor:global-action", matched.action);
    }
  });

  const emitSubframeNavigation = (
    url: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ): void => {
    if (
      isMainFrame ||
      url.startsWith("chrome-error://") ||
      win.isDestroyed() ||
      win.webContents.isDestroyed()
    ) {
      return;
    }
    const childFrame = win.webContents.mainFrame.framesInSubtree.find(
      (f) => f.processId === frameProcessId && f.routingId === frameRoutingId,
    );
    if (childFrame?.name) {
      win.webContents.send("presentor:session-did-navigate", {
        sessionName: childFrame.name,
        url,
      });
    }
  };

  win.webContents.on(
    "did-frame-navigate",
    (
      _event,
      url,
      httpResponseCode,
      _httpStatusText,
      isMainFrame,
      frameProcessId,
      frameRoutingId,
    ) => {
      if (httpResponseCode < 0) {
        return;
      }
      emitSubframeNavigation(url, isMainFrame, frameProcessId, frameRoutingId);
    },
  );

  win.webContents.on(
    "did-navigate-in-page",
    (_event, url, isMainFrame, frameProcessId, frameRoutingId) => {
      emitSubframeNavigation(url, isMainFrame, frameProcessId, frameRoutingId);
    },
  );

  win.webContents.on(
    "did-fail-load",
    (
      _event,
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
      frameProcessId,
      frameRoutingId,
    ) => {
      // Ignore ERR_ABORTED (-3) caused by superseded navigations
      if (
        isMainFrame ||
        errorCode === -3 ||
        win.isDestroyed() ||
        win.webContents.isDestroyed()
      ) {
        return;
      }
      const childFrame = win.webContents.mainFrame.framesInSubtree.find(
        (f) => f.processId === frameProcessId && f.routingId === frameRoutingId,
      );
      if (childFrame?.name) {
        win.webContents.send("presentor:session-did-fail-load", {
          sessionName: childFrame.name,
          errorCode,
          errorDescription: errorDescription || `ERR_FAILED (${errorCode})`,
          url: validatedURL,
        });
      }
    },
  );

  const rendererHtmlPath = path.join(currentDir, "..", "renderer", "index.html");
  await win.loadFile(rendererHtmlPath);
  return win;
}

async function createPresenterViewWindow(deckBundle: LoadedDeckBundle): Promise<BrowserWindow> {
  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    title: deckBundle.title
      ? `${deckBundle.title} — Presenter View`
      : "Presentor — Presenter View",
    autoHideMenuBar: true,
    backgroundColor: "#090d16",
    webPreferences: {
      preload: path.join(currentDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setMenuBarVisibility(false);

  const presenterHtmlPath = path.join(currentDir, "..", "renderer", "presenter.html");
  await win.loadFile(presenterHtmlPath);
  return win;
}

function broadcastToStageWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

async function startPresentorApp(): Promise<void> {
  const {
    mode,
    deckDir: cliDeckDir,
    keybindingsPath,
    runPreflight,
    windowed,
  } = resolveInitialLaunchArgs();

  let deckDir = cliDeckDir;
  if (!deckDir) {
    await app.whenReady();
    if (pendingMacOpenPath) {
      deckDir = await normalizeDeckTargetPath(pendingMacOpenPath);
    } else {
      const picked = await dialog.showOpenDialog({
        properties: ["openDirectory"],
        title: "Open Presentor Deck",
      });
      if (picked.canceled || picked.filePaths.length === 0 || !picked.filePaths[0]) {
        app.quit();
        return;
      }
      deckDir = await normalizeDeckTargetPath(picked.filePaths[0]);
    }
  }

  const [loadedDeck, initialUserKeybindings] = await Promise.all([
    loadDeckFromDirectory(deckDir),
    loadKeybindingsFile(keybindingsPath),
  ]);
  let deckBundle = loadedDeck;
  let userKeybindings: RawKeybindingsConfig | undefined = initialUserKeybindings;
  let resolvedKeybindings = resolveKeybindings(userKeybindings, deckBundle.keybindings);

  let stageWindow: BrowserWindow | null = null;
  let presenterWindow: BrowserWindow | null = null;
  let latestPresenterState: PresenterStateSnapshot | null = null;
  let stageFullscreen = false;

  function notifyStageFullscreen(fullscreen: boolean): void {
    stageFullscreen = fullscreen;
    if (stageWindow && !stageWindow.isDestroyed() && !stageWindow.webContents.isDestroyed()) {
      stageWindow.webContents.send("presentor:fullscreen-changed", fullscreen);
    }
  }

  function notifyStageMaximized(maximized: boolean): void {
    if (stageWindow && !stageWindow.isDestroyed() && !stageWindow.webContents.isDestroyed()) {
      stageWindow.webContents.send("presentor:maximized-changed", maximized);
    }
  }

  async function setStageFullscreen(target: boolean): Promise<boolean> {
    const desired = Boolean(target);
    stageFullscreen = desired;
    if (!stageWindow || stageWindow.isDestroyed()) {
      return stageFullscreen;
    }
    if (stageWindow.isFullScreen() === desired) {
      notifyStageFullscreen(desired);
      return desired;
    }

    const win = stageWindow;
    notifyStageFullscreen(desired);
    const settled = new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        if (desired) {
          win.removeListener("enter-full-screen", finish);
        } else {
          win.removeListener("leave-full-screen", finish);
        }
        win.removeListener("closed", finish);
        resolve();
      };
      const timer = setTimeout(finish, 1000);
      if (desired) {
        win.once("enter-full-screen", finish);
      } else {
        win.once("leave-full-screen", finish);
      }
      win.once("closed", finish);
    });

    win.setFullScreen(desired);
    if (win.isFullScreen() !== desired) {
      await settled;
    }
    const actual = !win.isDestroyed() ? win.isFullScreen() : desired;
    notifyStageFullscreen(actual);
    return actual;
  }

  function notifyStagePresenterVisibility(open: boolean): void {
    if (stageWindow && !stageWindow.isDestroyed() && !stageWindow.webContents.isDestroyed()) {
      stageWindow.webContents.send("presentor:presenter-view-visibility", open);
    }
  }

  async function setPresenterWindowOpen(open: boolean): Promise<boolean> {
    if (!open) {
      if (presenterWindow && !presenterWindow.isDestroyed()) {
        presenterWindow.close();
      }
      presenterWindow = null;
      notifyStagePresenterVisibility(false);
      return false;
    }

    if (presenterWindow && !presenterWindow.isDestroyed()) {
      presenterWindow.focus();
      notifyStagePresenterVisibility(true);
      return true;
    }

    const created = await createPresenterViewWindow(deckBundle);
    presenterWindow = created;
    created.on("closed", () => {
      if (presenterWindow === created) {
        presenterWindow = null;
        notifyStagePresenterVisibility(false);
      }
    });

    if (latestPresenterState && !created.isDestroyed() && !created.webContents.isDestroyed()) {
      created.webContents.send("presentor:presenter-state", latestPresenterState);
    }
    notifyStagePresenterVisibility(true);
    return true;
  }

  const preflightController = createPreflightController(deckBundle, {
    skip: mode === "dev" && !runPreflight,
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
        resolvedKeybindings = resolveKeybindings(userKeybindings, nextBundle.keybindings);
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
  ipcMain.handle("presentor:get-windowed", () => windowed);
  ipcMain.handle("presentor:get-deck", () => deckBundle);
  ipcMain.handle("presentor:get-keybindings", () => resolvedKeybindings);
  ipcMain.handle("presentor:get-fullscreen", () =>
    stageWindow && !stageWindow.isDestroyed() ? stageWindow.isFullScreen() : stageFullscreen,
  );
  ipcMain.handle(
    "presentor:set-fullscreen",
    async (_event, fullscreen: boolean): Promise<boolean> => {
      return setStageFullscreen(Boolean(fullscreen));
    },
  );
  ipcMain.handle("presentor:toggle-fullscreen", async (): Promise<boolean> => {
    return setStageFullscreen(!stageFullscreen);
  });
  ipcMain.handle("presentor:minimize-window", (event): void => {
    const target = BrowserWindow.fromWebContents(event.sender) ?? stageWindow;
    if (target && !target.isDestroyed()) {
      target.minimize();
    }
  });
  ipcMain.handle("presentor:get-maximized", (event): boolean => {
    const target = BrowserWindow.fromWebContents(event.sender) ?? stageWindow;
    return Boolean(target && !target.isDestroyed() && target.isMaximized());
  });
  ipcMain.handle("presentor:toggle-maximize-window", (event): boolean => {
    const target = BrowserWindow.fromWebContents(event.sender) ?? stageWindow;
    if (!target || target.isDestroyed()) {
      return false;
    }
    if (target.isMaximized()) {
      target.unmaximize();
    } else {
      target.maximize();
    }
    return !target.isDestroyed() && target.isMaximized();
  });
  ipcMain.handle("presentor:close-window", (event): void => {
    const target = BrowserWindow.fromWebContents(event.sender) ?? stageWindow;
    if (target && !target.isDestroyed()) {
      setImmediate(() => {
        if (!target.isDestroyed()) {
          target.close();
        }
      });
    }
  });

  ipcMain.handle(
    "presentor:update-keybinding",
    async (_event, update: KeybindingUpdate): Promise<ResolvedKeybindings> => {
      const persistedUserConfig = applyKeybindingUpdate(userKeybindings, update);
      userKeybindings = persistedUserConfig;
      await saveKeybindingsFile(persistedUserConfig, keybindingsPath);
      resolvedKeybindings = resolveKeybindings(userKeybindings, deckBundle.keybindings);
      broadcastToStageWindows("presentor:keybindings-updated", resolvedKeybindings);
      return resolvedKeybindings;
    },
  );

  ipcMain.handle("presentor:reset-keybindings", async (): Promise<ResolvedKeybindings> => {
    const persistedDefaults = createDefaultKeybindingsConfig();
    userKeybindings = persistedDefaults;
    await saveKeybindingsFile(persistedDefaults, keybindingsPath);
    resolvedKeybindings = resolveKeybindings(userKeybindings, deckBundle.keybindings);
    broadcastToStageWindows("presentor:keybindings-updated", resolvedKeybindings);
    return resolvedKeybindings;
  });

  ipcMain.on("presentor:disengage-session", (event) => {
    event.sender.focus();
  });
  ipcMain.handle("presentor:get-preflight-state", () => preflightController.getSnapshot());
  ipcMain.handle("presentor:run-preflight", () => preflightController.retry());
  ipcMain.handle("presentor:retry-preflight", () => preflightController.retry());
  ipcMain.handle("presentor:skip-preflight", () => {
    if (mode !== "dev") {
      throw new Error("Preflight is mandatory in present mode and cannot be skipped.");
    }
    return preflightController.skip();
  });

  ipcMain.handle("presentor:toggle-presenter-view", async (): Promise<boolean> => {
    const currentlyOpen = Boolean(presenterWindow && !presenterWindow.isDestroyed());
    return setPresenterWindowOpen(!currentlyOpen);
  });

  ipcMain.handle(
    "presentor:set-presenter-view-open",
    async (_event, open: boolean): Promise<boolean> => {
      return setPresenterWindowOpen(Boolean(open));
    },
  );

  ipcMain.on("presentor:stage-state", (_event, snapshot: PresenterStateSnapshot) => {
    latestPresenterState = snapshot;
    if (
      presenterWindow &&
      !presenterWindow.isDestroyed() &&
      !presenterWindow.webContents.isDestroyed()
    ) {
      presenterWindow.webContents.send("presentor:presenter-state", snapshot);
    }
  });

  ipcMain.handle("presentor:get-presenter-state", () => latestPresenterState);

  ipcMain.on("presentor:presenter-action", (_event, action: PresenterAction) => {
    if (
      stageWindow &&
      !stageWindow.isDestroyed() &&
      !stageWindow.webContents.isDestroyed()
    ) {
      if (action.type === "disengageSession") {
        stageWindow.webContents.focus();
      }
      stageWindow.webContents.send("presentor:presenter-action", action);
    }
  });

  ipcMain.handle(
    "presentor:bridge-custom-event",
    async (
      ipcEvent,
      req: { sessionName: string; event: string; payload: unknown },
    ): Promise<boolean> => {
      const targetFrame = findChildFrameByName(ipcEvent.sender, req.sessionName);
      if (!targetFrame || targetFrame.isDestroyed()) {
        return false;
      }
      const detailJson = JSON.stringify({ event: req.event, payload: req.payload });
      await targetFrame.executeJavaScript(
        `window.dispatchEvent(new CustomEvent("presentor:message", { detail: ${detailJson} }));`,
      );
      return true;
    },
  );

  ipcMain.handle(
    "presentor:navigate-session",
    async (ipcEvent, req: { sessionName: string; url: string }): Promise<boolean> => {
      const targetFrame = findChildFrameByName(ipcEvent.sender, req.sessionName);
      if (!targetFrame || targetFrame.isDestroyed()) {
        return false;
      }
      await targetFrame.executeJavaScript(
        `window.location.assign(${JSON.stringify(req.url)});`,
      );
      return true;
    },
  );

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
  stageWindow = await createStageWindow(deckBundle, () => resolvedKeybindings);
  stageWindow.on("enter-full-screen", () => {
    notifyStageFullscreen(true);
  });
  stageWindow.on("leave-full-screen", () => {
    notifyStageFullscreen(false);
  });
  stageWindow.on("maximize", () => {
    notifyStageMaximized(true);
  });
  stageWindow.on("unmaximize", () => {
    notifyStageMaximized(false);
  });
  stageWindow.on("closed", () => {
    stageWindow = null;
    stageFullscreen = false;
    if (presenterWindow && !presenterWindow.isDestroyed()) {
      presenterWindow.close();
    }
  });
}

startPresentorApp().catch((err) => {
  console.error("Failed to launch Presentor Stage:", err);
  app.exit(1);
});

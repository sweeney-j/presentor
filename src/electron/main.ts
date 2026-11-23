import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain, type WebContents, type WebFrameMain } from "electron";
import { parseCliArgs } from "../cli-args.js";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import type { LoadedDeckBundle } from "../stage/types.js";
import { createEphemeralStageSession } from "./session-partition.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

function resolveTargetDeckDir(): string {
  if (process.env.PRESENTOR_DECK_DIR) {
    return path.resolve(process.env.PRESENTOR_DECK_DIR);
  }
  const parsed = parseCliArgs(process.argv.slice(1), process.cwd());
  return parsed.deckDir;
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

  const emitSubframeNavigation = (
    url: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ): void => {
    if (isMainFrame || win.isDestroyed() || win.webContents.isDestroyed()) {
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
      _httpResponseCode,
      _httpStatusText,
      isMainFrame,
      frameProcessId,
      frameRoutingId,
    ) => {
      emitSubframeNavigation(url, isMainFrame, frameProcessId, frameRoutingId);
    },
  );

  win.webContents.on(
    "did-navigate-in-page",
    (_event, url, isMainFrame, frameProcessId, frameRoutingId) => {
      emitSubframeNavigation(url, isMainFrame, frameProcessId, frameRoutingId);
    },
  );

  const rendererHtmlPath = path.join(currentDir, "..", "renderer", "index.html");
  await win.loadFile(rendererHtmlPath);
  return win;
}

async function bootstrap(): Promise<void> {
  const deckDir = resolveTargetDeckDir();
  const deckBundle = await loadDeckFromDirectory(deckDir);

  ipcMain.handle("presentor:get-deck", () => deckBundle);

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

  await app.whenReady();
  await createStageWindow(deckBundle);

  app.on("window-all-closed", () => {
    app.quit();
  });
}

bootstrap().catch((err) => {
  console.error("Failed to launch Presentor Stage:", err);
  app.exit(1);
});

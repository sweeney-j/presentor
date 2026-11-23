import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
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

async function bootstrap(): Promise<void> {
  const deckDir = resolveTargetDeckDir();
  const deckBundle = await loadDeckFromDirectory(deckDir);

  ipcMain.handle("presentor:get-deck", () => deckBundle);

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

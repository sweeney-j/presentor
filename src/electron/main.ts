import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
import { parseCliArgs } from "../cli-args.js";
import {
  matchGlobalKeybinding,
  resolveKeybindings,
  type ResolvedKeybindings,
} from "../keybindings/keybindings.js";
import {
  loadKeybindingsFile,
  resolveDefaultKeybindingsPath,
} from "../keybindings/load-keybindings-file.js";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import type { LoadedDeckBundle } from "../stage/types.js";
import { createEphemeralStageSession } from "./session-partition.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

function resolveLaunchConfig(): { deckDir: string; keybindingsPath: string } {
  if (process.env.PRESENTOR_DECK_DIR) {
    return {
      deckDir: path.resolve(process.env.PRESENTOR_DECK_DIR),
      keybindingsPath: resolveDefaultKeybindingsPath(),
    };
  }
  const parsed = parseCliArgs(process.argv.slice(1), process.cwd());
  return {
    deckDir: parsed.deckDir,
    keybindingsPath: parsed.keybindingsPath ?? resolveDefaultKeybindingsPath(),
  };
}

async function createStageWindow(
  _deckBundle: LoadedDeckBundle,
  resolvedKeybindings: ResolvedKeybindings,
): Promise<BrowserWindow> {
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
      resolvedKeybindings,
    );
    if (!matched) {
      return;
    }

    event.preventDefault();
    if (input.type === "keyDown") {
      win.webContents.send("presentor:global-action", matched.action);
    }
  });

  const rendererHtmlPath = path.join(currentDir, "..", "renderer", "index.html");
  await win.loadFile(rendererHtmlPath);
  return win;
}

async function bootstrap(): Promise<void> {
  const { deckDir, keybindingsPath } = resolveLaunchConfig();
  const [deckBundle, userKeybindings] = await Promise.all([
    loadDeckFromDirectory(deckDir),
    loadKeybindingsFile(keybindingsPath),
  ]);
  const resolvedKeybindings = resolveKeybindings(userKeybindings, deckBundle.keybindings);

  ipcMain.handle("presentor:get-deck", () => deckBundle);
  ipcMain.handle("presentor:get-keybindings", () => resolvedKeybindings);
  ipcMain.on("presentor:disengage-session", (event) => {
    event.sender.focus();
  });

  await app.whenReady();
  await createStageWindow(deckBundle, resolvedKeybindings);

  app.on("window-all-closed", () => {
    app.quit();
  });
}

bootstrap().catch((err) => {
  console.error("Failed to launch Presentor Stage:", err);
  app.exit(1);
});

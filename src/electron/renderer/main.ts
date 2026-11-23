import type { GlobalKeyAction, ResolvedKeybindings } from "../../keybindings/keybindings.js";
import { mountStage } from "../../stage/mount-stage.js";
import type { LoadedDeckBundle } from "../../stage/types.js";

interface PresentorHostBridge {
  getDeck(): Promise<LoadedDeckBundle>;
  getKeybindings?(): Promise<ResolvedKeybindings>;
  notifyDisengageSession?(): void;
  onGlobalAction?(listener: (action: GlobalKeyAction) => void): () => void;
}

declare global {
  interface Window {
    presentorHost?: PresentorHostBridge;
  }
}

async function bootStageRenderer(): Promise<void> {
  const rootEl = document.getElementById("stage-root");
  if (!rootEl || !window.presentorHost) {
    throw new Error("Presentor Stage host bridge is unavailable.");
  }

  const host = window.presentorHost;
  const [deck, keybindings] = await Promise.all([
    host.getDeck(),
    host.getKeybindings ? host.getKeybindings() : Promise.resolve(undefined),
  ]);
  document.title = deck.title ? `${deck.title} — Presentor` : "Presentor";

  const controller = await mountStage(deck, {
    hostContainer: rootEl,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
    },
    keybindings,
    onDisengageSession: () => {
      host.notifyDisengageSession?.();
    },
  });

  host.onGlobalAction?.((action) => {
    controller.executeKeyAction(action);
  });

  window.addEventListener("resize", () => {
    controller.resizeViewport(window.innerWidth, window.innerHeight);
  });
}

void bootStageRenderer();

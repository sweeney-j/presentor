import { mountStage } from "../../stage/mount-stage.js";
import type { LoadedDeckBundle } from "../../stage/types.js";

interface PresentorHostBridge {
  getDeck(): Promise<LoadedDeckBundle>;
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

  const deck = await window.presentorHost.getDeck();
  document.title = deck.title ? `${deck.title} — Presentor` : "Presentor";

  const controller = await mountStage(deck, {
    hostContainer: rootEl,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
    },
  });

  window.addEventListener("resize", () => {
    controller.resizeViewport(window.innerWidth, window.innerHeight);
  });
}

void bootStageRenderer();

import { mountStage, type SessionHostAdapter } from "../../stage/mount-stage.js";
import type { LoadedDeckBundle } from "../../stage/types.js";

interface PresentorHostBridge {
  getDeck(): Promise<LoadedDeckBundle>;
  dispatchSessionCustomEvent(
    sessionName: string,
    event: string,
    payload: unknown,
  ): Promise<boolean>;
  navigateSessionFrame(sessionName: string, url: string): Promise<boolean>;
  onSessionDidNavigate(
    listener: (data: { sessionName: string; url: string }) => void,
  ): () => void;
}

declare global {
  interface Window {
    presentorHost?: PresentorHostBridge;
  }
}

async function bootStageRenderer(): Promise<void> {
  const rootEl = document.getElementById("stage-root");
  const host = window.presentorHost;
  if (!rootEl || !host) {
    throw new Error("Presentor Stage host bridge is unavailable.");
  }

  const deck = await host.getDeck();
  document.title = deck.title ? `${deck.title} — Presentor` : "Presentor";

  const sessionHostAdapter: SessionHostAdapter = {
    dispatchCustomEvent(sessionName, _frameElement, event, payload): boolean {
      void host.dispatchSessionCustomEvent(sessionName, event, payload);
      return true;
    },
    navigateFrame(sessionName, frameElement, url): boolean {
      if (frameElement.getAttribute("src") === url) {
        void host.navigateSessionFrame(sessionName, url);
        return true;
      }
      frameElement.src = url;
      return true;
    },
    onSessionDidNavigate(listener): () => void {
      return host.onSessionDidNavigate(({ sessionName, url }) => {
        listener(sessionName, url);
      });
    },
  };

  const controller = await mountStage(deck, {
    hostContainer: rootEl,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
    },
    sessionHostAdapter,
  });

  window.addEventListener("resize", () => {
    controller.resizeViewport(window.innerWidth, window.innerHeight);
  });
}

void bootStageRenderer();

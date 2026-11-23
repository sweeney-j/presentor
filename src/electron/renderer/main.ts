import {
  mountPreflightGateView,
  type PreflightGateView,
} from "../../preflight/preflight-gate-view.js";
import { mountStage, type MountedStageController } from "../../stage/mount-stage.js";
import type { LoadedDeckBundle, PreflightStateSnapshot } from "../../stage/types.js";

interface PresentorHostBridge {
  getDeck(): Promise<LoadedDeckBundle>;
  getPreflightState(): Promise<PreflightStateSnapshot>;
  retryPreflight(): Promise<PreflightStateSnapshot>;
  onPreflightUpdate(listener: (state: PreflightStateSnapshot) => void): () => void;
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
  const deck = await host.getDeck();
  document.title = deck.title ? `${deck.title} — Presentor` : "Presentor";

  let stageController: MountedStageController | null = null;
  let gateView: PreflightGateView | null = null;
  let mountingStagePromise: Promise<void> | null = null;

  async function unlockAndMountStage(): Promise<void> {
    if (stageController) {
      return;
    }
    if (!mountingStagePromise) {
      mountingStagePromise = (async () => {
        gateView?.destroy();
        gateView = null;
        stageController = await mountStage(deck, {
          hostContainer: rootEl!,
          viewport: {
            width: window.innerWidth,
            height: window.innerHeight,
          },
        });
      })().finally(() => {
        mountingStagePromise = null;
      });
    }
    await mountingStagePromise;
  }

  function handlePreflightSnapshot(state: PreflightStateSnapshot): void {
    if (state.status === "passed" || state.status === "skipped") {
      void unlockAndMountStage();
      return;
    }
    if (stageController) {
      return;
    }
    if (!gateView) {
      gateView = mountPreflightGateView({
        hostContainer: rootEl!,
        deckTitle: deck.title,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
        },
        initialState: state,
        onRetry: () => {
          void host.retryPreflight();
        },
      });
    } else {
      gateView.update(state);
    }
  }

  host.onPreflightUpdate((snapshot) => {
    handlePreflightSnapshot(snapshot);
  });

  const initialPreflight = await host.getPreflightState();
  handlePreflightSnapshot(initialPreflight);

  window.addEventListener("resize", () => {
    gateView?.resizeViewport(window.innerWidth, window.innerHeight);
    stageController?.resizeViewport(window.innerWidth, window.innerHeight);
  });
}

void bootStageRenderer();

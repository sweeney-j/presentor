import type { LaunchMode } from "../../cli-args.js";
import {
  mountPreflightGateView,
  type PreflightGateView,
} from "../../preflight/preflight-gate-view.js";
import { mountStage, type MountedStageController } from "../../stage/mount-stage.js";
import type {
  DevAuthoringError,
  LoadedDeckBundle,
  PreflightStateSnapshot,
} from "../../stage/types.js";

interface PresentorHostBridge {
  getMode(): Promise<LaunchMode>;
  getDeck(): Promise<LoadedDeckBundle>;
  getPreflightState(): Promise<PreflightStateSnapshot>;
  retryPreflight(): Promise<PreflightStateSnapshot>;
  skipPreflight(): Promise<PreflightStateSnapshot>;
  onPreflightUpdate(listener: (state: PreflightStateSnapshot) => void): () => void;
  onDevDeckUpdate(listener: (deck: LoadedDeckBundle) => void): () => void;
  onDevDeckError(listener: (error: DevAuthoringError) => void): () => void;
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
  const [mode, initialDeck] = await Promise.all([host.getMode(), host.getDeck()]);
  let currentDeck = initialDeck;
  document.title = currentDeck.title ? `${currentDeck.title} — Presentor` : "Presentor";

  let stageController: MountedStageController | null = null;
  let gateView: PreflightGateView | null = null;
  let mountingStagePromise: Promise<void> | null = null;
  let pendingDevError: DevAuthoringError | null = null;
  let updateQueue: Promise<void> = Promise.resolve();

  async function unlockAndMountStage(): Promise<void> {
    if (stageController) {
      return;
    }
    if (!mountingStagePromise) {
      mountingStagePromise = (async () => {
        gateView?.destroy();
        gateView = null;
        stageController = await mountStage(currentDeck, {
          hostContainer: rootEl!,
          viewport: {
            width: window.innerWidth,
            height: window.innerHeight,
          },
          devMode: mode === "dev",
        });
        if (pendingDevError) {
          stageController.setDevError(pendingDevError);
          pendingDevError = null;
        }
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
        deckTitle: currentDeck.title,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
        },
        initialState: state,
        onRetry: () => {
          void host.retryPreflight();
        },
        onSkip:
          mode === "dev"
            ? () => {
                void host.skipPreflight();
              }
            : undefined,
      });
    } else {
      gateView.update(state);
    }
  }

  host.onPreflightUpdate((snapshot) => {
    handlePreflightSnapshot(snapshot);
  });

  if (mode === "dev") {
    host.onDevDeckUpdate((nextDeck) => {
      currentDeck = nextDeck;
      document.title = nextDeck.title ? `${nextDeck.title} — Presentor` : "Presentor";
      pendingDevError = null;
      updateQueue = updateQueue.then(async () => {
        if (stageController) {
          await stageController.updateDeck(nextDeck);
        }
      });
    });

    host.onDevDeckError((devErr) => {
      if (stageController) {
        stageController.setDevError(devErr);
      } else {
        pendingDevError = devErr;
      }
    });
  }

  const initialPreflight = await host.getPreflightState();
  handlePreflightSnapshot(initialPreflight);

  window.addEventListener("resize", () => {
    gateView?.resizeViewport(window.innerWidth, window.innerHeight);
    stageController?.resizeViewport(window.innerWidth, window.innerHeight);
  });
}

void bootStageRenderer();

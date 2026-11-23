import type { LaunchMode } from "../../cli-args.js";
import type { GlobalKeyAction, ResolvedKeybindings } from "../../keybindings/keybindings.js";
import {
  mountPreflightGateView,
  type PreflightGateView,
} from "../../preflight/preflight-gate-view.js";
import {
  mountStage,
  type MountedStageController,
  type SessionHostAdapter,
} from "../../stage/mount-stage.js";
import type {
  DevAuthoringError,
  LoadedDeckBundle,
  PreflightStateSnapshot,
} from "../../stage/types.js";

interface PresentorHostBridge {
  getMode?(): Promise<LaunchMode>;
  getDeck(): Promise<LoadedDeckBundle>;
  getKeybindings?(): Promise<ResolvedKeybindings>;
  notifyDisengageSession?(): void;
  onGlobalAction?(listener: (action: GlobalKeyAction) => void): () => void;
  getPreflightState(): Promise<PreflightStateSnapshot>;
  retryPreflight(): Promise<PreflightStateSnapshot>;
  skipPreflight?(): Promise<PreflightStateSnapshot>;
  onPreflightUpdate(listener: (state: PreflightStateSnapshot) => void): () => void;
  onDevDeckUpdate?(listener: (deck: LoadedDeckBundle) => void): () => void;
  onDevDeckError?(listener: (error: DevAuthoringError) => void): () => void;
  dispatchSessionCustomEvent?(
    sessionName: string,
    event: string,
    payload: unknown,
  ): Promise<boolean>;
  navigateSessionFrame?(sessionName: string, url: string): Promise<boolean>;
  onSessionDidNavigate?(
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
  const maybeHost = window.presentorHost;
  if (!rootEl || !maybeHost) {
    throw new Error("Presentor Stage host bridge is unavailable.");
  }
  const host: PresentorHostBridge = maybeHost;

  const [mode, initialDeck, keybindings] = await Promise.all([
    host.getMode ? host.getMode() : Promise.resolve<LaunchMode>("present"),
    host.getDeck(),
    host.getKeybindings ? host.getKeybindings() : Promise.resolve(undefined),
  ]);
  let currentDeck = initialDeck;
  document.title = currentDeck.title ? `${currentDeck.title} — Presentor` : "Presentor";

  const sessionHostAdapter: SessionHostAdapter = {
    dispatchCustomEvent(sessionName, _frameElement, event, payload): boolean {
      if (!host.dispatchSessionCustomEvent) {
        return false;
      }
      void host.dispatchSessionCustomEvent(sessionName, event, payload);
      return true;
    },
    navigateFrame(sessionName, frameElement, url): boolean {
      if (frameElement.getAttribute("src") === url && host.navigateSessionFrame) {
        void host.navigateSessionFrame(sessionName, url);
        return true;
      }
      frameElement.src = url;
      return true;
    },
    onSessionDidNavigate(listener): () => void {
      if (!host.onSessionDidNavigate) {
        return () => {};
      }
      return host.onSessionDidNavigate(({ sessionName, url }) => {
        listener(sessionName, url);
      });
    },
  };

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
          keybindings,
          sessionHostAdapter,
          onDisengageSession: () => {
            host.notifyDisengageSession?.();
          },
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
          mode === "dev" && host.skipPreflight
            ? () => {
                void host.skipPreflight?.();
              }
            : undefined,
      });
    } else {
      gateView.update(state);
    }
  }

  host.onGlobalAction?.((action) => {
    stageController?.executeKeyAction(action);
  });

  host.onPreflightUpdate((snapshot) => {
    handlePreflightSnapshot(snapshot);
  });

  if (mode === "dev") {
    host.onDevDeckUpdate?.((nextDeck) => {
      currentDeck = nextDeck;
      document.title = nextDeck.title ? `${nextDeck.title} — Presentor` : "Presentor";
      pendingDevError = null;
      updateQueue = updateQueue.then(async () => {
        if (stageController) {
          if (host.getKeybindings) {
            const nextKb = await host.getKeybindings();
            stageController.setKeybindings(nextKb);
          }
          await stageController.updateDeck(nextDeck);
        }
      });
    });

    host.onDevDeckError?.((devErr) => {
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

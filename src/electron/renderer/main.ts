import type { LaunchMode } from "../../cli-args.js";
import type {
  GlobalKeyAction,
  KeybindingUpdate,
  ResolvedKeybindings,
} from "../../keybindings/keybindings.js";
import {
  mountPreflightGateView,
  type PreflightGateView,
} from "../../preflight/preflight-gate-view.js";
import {
  buildPresenterStateSnapshot,
  executePresenterActionOnStage,
  type PresenterAction,
  type PresenterStateSnapshot,
} from "../../presenter/presenter-view.js";
import {
  mountStage,
  syncStageSessionHealthFromPreflight,
  type MountedStageController,
  type SessionHostAdapter,
} from "../../stage/mount-stage.js";
import type {
  DevAuthoringError,
  LoadedDeckBundle,
  PreflightStateSnapshot,
} from "../../stage/types.js";

interface PresentorHostApi {
  getMode?(): Promise<LaunchMode>;
  getWindowed?(): Promise<boolean>;
  getDeck(): Promise<LoadedDeckBundle>;
  getKeybindings?(): Promise<ResolvedKeybindings>;
  updateKeybinding?(update: KeybindingUpdate): Promise<ResolvedKeybindings>;
  resetKeybindings?(): Promise<ResolvedKeybindings>;
  onKeybindingsUpdated?(listener: (bindings: ResolvedKeybindings) => void): () => void;
  notifyDisengageSession?(): void;
  onGlobalAction?(listener: (action: GlobalKeyAction) => void): () => void;
  getPreflightState(): Promise<PreflightStateSnapshot>;
  runPreflight?(): Promise<PreflightStateSnapshot>;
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
  onSessionDidFailLoad?(
    listener: (data: {
      sessionName: string;
      errorCode: number;
      errorDescription: string;
      url: string;
    }) => void,
  ): () => void;
  getFullscreen?(): Promise<boolean>;
  setFullscreen?(fullscreen: boolean): Promise<boolean>;
  toggleFullscreen?(): Promise<boolean>;
  onFullscreenChanged?(listener: (fullscreen: boolean) => void): () => void;
  togglePresenterView?(): Promise<boolean>;
  setPresenterViewOpen?(open: boolean): Promise<boolean>;
  onPresenterViewVisibility?(listener: (open: boolean) => void): () => void;
  publishStageState?(state: PresenterStateSnapshot): void;
  onPresenterAction?(listener: (action: PresenterAction) => void): () => void;
}

declare global {
  interface Window {
    presentorHost?: PresentorHostApi;
  }
}

async function bootStageRenderer(): Promise<void> {
  const rootEl = document.getElementById("stage-root");
  const maybeHost = window.presentorHost;
  if (!rootEl || !maybeHost) {
    throw new Error("Presentor Stage host API is unavailable.");
  }
  const host: PresentorHostApi = maybeHost;

  const [mode, windowed, initialDeck, keybindings] = await Promise.all([
    host.getMode ? host.getMode() : Promise.resolve<LaunchMode>("present"),
    host.getWindowed ? host.getWindowed() : Promise.resolve(false),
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
    onSessionLoadFailed(listener): () => void {
      if (!host.onSessionDidFailLoad) {
        return () => {};
      }
      return host.onSessionDidFailLoad(({ sessionName, errorDescription, url }) => {
        listener(sessionName, errorDescription, url);
      });
    },
  };

  let stageController: MountedStageController | null = null;
  let gateView: PreflightGateView | null = null;
  let mountingStagePromise: Promise<void> | null = null;
  let pendingDevError: DevAuthoringError | null = null;
  let latestPreflightSnapshot: PreflightStateSnapshot | null = null;
  let autoEnteredFullscreen = false;
  let updateQueue: Promise<void> = Promise.resolve();

  function publishPresenterSnapshot(): void {
    if (!stageController || !host.publishStageState) {
      return;
    }
    host.publishStageState(buildPresenterStateSnapshot(currentDeck.title, stageController));
  }

  async function unlockAndMountStage(): Promise<void> {
    if (stageController) {
      return;
    }
    if (!mountingStagePromise) {
      mountingStagePromise = (async () => {
        let initialFullscreen = host.getFullscreen ? await host.getFullscreen() : false;
        if (!autoEnteredFullscreen && mode === "present" && !windowed) {
          autoEnteredFullscreen = true;
          initialFullscreen = host.setFullscreen ? await host.setFullscreen(true) : true;
        }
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
          fullscreen: initialFullscreen,
          onDisengageSession: () => {
            host.notifyDisengageSession?.();
          },
          onFocusHostSurface: () => {
            host.notifyDisengageSession?.();
          },
          onRunPreflight:
            mode === "dev"
              ? () => (host.runPreflight ? host.runPreflight() : host.retryPreflight())
              : undefined,
          onTogglePresenterView: () => {
            void host.togglePresenterView?.();
          },
          onToggleFullscreen: () =>
            host.toggleFullscreen ? host.toggleFullscreen() : undefined,
          onSetFullscreen: (fullscreen) =>
            host.setFullscreen ? host.setFullscreen(fullscreen) : fullscreen,
          onUpdateKeybinding: async (update) => {
            if (host.updateKeybinding) {
              const updated = await host.updateKeybinding(update);
              stageController?.setKeybindings(updated);
            }
          },
          onResetKeybindings: async () => {
            if (host.resetKeybindings) {
              const updated = await host.resetKeybindings();
              stageController?.setKeybindings(updated);
            }
          },
          onStateChange: () => {
            publishPresenterSnapshot();
          },
        });
        if (latestPreflightSnapshot) {
          syncStageSessionHealthFromPreflight(stageController, latestPreflightSnapshot);
        }
        if (pendingDevError) {
          stageController.setDevError(pendingDevError);
          pendingDevError = null;
        }
        publishPresenterSnapshot();
      })().finally(() => {
        mountingStagePromise = null;
      });
    }
    await mountingStagePromise;
  }

  function handlePreflightSnapshot(state: PreflightStateSnapshot): void {
    latestPreflightSnapshot = state;
    if (stageController) {
      syncStageSessionHealthFromPreflight(stageController, state);
      return;
    }
    if (state.status === "passed" || state.status === "skipped") {
      void unlockAndMountStage();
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
    if (!stageController) {
      return;
    }
    if (stageController.paletteOpen && action !== "openPalette") {
      stageController.closePalette();
    }
    stageController.executeKeyAction(action);
  });

  host.onKeybindingsUpdated?.((nextBindings) => {
    stageController?.setKeybindings(nextBindings);
  });

  host.onFullscreenChanged?.((fullscreen) => {
    stageController?.syncFullscreenState(fullscreen);
    stageController?.resizeViewport(window.innerWidth, window.innerHeight);
  });

  host.onPresenterViewVisibility?.((open) => {
    stageController?.setPresenterViewOpen(open);
  });

  host.onPresenterAction?.((action) => {
    if (stageController) {
      executePresenterActionOnStage(stageController, action);
    }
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

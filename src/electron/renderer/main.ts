import type {
  GlobalKeyAction,
  KeybindingAction,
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
  type MountedStageController,
  type SessionHostAdapter,
} from "../../stage/mount-stage.js";
import type { LoadedDeckBundle, PreflightStateSnapshot } from "../../stage/types.js";

interface PresentorHostBridge {
  getDeck(): Promise<LoadedDeckBundle>;
  getKeybindings?(): Promise<ResolvedKeybindings>;
  updateKeybinding?(
    tier: "global" | "stage",
    action: KeybindingAction,
    chords: readonly string[],
  ): Promise<ResolvedKeybindings>;
  resetKeybindings?(): Promise<ResolvedKeybindings>;
  onKeybindingsUpdated?(listener: (bindings: ResolvedKeybindings) => void): () => void;
  notifyDisengageSession?(): void;
  onGlobalAction?(listener: (action: GlobalKeyAction) => void): () => void;
  getPreflightState(): Promise<PreflightStateSnapshot>;
  retryPreflight(): Promise<PreflightStateSnapshot>;
  onPreflightUpdate(listener: (state: PreflightStateSnapshot) => void): () => void;
  dispatchSessionCustomEvent?(
    sessionName: string,
    event: string,
    payload: unknown,
  ): Promise<boolean>;
  navigateSessionFrame?(sessionName: string, url: string): Promise<boolean>;
  onSessionDidNavigate?(
    listener: (data: { sessionName: string; url: string }) => void,
  ): () => void;
  togglePresenterView?(): Promise<boolean>;
  setPresenterViewOpen?(open: boolean): Promise<boolean>;
  onPresenterViewVisibility?(listener: (open: boolean) => void): () => void;
  publishStageState?(state: PresenterStateSnapshot): void;
  onPresenterAction?(listener: (action: PresenterAction) => void): () => void;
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

  const [deck, keybindings] = await Promise.all([
    host.getDeck(),
    host.getKeybindings ? host.getKeybindings() : Promise.resolve(undefined),
  ]);
  document.title = deck.title ? `${deck.title} — Presentor` : "Presentor";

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

  function publishPresenterSnapshot(): void {
    if (!stageController || !host.publishStageState) {
      return;
    }
    host.publishStageState(buildPresenterStateSnapshot(deck.title, stageController));
  }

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
          keybindings,
          sessionHostAdapter,
          onDisengageSession: () => {
            host.notifyDisengageSession?.();
          },
          onFocusHostSurface: () => {
            host.notifyDisengageSession?.();
          },
          onTogglePresenterView: () => {
            void host.togglePresenterView?.();
          },
          onUpdateKeybinding: async (tier, action, chords) => {
            if (host.updateKeybinding) {
              const updated = await host.updateKeybinding(tier, action, chords);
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
        publishPresenterSnapshot();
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

  const initialPreflight = await host.getPreflightState();
  handlePreflightSnapshot(initialPreflight);

  window.addEventListener("resize", () => {
    gateView?.resizeViewport(window.innerWidth, window.innerHeight);
    stageController?.resizeViewport(window.innerWidth, window.innerHeight);
  });
}

void bootStageRenderer();

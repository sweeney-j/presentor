import { DEFAULT_KEYBINDINGS } from "../../keybindings/keybindings.js";
import {
  mountPresenterView,
  type PresenterAction,
  type PresenterStateSnapshot,
} from "../../presenter/presenter-view.js";

interface PresenterWindowHostBridge {
  getPresenterState?(): Promise<PresenterStateSnapshot | null>;
  onPresenterState?(listener: (state: PresenterStateSnapshot) => void): () => void;
  sendPresenterAction?(action: PresenterAction): void;
}

const FALLBACK_STATE: PresenterStateSnapshot = {
  focus: { owner: "stage", sessionName: null },
  canUndo: false,
  currentStep: {
    index: 0,
    totalSteps: 1,
    sceneId: "loading",
    sceneIndex: 0,
    totalScenes: 1,
    sceneStepIndex: 0,
    sceneStepCount: 0,
    title: "Waiting for Stage…",
    notes: "",
  },
  nextStep: null,
  bookmarks: [],
  sessions: [],
  keybindings: DEFAULT_KEYBINDINGS,
};

async function bootPresenterWindow(): Promise<void> {
  const rootEl = document.getElementById("presenter-root");
  const host = (window as unknown as { presentorHost?: PresenterWindowHostBridge }).presentorHost;
  if (!rootEl || !host) {
    throw new Error("Presentor Presenter View host bridge is unavailable.");
  }

  const initial = (await host.getPresenterState?.()) ?? FALLBACK_STATE;
  if (initial.deckTitle) {
    document.title = `${initial.deckTitle} — Presenter View`;
  }

  const view = mountPresenterView({
    hostContainer: rootEl,
    initialState: initial,
    onAction(action) {
      host.sendPresenterAction?.(action);
    },
  });

  host.onPresenterState?.((nextState) => {
    if (nextState.deckTitle) {
      document.title = `${nextState.deckTitle} — Presenter View`;
    }
    view.update(nextState);
  });
}

void bootPresenterWindow();

import { contextBridge, ipcRenderer } from "electron";
import type { LaunchMode } from "../cli-args.js";
import type {
  GlobalKeyAction,
  KeybindingUpdate,
  ResolvedKeybindings,
} from "../keybindings/keybindings.js";
import type {
  PresenterAction,
  PresenterStateSnapshot,
} from "../presenter/presenter-view.js";
import type {
  DevAuthoringError,
  LoadedDeckBundle,
  PreflightStateSnapshot,
} from "../stage/types.js";

function subscribeIpc<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld("presentorHost", {
  platform: process.platform,
  getMode: (): Promise<LaunchMode> => ipcRenderer.invoke("presentor:get-launch-mode"),
  getWindowed: (): Promise<boolean> => ipcRenderer.invoke("presentor:get-windowed"),
  getDeck: (): Promise<LoadedDeckBundle> => ipcRenderer.invoke("presentor:get-deck"),
  getKeybindings: (): Promise<ResolvedKeybindings> =>
    ipcRenderer.invoke("presentor:get-keybindings"),
  updateKeybinding: (update: KeybindingUpdate): Promise<ResolvedKeybindings> =>
    ipcRenderer.invoke("presentor:update-keybinding", update),
  resetKeybindings: (): Promise<ResolvedKeybindings> =>
    ipcRenderer.invoke("presentor:reset-keybindings"),
  onKeybindingsUpdated: (listener: (bindings: ResolvedKeybindings) => void): (() => void) =>
    subscribeIpc("presentor:keybindings-updated", listener),
  notifyDisengageSession: (): void => {
    ipcRenderer.send("presentor:disengage-session");
  },
  onGlobalAction: (listener: (action: GlobalKeyAction) => void): (() => void) =>
    subscribeIpc("presentor:global-action", listener),
  getPreflightState: (): Promise<PreflightStateSnapshot> =>
    ipcRenderer.invoke("presentor:get-preflight-state"),
  runPreflight: (): Promise<PreflightStateSnapshot> =>
    ipcRenderer.invoke("presentor:run-preflight"),
  retryPreflight: (): Promise<PreflightStateSnapshot> =>
    ipcRenderer.invoke("presentor:retry-preflight"),
  skipPreflight: (): Promise<PreflightStateSnapshot> =>
    ipcRenderer.invoke("presentor:skip-preflight"),
  onPreflightUpdate: (listener: (state: PreflightStateSnapshot) => void): (() => void) =>
    subscribeIpc("presentor:preflight-update", listener),
  onDevDeckUpdate: (listener: (deck: LoadedDeckBundle) => void): (() => void) =>
    subscribeIpc("presentor:dev-deck-update", listener),
  onDevDeckError: (listener: (error: DevAuthoringError) => void): (() => void) =>
    subscribeIpc("presentor:dev-deck-error", listener),
  dispatchSessionCustomEvent: (
    sessionName: string,
    event: string,
    payload: unknown,
  ): Promise<boolean> =>
    ipcRenderer.invoke("presentor:bridge-custom-event", { sessionName, event, payload }),
  navigateSessionFrame: (sessionName: string, url: string): Promise<boolean> =>
    ipcRenderer.invoke("presentor:navigate-session", { sessionName, url }),
  onSessionDidNavigate: (
    listener: (data: { sessionName: string; url: string }) => void,
  ): (() => void) => subscribeIpc("presentor:session-did-navigate", listener),
  onSessionDidFailLoad: (
    listener: (data: {
      sessionName: string;
      errorCode: number;
      errorDescription: string;
      url: string;
    }) => void,
  ): (() => void) => subscribeIpc("presentor:session-did-fail-load", listener),
  getFullscreen: (): Promise<boolean> => ipcRenderer.invoke("presentor:get-fullscreen"),
  setFullscreen: (fullscreen: boolean): Promise<boolean> =>
    ipcRenderer.invoke("presentor:set-fullscreen", fullscreen),
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke("presentor:toggle-fullscreen"),
  onFullscreenChanged: (listener: (fullscreen: boolean) => void): (() => void) =>
    subscribeIpc("presentor:fullscreen-changed", listener),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke("presentor:minimize-window"),
  getMaximized: (): Promise<boolean> => ipcRenderer.invoke("presentor:get-maximized"),
  toggleMaximizeWindow: (): Promise<boolean> =>
    ipcRenderer.invoke("presentor:toggle-maximize-window"),
  closeWindow: (): Promise<void> => ipcRenderer.invoke("presentor:close-window"),
  onMaximizedChanged: (listener: (maximized: boolean) => void): (() => void) =>
    subscribeIpc("presentor:maximized-changed", listener),
  togglePresenterView: (): Promise<boolean> =>
    ipcRenderer.invoke("presentor:toggle-presenter-view"),
  setPresenterViewOpen: (open: boolean): Promise<boolean> =>
    ipcRenderer.invoke("presentor:set-presenter-view-open", open),
  onPresenterViewVisibility: (listener: (open: boolean) => void): (() => void) =>
    subscribeIpc("presentor:presenter-view-visibility", listener),
  publishStageState: (state: PresenterStateSnapshot): void => {
    ipcRenderer.send("presentor:stage-state", state);
  },
  getPresenterState: (): Promise<PresenterStateSnapshot | null> =>
    ipcRenderer.invoke("presentor:get-presenter-state"),
  onPresenterState: (listener: (state: PresenterStateSnapshot) => void): (() => void) =>
    subscribeIpc("presentor:presenter-state", listener),
  sendPresenterAction: (action: PresenterAction): void => {
    ipcRenderer.send("presentor:presenter-action", action);
  },
  onPresenterAction: (listener: (action: PresenterAction) => void): (() => void) =>
    subscribeIpc("presentor:presenter-action", listener),
});

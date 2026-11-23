import { contextBridge, ipcRenderer } from "electron";
import type { LaunchMode } from "../cli-args.js";
import type { GlobalKeyAction, ResolvedKeybindings } from "../keybindings/keybindings.js";
import type {
  DevAuthoringError,
  LoadedDeckBundle,
  PreflightStateSnapshot,
} from "../stage/types.js";

contextBridge.exposeInMainWorld("presentorHost", {
  getMode: (): Promise<LaunchMode> => ipcRenderer.invoke("presentor:get-launch-mode"),
  getDeck: (): Promise<LoadedDeckBundle> => ipcRenderer.invoke("presentor:get-deck"),
  getKeybindings: (): Promise<ResolvedKeybindings> =>
    ipcRenderer.invoke("presentor:get-keybindings"),
  notifyDisengageSession: (): void => {
    ipcRenderer.send("presentor:disengage-session");
  },
  onGlobalAction: (listener: (action: GlobalKeyAction) => void): (() => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, action: GlobalKeyAction): void => {
      listener(action);
    };
    ipcRenderer.on("presentor:global-action", wrapped);
    return () => {
      ipcRenderer.removeListener("presentor:global-action", wrapped);
    };
  },
  getPreflightState: (): Promise<PreflightStateSnapshot> =>
    ipcRenderer.invoke("presentor:get-preflight-state"),
  retryPreflight: (): Promise<PreflightStateSnapshot> =>
    ipcRenderer.invoke("presentor:retry-preflight"),
  skipPreflight: (): Promise<PreflightStateSnapshot> =>
    ipcRenderer.invoke("presentor:skip-preflight"),
  onPreflightUpdate: (listener: (state: PreflightStateSnapshot) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: PreflightStateSnapshot): void => {
      listener(state);
    };
    ipcRenderer.on("presentor:preflight-update", handler);
    return () => {
      ipcRenderer.removeListener("presentor:preflight-update", handler);
    };
  },
  onDevDeckUpdate: (listener: (deck: LoadedDeckBundle) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, deck: LoadedDeckBundle): void => {
      listener(deck);
    };
    ipcRenderer.on("presentor:dev-deck-update", handler);
    return () => {
      ipcRenderer.removeListener("presentor:dev-deck-update", handler);
    };
  },
  onDevDeckError: (listener: (error: DevAuthoringError) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, error: DevAuthoringError): void => {
      listener(error);
    };
    ipcRenderer.on("presentor:dev-deck-error", handler);
    return () => {
      ipcRenderer.removeListener("presentor:dev-deck-error", handler);
    };
  },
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
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { sessionName: string; url: string },
    ): void => {
      listener(data);
    };
    ipcRenderer.on("presentor:session-did-navigate", handler);
    return () => {
      ipcRenderer.removeListener("presentor:session-did-navigate", handler);
    };
  },
});

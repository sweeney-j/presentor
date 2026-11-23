import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("presentorHost", {
  getMode: () => ipcRenderer.invoke("presentor:get-launch-mode"),
  getDeck: () => ipcRenderer.invoke("presentor:get-deck"),
  getPreflightState: () => ipcRenderer.invoke("presentor:get-preflight-state"),
  retryPreflight: () => ipcRenderer.invoke("presentor:retry-preflight"),
  skipPreflight: () => ipcRenderer.invoke("presentor:skip-preflight"),
  onPreflightUpdate: (listener: (state: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => {
      listener(state);
    };
    ipcRenderer.on("presentor:preflight-update", handler);
    return () => {
      ipcRenderer.removeListener("presentor:preflight-update", handler);
    };
  },
  onDevDeckUpdate: (listener: (deck: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, deck: unknown) => {
      listener(deck);
    };
    ipcRenderer.on("presentor:dev-deck-update", handler);
    return () => {
      ipcRenderer.removeListener("presentor:dev-deck-update", handler);
    };
  },
  onDevDeckError: (listener: (error: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, error: unknown) => {
      listener(error);
    };
    ipcRenderer.on("presentor:dev-deck-error", handler);
    return () => {
      ipcRenderer.removeListener("presentor:dev-deck-error", handler);
    };
  },
});

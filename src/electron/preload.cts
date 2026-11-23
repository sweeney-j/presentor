import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("presentorHost", {
  getDeck: () => ipcRenderer.invoke("presentor:get-deck"),
  getPreflightState: () => ipcRenderer.invoke("presentor:get-preflight-state"),
  retryPreflight: () => ipcRenderer.invoke("presentor:retry-preflight"),
  onPreflightUpdate: (listener: (state: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => {
      listener(state);
    };
    ipcRenderer.on("presentor:preflight-update", handler);
    return () => {
      ipcRenderer.removeListener("presentor:preflight-update", handler);
    };
  },
});

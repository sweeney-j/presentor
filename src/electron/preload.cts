import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("presentorHost", {
  getDeck: () => ipcRenderer.invoke("presentor:get-deck"),
  dispatchSessionCustomEvent: (sessionName: string, event: string, payload: unknown) =>
    ipcRenderer.invoke("presentor:bridge-custom-event", { sessionName, event, payload }),
  navigateSessionFrame: (sessionName: string, url: string) =>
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

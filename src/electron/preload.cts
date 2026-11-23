import { contextBridge, ipcRenderer } from "electron";
import type { GlobalKeyAction, ResolvedKeybindings } from "../keybindings/keybindings.js";
import type { LoadedDeckBundle } from "../stage/types.js";

contextBridge.exposeInMainWorld("presentorHost", {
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
});

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("presentorHost", {
  getDeck: () => ipcRenderer.invoke("presentor:get-deck"),
});

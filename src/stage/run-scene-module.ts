import type { SceneHandle, SceneScriptDescriptor } from "./types.js";

let globalModuleNonce = 0;

export function createSceneHandle(
  id: string,
  index: number,
  rootElement: HTMLElement,
): SceneHandle {
  return {
    id,
    index,
    root: rootElement,
    element: rootElement,
    querySelector<E extends Element = Element>(selector: string): E | null {
      return rootElement.querySelector<E>(selector);
    },
    querySelectorAll<E extends Element = Element>(selector: string): NodeListOf<E> {
      return rootElement.querySelectorAll<E>(selector);
    },
  };
}

interface SceneModuleNamespace {
  default?: (scene: SceneHandle) => unknown | Promise<unknown>;
}

export async function executeSceneScript(
  script: SceneScriptDescriptor,
  sceneHandle: SceneHandle,
): Promise<void> {
  const nonce = ++globalModuleNonce;
  const annotatedCode = `${script.code}\n//# sourceURL=${script.sourceUrl}?scene=${encodeURIComponent(sceneHandle.id)}&instance=${nonce}\n`;
  const dataUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(annotatedCode)}`;

  const mod = (await import(/* @vite-ignore */ dataUrl)) as SceneModuleNamespace;
  if (typeof mod.default === "function") {
    await mod.default(sceneHandle);
  }
}

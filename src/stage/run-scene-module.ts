import type {
  SceneHandle,
  SceneScriptDescriptor,
  SceneSessionHandle,
  SceneStepDefinition,
} from "./types.js";

let globalModuleNonce = 0;

export interface SceneRegistrationHooks {
  onRegisterStep?(definition: SceneStepDefinition): void;
  onRegisterBookmark?(name: string): void;
  onResolveSession?(name: string): SceneSessionHandle;
}

export function createSceneHandle(
  id: string,
  indexOrGetter: number | (() => number),
  rootElement: HTMLElement,
  hooks: SceneRegistrationHooks = {},
): SceneHandle {
  return {
    id,
    get index(): number {
      return typeof indexOrGetter === "function" ? indexOrGetter() : indexOrGetter;
    },
    root: rootElement,
    element: rootElement,
    querySelector<E extends Element = Element>(selector: string): E | null {
      return rootElement.querySelector<E>(selector);
    },
    querySelectorAll<E extends Element = Element>(selector: string): NodeListOf<E> {
      return rootElement.querySelectorAll<E>(selector);
    },
    step(definition: SceneStepDefinition): void {
      hooks.onRegisterStep?.(definition);
    },
    bookmark(name: string): void {
      hooks.onRegisterBookmark?.(name);
    },
    session(name: string): SceneSessionHandle {
      if (!hooks.onResolveSession) {
        throw new Error(`Unknown Session "${name}".`);
      }
      return hooks.onResolveSession(name);
    },
  };
}

interface SceneModuleNamespace {
  default?: (scene: SceneHandle) => unknown | Promise<unknown>;
}

function formatSourceUrlLabel(sourceUrl: string): string {
  if (sourceUrl.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(sourceUrl).pathname);
    } catch {
      return sourceUrl;
    }
  }
  return sourceUrl;
}

export class SceneScriptExecutionError extends Error {
  readonly sceneId: string;
  readonly sourcePath: string;

  constructor(sceneId: string, sourceUrl: string, cause: unknown) {
    const rawMessage = cause instanceof Error ? cause.message : String(cause);
    const sourcePath = formatSourceUrlLabel(sourceUrl);
    super(`Error in Scene "${sceneId}" (${sourcePath}): ${rawMessage}`);
    this.name = "SceneScriptExecutionError";
    this.sceneId = sceneId;
    this.sourcePath = sourcePath;
    if (cause instanceof Error && cause.stack) {
      this.stack = cause.stack;
    }
  }
}

export async function executeSceneScript(
  script: SceneScriptDescriptor,
  sceneHandle: SceneHandle,
): Promise<void> {
  const nonce = ++globalModuleNonce;
  const annotatedCode = `${script.code}\n//# sourceURL=${script.sourceUrl}?scene=${encodeURIComponent(sceneHandle.id)}&instance=${nonce}\n`;
  const dataUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(annotatedCode)}`;

  try {
    const mod = (await import(/* @vite-ignore */ dataUrl)) as SceneModuleNamespace;
    if (typeof mod.default === "function") {
      await mod.default(sceneHandle);
    }
  } catch (err) {
    throw new SceneScriptExecutionError(sceneHandle.id, script.sourceUrl, err);
  }
}

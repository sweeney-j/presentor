import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import {
  mountStage,
  type MountedStageController,
  type SessionHostAdapter,
} from "../stage/mount-stage.js";
import type {
  BookmarkSummary,
  LoadedDeckBundle,
  MountedSceneSummary,
  MountedSessionSummary,
  SessionDefinition,
  StageDimensions,
  StageLayoutMetrics,
  StageStepSummary,
} from "../stage/types.js";

export interface PresentorRuntimeOptions {
  viewport?: StageDimensions;
  container?: HTMLElement;
}

export interface DeckSummary {
  readonly title?: string;
  readonly directory: string;
  readonly stage: StageDimensions;
  readonly sceneCount: number;
  readonly sessions: Readonly<Record<string, SessionDefinition>>;
}

function parseKeyChordInit(chord: string): KeyboardEventInit {
  if (chord === " " || chord === "Space") {
    return { key: " ", code: "Space", bubbles: true, cancelable: true };
  }

  const tokens = chord.split("+").filter((part) => part.length > 0);
  let shiftKey = false;
  let ctrlKey = false;
  let altKey = false;
  let metaKey = false;
  let rawKey = chord;

  if (tokens.length > 1) {
    rawKey = tokens[tokens.length - 1]!;
    for (let i = 0; i < tokens.length - 1; i++) {
      const mod = tokens[i]!.toLowerCase();
      if (mod === "shift") shiftKey = true;
      else if (mod === "ctrl" || mod === "control") ctrlKey = true;
      else if (mod === "alt" || mod === "option" || mod === "opt") altKey = true;
      else if (mod === "cmd" || mod === "meta" || mod === "command" || mod === "super") {
        metaKey = true;
      }
    }
  }

  if (rawKey === "Space" || rawKey === " ") {
    return {
      key: " ",
      code: "Space",
      shiftKey,
      ctrlKey,
      altKey,
      metaKey,
      bubbles: true,
      cancelable: true,
    };
  }

  if (rawKey.length === 1 && /^[a-zA-Z]$/.test(rawKey)) {
    const key = shiftKey ? rawKey.toUpperCase() : rawKey.toLowerCase();
    return {
      key,
      code: `Key${rawKey.toUpperCase()}`,
      shiftKey,
      ctrlKey,
      altKey,
      metaKey,
      bubbles: true,
      cancelable: true,
    };
  }

  return {
    key: rawKey,
    code: rawKey,
    shiftKey,
    ctrlKey,
    altKey,
    metaKey,
    bubbles: true,
    cancelable: true,
  };
}

interface HappyDomNavigationSettings {
  beforeContentCallback: ((targetWindow: Window & typeof globalThis) => void) | null;
}

interface HappyDomApiLike {
  settings: {
    navigation: HappyDomNavigationSettings;
  };
}

function createHappyDomSessionHostAdapter(
  hostWindow: (Window & typeof globalThis) | null,
): SessionHostAdapter | undefined {
  const happyDomApi = (hostWindow as unknown as { happyDOM?: HappyDomApiLike } | null)
    ?.happyDOM;
  if (!hostWindow || !happyDomApi?.settings?.navigation) {
    return undefined;
  }

  const navSettings = happyDomApi.settings.navigation;
  const previousCallback = navSettings.beforeContentCallback;
  const frameElementBySession = new Map<string, HTMLIFrameElement>();
  const targetWindowBySession = new Map<string, Window & typeof globalThis>();
  const navigationListeners = new Set<(sessionName: string, url: string) => void>();
  const instrumentedWindows = new WeakSet<Window>();

  function emitNavigation(sessionName: string, url: string): void {
    for (const listener of navigationListeners) {
      listener(sessionName, url);
    }
  }

  function matchSessionForTargetWindow(
    targetWindow: Window & typeof globalThis,
  ): string | undefined {
    const probeToken = {};
    let matchedSession: string | undefined;
    Object.defineProperty(targetWindow, "opener", {
      value: probeToken,
      configurable: true,
    });
    try {
      for (const [sessionName, frameEl] of frameElementBySession.entries()) {
        if (frameEl.contentWindow?.opener === probeToken) {
          matchedSession = sessionName;
          break;
        }
      }
    } finally {
      delete (targetWindow as { opener?: unknown }).opener;
    }
    if (matchedSession !== undefined) {
      return matchedSession;
    }

    for (const [sessionName, prevWin] of targetWindowBySession.entries()) {
      if (prevWin.closed) {
        return sessionName;
      }
    }
    return undefined;
  }

  function instrumentTargetWindowHistory(
    sessionName: string,
    targetWindow: Window & typeof globalThis,
  ): void {
    if (instrumentedWindows.has(targetWindow)) {
      return;
    }
    instrumentedWindows.add(targetWindow);

    const origPushState = targetWindow.history.pushState.bind(targetWindow.history);
    targetWindow.history.pushState = (...args: Parameters<History["pushState"]>): void => {
      origPushState(...args);
      emitNavigation(sessionName, targetWindow.location.href);
    };

    const origReplaceState = targetWindow.history.replaceState.bind(targetWindow.history);
    targetWindow.history.replaceState = (
      ...args: Parameters<History["replaceState"]>
    ): void => {
      origReplaceState(...args);
      emitNavigation(sessionName, targetWindow.location.href);
    };

    targetWindow.addEventListener("popstate", () => {
      emitNavigation(sessionName, targetWindow.location.href);
    });
    targetWindow.addEventListener("hashchange", () => {
      emitNavigation(sessionName, targetWindow.location.href);
    });
  }

  const ourCallback = (targetWindow: Window & typeof globalThis): void => {
    previousCallback?.(targetWindow);
    const sessionName = matchSessionForTargetWindow(targetWindow);
    if (!sessionName) {
      return;
    }
    targetWindowBySession.set(sessionName, targetWindow);
    instrumentTargetWindowHistory(sessionName, targetWindow);
    emitNavigation(sessionName, targetWindow.location.href);
  };

  navSettings.beforeContentCallback = ourCallback;

  return {
    registerFrame(sessionName: string, frameElement: HTMLIFrameElement): void {
      frameElementBySession.set(sessionName, frameElement);
    },
    postBridgeMessage(
      sessionName: string,
      _frameElement: HTMLIFrameElement,
      envelope,
    ): boolean {
      const targetWin = targetWindowBySession.get(sessionName);
      if (!targetWin || targetWin.closed) {
        return false;
      }
      targetWin.postMessage(envelope, "*");
      return true;
    },
    dispatchCustomEvent(
      sessionName: string,
      _frameElement: HTMLIFrameElement,
      event: string,
      payload: unknown,
    ): boolean {
      const targetWin = targetWindowBySession.get(sessionName);
      if (!targetWin || targetWin.closed) {
        return false;
      }
      let clonedPayload = payload;
      try {
        clonedPayload = structuredClone(payload);
      } catch {
        // Keep original reference if payload is not structured-cloneable
      }
      const ev = new targetWin.CustomEvent("presentor:message", {
        detail: { event, payload: clonedPayload },
      });
      targetWin.dispatchEvent(ev);
      return true;
    },
    navigateFrame(
      _sessionName: string,
      frameElement: HTMLIFrameElement,
      url: string,
    ): boolean {
      if (frameElement.getAttribute("src") === url) {
        frameElement.setAttribute("src", "");
      }
      frameElement.setAttribute("src", url);
      return true;
    },
    getFrameUrl(sessionName: string): string | null {
      const targetWin = targetWindowBySession.get(sessionName);
      if (!targetWin || targetWin.closed) {
        return null;
      }
      return targetWin.location.href;
    },
    onSessionDidNavigate(
      listener: (sessionName: string, url: string) => void,
    ): () => void {
      navigationListeners.add(listener);
      return () => {
        navigationListeners.delete(listener);
      };
    },
    dispose(): void {
      if (navSettings.beforeContentCallback === ourCallback) {
        navSettings.beforeContentCallback = previousCallback;
      }
      navigationListeners.clear();
      frameElementBySession.clear();
      targetWindowBySession.clear();
    },
  };
}

export class PresentorRuntime {
  private readonly deckBundle: LoadedDeckBundle;
  private readonly stageController: MountedStageController;
  private readonly ownedContainer: HTMLElement | null;
  private closed = false;

  private constructor(
    deckBundle: LoadedDeckBundle,
    stageController: MountedStageController,
    ownedContainer: HTMLElement | null,
  ) {
    this.deckBundle = deckBundle;
    this.stageController = stageController;
    this.ownedContainer = ownedContainer;
  }

  static async open(
    deckDir: string,
    options: PresentorRuntimeOptions = {},
  ): Promise<PresentorRuntime> {
    const deckBundle = await loadDeckFromDirectory(deckDir);
    const viewport = options.viewport ?? { ...deckBundle.stage };

    let ownedContainer: HTMLElement | null = null;
    let hostContainer = options.container;
    if (!hostContainer) {
      ownedContainer = document.createElement("div");
      ownedContainer.setAttribute("data-presentor-runtime-root", "");
      document.body.appendChild(ownedContainer);
      hostContainer = ownedContainer;
    }

    const hostWindow =
      (hostContainer.ownerDocument.defaultView as (Window & typeof globalThis) | null) ??
      null;
    const sessionHostAdapter = createHappyDomSessionHostAdapter(hostWindow);

    const stageController = await mountStage(deckBundle, {
      hostContainer,
      viewport,
      sessionHostAdapter,
    });

    return new PresentorRuntime(deckBundle, stageController, ownedContainer);
  }

  get deck(): DeckSummary {
    const sessionsCopy: Record<string, SessionDefinition> = {};
    for (const [name, def] of Object.entries(this.deckBundle.sessions)) {
      sessionsCopy[name] = {
        name: def.name,
        url: def.url,
        viewport: { ...def.viewport },
      };
    }
    return {
      title: this.deckBundle.title,
      directory: this.deckBundle.directory,
      stage: { ...this.deckBundle.stage },
      sceneCount: this.deckBundle.scenes.length,
      sessions: sessionsCopy,
    };
  }

  get viewportElement(): HTMLElement {
    return this.stageController.viewportElement;
  }

  get stageElement(): HTMLElement {
    return this.stageController.stageElement;
  }

  get sessionLayerElement(): HTMLElement {
    return this.stageController.sessionLayerElement;
  }

  get activeSceneIndex(): number {
    return this.stageController.activeSceneIndex;
  }

  get activeScene(): MountedSceneSummary {
    return this.stageController.activeScene;
  }

  get scenes(): ReadonlyArray<MountedSceneSummary> {
    return this.stageController.scenes;
  }

  get sessions(): ReadonlyArray<MountedSessionSummary> {
    return this.stageController.sessions;
  }

  getSession(name: string): MountedSessionSummary | undefined {
    return this.stageController.getSession(name);
  }

  resetSession(name: string): void {
    this.stageController.resetSession(name);
  }

  get activeStepIndex(): number {
    return this.stageController.activeStepIndex;
  }

  get activeStep(): StageStepSummary {
    return this.stageController.activeStep;
  }

  get steps(): ReadonlyArray<StageStepSummary> {
    return this.stageController.steps;
  }

  get bookmarks(): ReadonlyArray<BookmarkSummary> {
    return this.stageController.bookmarks;
  }

  get canUndo(): boolean {
    return this.stageController.canUndo;
  }

  get transitionsSuppressed(): boolean {
    return this.stageController.transitionsSuppressed;
  }

  getStageLayout(): StageLayoutMetrics {
    return this.stageController.getStageLayout();
  }

  resizeViewport(width: number, height: number): void {
    this.stageController.resizeViewport(width, height);
  }

  stepForward(): boolean {
    return this.stageController.stepForward();
  }

  stepBack(): boolean {
    return this.stageController.stepBack();
  }

  nextBookmark(): boolean {
    return this.stageController.nextBookmark();
  }

  prevBookmark(): boolean {
    return this.stageController.prevBookmark();
  }

  jumpToBookmark(bookmarkName: string): boolean {
    return this.stageController.jumpToBookmark(bookmarkName);
  }

  jumpToScene(sceneIdOrIndex: string | number): boolean {
    return this.stageController.jumpToScene(sceneIdOrIndex);
  }

  undo(): boolean {
    return this.stageController.undo();
  }

  pressKey(keyOrInit: string | KeyboardEventInit): void {
    const win = this.viewportElement.ownerDocument.defaultView ?? window;
    const init: KeyboardEventInit =
      typeof keyOrInit === "string"
        ? parseKeyChordInit(keyOrInit)
        : { bubbles: true, cancelable: true, ...keyOrInit };

    win.dispatchEvent(new win.KeyboardEvent("keydown", init));
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.stageController.destroy();
    this.ownedContainer?.remove();
  }
}

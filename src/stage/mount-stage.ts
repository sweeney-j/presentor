import {
  matchKeybinding,
  resolveKeybindings,
  type KeybindingAction,
  type ResolvedKeybindings,
} from "../keybindings/keybindings.js";
import {
  mountCommandPalette,
  type MountedCommandPalette,
  type PaletteViewMode,
} from "../palette/command-palette.js";
import { createSceneHandle, executeSceneScript } from "./run-scene-module.js";
import { scopeSceneCss } from "./scope-css.js";
import { measureSessionSlot } from "./session-geometry.js";
import {
  DEFAULT_DESKTOP_SESSION_VIEWPORT,
  parseSessionViewport,
  type RawViewportSpec,
} from "./session-viewport.js";
import type {
  BookmarkSummary,
  FocusState,
  LoadedDeckBundle,
  MountedSceneSummary,
  MountedSessionSummary,
  PresentorBridgeEnvelope,
  SceneSessionHandle,
  SceneStepDefinition,
  SessionBridgeMessage,
  SessionSlotGeometry,
  StageDimensions,
  StageLayoutMetrics,
  StageStepSummary,
} from "./types.js";

const BASE_STAGE_CSS = `
.presentor-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  background: #000000;
  overflow: hidden;
  user-select: none;
}

.presentor-stage {
  position: absolute;
  transform-origin: 0 0;
  overflow: hidden;
  box-sizing: border-box;
}

.presentor-stage:focus {
  outline: none;
}

.presentor-focus-cue {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  pointer-events: none;
  z-index: 2147483646;
  opacity: 0;
  box-shadow: inset 0 0 0 2px rgba(56, 189, 248, 0.78);
  transition: opacity 140ms ease;
}

.presentor-stage[data-session-focused="true"] > .presentor-focus-cue {
  opacity: 1;
}

.presentor-scenes {
  position: relative;
  width: 100%;
  height: 100%;
}

:where(.presentor-scene) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
}

:where(.presentor-scene[data-active="false"]) {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}

:where(.presentor-scene[data-active="true"]) {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

:where(presentor-session) {
  display: block;
  position: relative;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  pointer-events: none;
}

.presentor-sessions {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.presentor-session-host {
  position: absolute;
  overflow: hidden;
  box-sizing: border-box;
  transform-origin: 50% 50%;
}

.presentor-session-host[data-morph-ready="true"] {
  transition:
    left 300ms ease,
    top 300ms ease,
    width 300ms ease,
    height 300ms ease,
    border-radius 300ms ease,
    opacity 300ms ease,
    transform 300ms ease;
}

.presentor-session-frame {
  position: absolute;
  border: 0;
  transform-origin: 0 0;
}

.presentor-session-host[data-morph-ready="true"] > .presentor-session-frame {
  transition:
    left 300ms ease,
    top 300ms ease,
    width 300ms ease,
    height 300ms ease,
    transform 300ms ease;
}
`;

const TRANSITION_SUPPRESSION_CSS = `
.presentor-stage[data-transitions-suppressed="true"],
.presentor-stage[data-transitions-suppressed="true"] *,
.presentor-stage[data-transitions-suppressed="true"] *::before,
.presentor-stage[data-transitions-suppressed="true"] *::after {
  transition: none !important;
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  animation-duration: 0s !important;
  animation-delay: 0s !important;
}
`;

export function computeStageLayout(
  stage: StageDimensions,
  viewport: StageDimensions,
): StageLayoutMetrics {
  const logicalWidth = stage.width;
  const logicalHeight = stage.height;
  const viewportWidth = Math.max(0, viewport.width);
  const viewportHeight = Math.max(0, viewport.height);

  const scale =
    viewportWidth > 0 && viewportHeight > 0
      ? Math.min(viewportWidth / logicalWidth, viewportHeight / logicalHeight)
      : 1;

  const scaledWidth = logicalWidth * scale;
  const scaledHeight = logicalHeight * scale;
  const offsetX = (viewportWidth - scaledWidth) / 2;
  const offsetY = (viewportHeight - scaledHeight) / 2;

  return {
    logicalWidth,
    logicalHeight,
    viewportWidth,
    viewportHeight,
    scale,
    scaledWidth,
    scaledHeight,
    offsetX,
    offsetY,
  };
}

export interface SessionHostAdapter {
  registerFrame?(sessionName: string, frameElement: HTMLIFrameElement): void;
  postBridgeMessage?(
    sessionName: string,
    frameElement: HTMLIFrameElement,
    envelope: PresentorBridgeEnvelope,
  ): boolean;
  dispatchCustomEvent?(
    sessionName: string,
    frameElement: HTMLIFrameElement,
    event: string,
    payload: unknown,
  ): boolean;
  navigateFrame?(
    sessionName: string,
    frameElement: HTMLIFrameElement,
    url: string,
  ): boolean;
  getFrameUrl?(sessionName: string, frameElement: HTMLIFrameElement): string | null;
  onSessionDidNavigate?(listener: (sessionName: string, url: string) => void): () => void;
  dispose?(): void;
}

export interface MountStageOptions {
  hostContainer: HTMLElement;
  viewport: StageDimensions;
  keybindings?: ResolvedKeybindings;
  sessionHostAdapter?: SessionHostAdapter;
  presenterViewOpen?: boolean;
  onDisengageSession?: () => void;
  onFocusHostSurface?: () => void;
  onTogglePresenterView?: () => void;
  onUpdateKeybinding?: (
    tier: "global" | "stage",
    action: KeybindingAction,
    chords: readonly string[],
  ) => void | Promise<void>;
  onResetKeybindings?: () => void | Promise<void>;
  onStateChange?: () => void;
}

export interface MountedStageController {
  readonly viewportElement: HTMLElement;
  readonly stageElement: HTMLElement;
  readonly sessionLayerElement: HTMLElement;
  readonly paletteElement: HTMLElement | null;
  readonly focus: FocusState;
  readonly keybindings: ResolvedKeybindings;
  readonly paletteOpen: boolean;
  readonly presenterViewOpen: boolean;
  setKeybindings(next: ResolvedKeybindings): void;
  setPresenterViewOpen(open: boolean): void;
  readonly activeSceneIndex: number;
  readonly activeScene: MountedSceneSummary;
  readonly scenes: ReadonlyArray<MountedSceneSummary>;
  readonly sessions: ReadonlyArray<MountedSessionSummary>;
  getSession(name: string): MountedSessionSummary | undefined;
  resetSession(name: string): void;
  syncSessions(): void;
  engageSession(sessionName: string): boolean;
  disengageSession(): boolean;
  readonly activeStepIndex: number;
  readonly activeStep: StageStepSummary;
  readonly steps: ReadonlyArray<StageStepSummary>;
  readonly bookmarks: ReadonlyArray<BookmarkSummary>;
  readonly canUndo: boolean;
  readonly transitionsSuppressed: boolean;
  getStageLayout(): StageLayoutMetrics;
  resizeViewport(width: number, height: number): void;
  stepForward(): boolean;
  stepBack(): boolean;
  forceStepForward(): boolean;
  forceStepBack(): boolean;
  openPalette(initialMode?: PaletteViewMode): void;
  closePalette(): void;
  togglePalette(): boolean;
  executeKeyAction(action: KeybindingAction): boolean;
  nextBookmark(): boolean;
  prevBookmark(): boolean;
  jumpToBookmark(bookmarkName: string): boolean;
  jumpToScene(sceneIdOrIndex: string | number): boolean;
  undo(): boolean;
  destroy(): void;
}

interface SessionRecord {
  readonly name: string;
  readonly initialUrl: string;
  scriptedUrl: string;
  url: string;
  drifted: boolean;
  pendingNavigationUrl: string | null;
  readonly pendingBridgeMessages: SessionBridgeMessage[];
  readonly defaultViewport: StageDimensions;
  stepViewport: StageDimensions | null;
  viewport: StageDimensions;
  visible: boolean;
  lastBridgeMessage: SessionBridgeMessage | null;
  readonly hostElement: HTMLElement;
  readonly frameElement: HTMLIFrameElement;
  readonly innerEngageHandler: () => void;
  activeSlotElement: HTMLElement | null;
  geometry: SessionSlotGeometry | null;
}

interface SessionCanonicalSnapshot {
  readonly scriptedUrl: string;
  readonly stepViewport: StageDimensions | null;
  readonly effectiveViewport: StageDimensions;
}

function normalizeSessionUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "";
  }
  try {
    return new URL(trimmed).href;
  } catch {
    return trimmed;
  }
}

export async function mountStage(
  deck: LoadedDeckBundle,
  options: MountStageOptions,
): Promise<MountedStageController> {
  const doc = options.hostContainer.ownerDocument;
  const win = doc.defaultView;
  let currentViewport: StageDimensions = { ...options.viewport };
  let activeIndex = 0;

  const viewportEl = doc.createElement("div");
  viewportEl.className = "presentor-viewport";
  viewportEl.setAttribute("data-presentor-viewport", "");

  const baseStyleEl = doc.createElement("style");
  baseStyleEl.setAttribute("data-presentor-base-styles", "");
  baseStyleEl.textContent = BASE_STAGE_CSS;
  viewportEl.appendChild(baseStyleEl);

  const stageEl = doc.createElement("div");
  stageEl.className = "presentor-stage";
  stageEl.tabIndex = -1;
  stageEl.setAttribute("data-presentor-stage", "");
  stageEl.setAttribute("data-logical-width", String(deck.stage.width));
  stageEl.setAttribute("data-logical-height", String(deck.stage.height));
  viewportEl.appendChild(stageEl);

  const scenesContainerEl = doc.createElement("div");
  scenesContainerEl.className = "presentor-scenes";
  scenesContainerEl.setAttribute("data-presentor-scenes", "");
  stageEl.appendChild(scenesContainerEl);

  const sessionLayerEl = doc.createElement("div");
  sessionLayerEl.className = "presentor-sessions";
  sessionLayerEl.setAttribute("data-presentor-sessions", "");
  stageEl.appendChild(sessionLayerEl);

  const focusCueEl = doc.createElement("div");
  focusCueEl.className = "presentor-focus-cue";
  focusCueEl.setAttribute("data-presentor-focus-cue", "");
  focusCueEl.setAttribute("aria-hidden", "true");
  stageEl.appendChild(focusCueEl);

  const stageMountCounter = Math.random().toString(36).slice(2, 8);
  const sceneElements: HTMLElement[] = [];

  for (let index = 0; index < deck.scenes.length; index++) {
    const sceneDef = deck.scenes[index]!;
    const scopeId = `scene-${stageMountCounter}-${index}`;

    if (sceneDef.styles.length > 0) {
      const scopedStyleEl = doc.createElement("style");
      scopedStyleEl.setAttribute("data-presentor-scene-styles", sceneDef.id);
      scopedStyleEl.textContent = sceneDef.styles
        .map((rawCss) => scopeSceneCss(rawCss, scopeId))
        .join("\n");
      viewportEl.appendChild(scopedStyleEl);
    }

    const sceneEl = doc.createElement("div");
    sceneEl.className = "presentor-scene";
    sceneEl.setAttribute("data-presentor-scene", sceneDef.id);
    sceneEl.setAttribute("data-scene-index", String(index));
    sceneEl.setAttribute("data-scene-scope", scopeId);
    sceneEl.innerHTML = sceneDef.html;
    scenesContainerEl.appendChild(sceneEl);
    sceneElements.push(sceneEl);
  }

  interface TimelineBeat {
    readonly index: number;
    readonly sceneId: string;
    readonly sceneIndex: number;
    readonly sceneStepIndex: number;
    readonly bookmark?: string;
    readonly title?: string;
    readonly notes?: string;
    readonly definition?: SceneStepDefinition;
  }

  const perSceneSteps: SceneStepDefinition[][] = deck.scenes.map(() => []);
  const perSceneEntryBookmarks: Array<string | undefined> = deck.scenes.map((s) =>
    s.bookmark?.trim() ? s.bookmark : undefined,
  );
  const perSceneActiveStepIndex: number[] = deck.scenes.map(() => 0);

  function syncSceneAttributes(): void {
    for (let i = 0; i < sceneElements.length; i++) {
      const el = sceneElements[i]!;
      const isActive = i === activeIndex;
      el.setAttribute("data-active", isActive ? "true" : "false");
      el.setAttribute("aria-hidden", isActive ? "false" : "true");
      el.setAttribute(
        "data-scene-position",
        i < activeIndex ? "past" : i > activeIndex ? "future" : "active",
      );
      el.setAttribute("data-scene-step", String(perSceneActiveStepIndex[i] ?? 0));
    }
  }

  let resolvedKeybindings: ResolvedKeybindings =
    options.keybindings ?? resolveKeybindings(deck.keybindings);
  let currentLayout = computeStageLayout(deck.stage, currentViewport);
  const sessionRecords = new Map<string, SessionRecord>();
  let anonymousSlotCounter = 0;
  let isBooting = true;
  let isDisengaging = false;
  let focusState: FocusState = { owner: "stage", sessionName: null };
  let paletteOpen = false;
  let presenterViewOpen = Boolean(options.presenterViewOpen);
  let mountedPalette: MountedCommandPalette | null = null;
  let mountPaletteImpl: ((initialMode?: PaletteViewMode) => void) | null = null;

  function notifyStateChanged(): void {
    if (!isBooting) {
      mountedPalette?.refresh();
      options.onStateChange?.();
    }
  }

  function syncPaletteAttributes(): void {
    const val = paletteOpen ? "true" : "false";
    stageEl.setAttribute("data-palette-open", val);
    viewportEl.setAttribute("data-palette-open", val);
  }

  function openPalette(initialMode: PaletteViewMode = "commands"): void {
    if (paletteOpen && mountedPalette) {
      if (initialMode === "settings") {
        mountedPalette.openSettingsView();
      } else {
        mountedPalette.openCommandsView();
      }
      return;
    }
    paletteOpen = true;
    syncPaletteAttributes();
    options.onFocusHostSurface?.();
    mountPaletteImpl?.(initialMode);
    options.onStateChange?.();
  }

  function closePalette(): void {
    if (!paletteOpen && !mountedPalette) {
      return;
    }
    paletteOpen = false;
    syncPaletteAttributes();
    mountedPalette?.destroy();
    mountedPalette = null;

    if (focusState.owner === "session") {
      const focusedRecord = sessionRecords.get(focusState.sessionName);
      if (focusedRecord && focusedRecord.visible) {
        focusedRecord.frameElement.focus({ preventScroll: true });
      }
    } else {
      stageEl.focus({ preventScroll: true });
    }
    options.onStateChange?.();
  }

  function togglePalette(): boolean {
    if (paletteOpen) {
      closePalette();
    } else {
      openPalette();
    }
    return paletteOpen;
  }

  function setKeybindings(next: ResolvedKeybindings): void {
    resolvedKeybindings = next;
    notifyStateChanged();
  }

  function setPresenterViewOpen(open: boolean): void {
    if (presenterViewOpen === open) {
      return;
    }
    presenterViewOpen = open;
    notifyStateChanged();
  }

  function syncFocusAttributes(): void {
    const isSessionFocused = focusState.owner === "session";
    stageEl.setAttribute("data-focus-owner", focusState.owner);
    stageEl.setAttribute("data-session-focused", isSessionFocused ? "true" : "false");
    viewportEl.setAttribute("data-session-focused", isSessionFocused ? "true" : "false");

    if (focusState.owner === "session") {
      stageEl.setAttribute("data-focused-session", focusState.sessionName);
    } else {
      stageEl.removeAttribute("data-focused-session");
    }

    for (const record of sessionRecords.values()) {
      const recordFocused =
        focusState.owner === "session" && focusState.sessionName === record.name;
      record.hostElement.setAttribute("data-focused", recordFocused ? "true" : "false");
    }
  }

  function disengageSession(): boolean {
    if (focusState.owner === "stage") {
      return false;
    }
    const prevRecord = sessionRecords.get(focusState.sessionName);
    isDisengaging = true;
    try {
      focusState = { owner: "stage", sessionName: null };
      syncFocusAttributes();

      if (prevRecord) {
        try {
          const innerActive = prevRecord.frameElement.contentDocument?.activeElement;
          if (
            innerActive &&
            "blur" in innerActive &&
            typeof (innerActive as HTMLElement).blur === "function"
          ) {
            (innerActive as HTMLElement).blur();
          }
        } catch {
          // Cross-origin frame
        }
        prevRecord.hostElement.inert = true;
        prevRecord.frameElement.blur();
      }

      win?.focus?.();
      stageEl.focus({ preventScroll: true });
      if (prevRecord) {
        prevRecord.hostElement.inert = false;
      }
      options.onDisengageSession?.();
    } finally {
      isDisengaging = false;
    }
    notifyStateChanged();
    return true;
  }

  function reconcileFocusIfSessionHidden(): void {
    if (focusState.owner !== "session") {
      return;
    }
    const record = sessionRecords.get(focusState.sessionName);
    if (!record || !record.visible) {
      disengageSession();
    }
  }

  function wireSessionInnerDocument(record: SessionRecord): void {
    try {
      const innerDoc = record.frameElement.contentDocument;
      if (!innerDoc) {
        return;
      }
      innerDoc.addEventListener("pointerdown", record.innerEngageHandler, true);
      innerDoc.addEventListener("mousedown", record.innerEngageHandler, true);
      innerDoc.addEventListener("click", record.innerEngageHandler, true);
      innerDoc.addEventListener("focus", record.innerEngageHandler, true);
      innerDoc.addEventListener("focusin", record.innerEngageHandler, true);

      const innerWin = record.frameElement.contentWindow;
      if (innerWin && typeof innerWin.addEventListener === "function") {
        innerWin.addEventListener("pointerdown", record.innerEngageHandler, true);
        innerWin.addEventListener("mousedown", record.innerEngageHandler, true);
        innerWin.addEventListener("click", record.innerEngageHandler, true);
        innerWin.addEventListener("focus", record.innerEngageHandler, true);
        innerWin.addEventListener("focusin", record.innerEngageHandler, true);
      }
    } catch {
      // Cross-origin frame: window blur / doc.activeElement handles engagement
    }
  }

  function engageSession(sessionName: string): boolean {
    syncSessions();
    const record = sessionRecords.get(sessionName);
    if (!record || !record.visible) {
      return false;
    }

    const focusChanged =
      focusState.owner !== "session" || focusState.sessionName !== sessionName;
    focusState = { owner: "session", sessionName };
    syncFocusAttributes();

    let innerHasFocus = false;
    try {
      const innerDoc = record.frameElement.contentDocument;
      if (
        innerDoc &&
        innerDoc.activeElement &&
        innerDoc.activeElement !== innerDoc.body &&
        innerDoc.activeElement !== innerDoc.documentElement
      ) {
        innerHasFocus = true;
      }
    } catch {
      // Cross-origin frame
    }

    if (!innerHasFocus && doc.activeElement !== record.frameElement) {
      record.frameElement.focus({ preventScroll: true });
    }

    if (focusChanged) {
      notifyStateChanged();
    }
    return true;
  }

  function resolveSlotSessionName(slotEl: HTMLElement): string {
    const explicit =
      slotEl.getAttribute("name")?.trim() ||
      slotEl.getAttribute("data-session-name")?.trim() ||
      slotEl.getAttribute("id")?.trim();
    if (explicit) {
      return explicit;
    }
    const srcAttr = slotEl.getAttribute("src")?.trim();
    if (srcAttr) {
      slotEl.setAttribute("data-session-name", srcAttr);
      return srcAttr;
    }
    const generated = `session-${++anonymousSlotCounter}`;
    slotEl.setAttribute("data-session-name", generated);
    return generated;
  }

  function ensureSessionRecord(
    name: string,
    initialUrl: string,
    defaultViewport: StageDimensions,
  ): SessionRecord {
    const existing = sessionRecords.get(name);
    if (existing) {
      return existing;
    }

    const hostEl = doc.createElement("div");
    hostEl.className = "presentor-session-host";
    hostEl.setAttribute("data-presentor-session-host", name);
    hostEl.setAttribute("data-active", "false");
    hostEl.setAttribute("data-morph-ready", "false");
    hostEl.setAttribute("data-focused", "false");
    hostEl.setAttribute("aria-hidden", "true");
    hostEl.style.visibility = "hidden";
    hostEl.style.opacity = "0";
    hostEl.style.pointerEvents = "none";

    const frameEl = doc.createElement("iframe");
    frameEl.className = "presentor-session-frame";
    frameEl.name = name;
    frameEl.setAttribute("data-presentor-session-frame", name);
    frameEl.style.width = `${defaultViewport.width}px`;
    frameEl.style.height = `${defaultViewport.height}px`;
    frameEl.style.left = "0px";
    frameEl.style.top = "0px";
    frameEl.style.transform = "scale(1)";
    frameEl.setAttribute("data-viewport-width", String(defaultViewport.width));
    frameEl.setAttribute("data-viewport-height", String(defaultViewport.height));
    frameEl.setAttribute("data-viewport-scale", "1");

    hostEl.appendChild(frameEl);
    sessionLayerEl.appendChild(hostEl);

    const record: SessionRecord = {
      name,
      initialUrl,
      scriptedUrl: initialUrl,
      url: initialUrl,
      drifted: false,
      pendingNavigationUrl: initialUrl ? normalizeSessionUrl(initialUrl) : null,
      pendingBridgeMessages: [],
      defaultViewport: { ...defaultViewport },
      stepViewport: null,
      viewport: { ...defaultViewport },
      visible: false,
      lastBridgeMessage: null,
      hostElement: hostEl,
      frameElement: frameEl,
      innerEngageHandler: () => {
        if (isBooting) {
          return;
        }
        if (record.visible) {
          engageSession(record.name);
        } else {
          stageEl.focus({ preventScroll: true });
        }
      },
      activeSlotElement: null,
      geometry: null,
    };

    const onHostInteract = (): void => {
      if (!isBooting && record.visible) {
        engageSession(record.name);
      }
    };
    hostEl.addEventListener("pointerdown", onHostInteract);
    hostEl.addEventListener("mousedown", onHostInteract);
    hostEl.addEventListener("click", onHostInteract);

    frameEl.addEventListener("focus", () => {
      if (isBooting) {
        return;
      }
      if (record.visible) {
        engageSession(record.name);
      } else {
        stageEl.focus({ preventScroll: true });
      }
    });

    frameEl.addEventListener("load", () => {
      wireSessionInnerDocument(record);
      if (!options.sessionHostAdapter?.onSessionDidNavigate) {
        try {
          const loadedHref = frameEl.contentWindow?.location?.href;
          if (loadedHref) {
            handleObservedSessionUrl(record, loadedHref);
          }
        } catch {
          // Cross-origin frame without host adapter
        }
      }
      record.pendingNavigationUrl = null;
      flushPendingBridgeMessages(record);
    });

    frameEl.addEventListener("error", () => {
      record.pendingNavigationUrl = null;
      record.pendingBridgeMessages.length = 0;
    });

    sessionRecords.set(name, record);
    options.sessionHostAdapter?.registerFrame?.(name, frameEl);

    if (initialUrl) {
      frameEl.src = initialUrl;
    }
    wireSessionInnerDocument(record);

    return record;
  }

  function flushPendingBridgeMessages(record: SessionRecord): void {
    if (record.pendingBridgeMessages.length > 0) {
      const queued = record.pendingBridgeMessages.splice(0);
      for (const msg of queued) {
        deliverBridgeMessageNow(record, msg.event, msg.payload);
      }
    }
  }

  function handleObservedSessionUrl(record: SessionRecord, observedUrl: string): void {
    const trimmed = observedUrl.trim();
    if (!trimmed) {
      return;
    }
    if (
      trimmed === "about:blank" &&
      record.scriptedUrl !== "" &&
      record.scriptedUrl !== "about:blank"
    ) {
      return;
    }

    const normObserved = normalizeSessionUrl(trimmed);
    const normScripted = normalizeSessionUrl(record.scriptedUrl);

    const prevUrl = record.url;
    const prevDrifted = record.drifted;

    if (record.pendingNavigationUrl !== null) {
      if (normObserved === record.pendingNavigationUrl) {
        record.pendingNavigationUrl = null;
        record.url =
          normObserved === normScripted && record.scriptedUrl
            ? record.scriptedUrl
            : trimmed;
        record.drifted = false;
        if (record.url !== prevUrl || record.drifted !== prevDrifted) {
          notifyStateChanged();
        }
        return;
      }
    }

    if (normObserved === normScripted) {
      record.url = record.scriptedUrl || trimmed;
      record.drifted = false;
    } else {
      record.url = trimmed;
      record.drifted = true;
    }

    if (record.url !== prevUrl || record.drifted !== prevDrifted) {
      notifyStateChanged();
    }
  }

  const unsubscribeSessionNavigation =
    options.sessionHostAdapter?.onSessionDidNavigate?.((sessionName, url) => {
      const record = sessionRecords.get(sessionName);
      if (record) {
        handleObservedSessionUrl(record, url);
      }
    }) ?? null;

  function deliverBridgeMessageNow(
    record: SessionRecord,
    event: string,
    payload: unknown,
  ): void {
    const envelope: PresentorBridgeEnvelope = {
      source: "presentor",
      type: "presentor:message",
      event,
      payload,
    };

    const contentWin = record.frameElement.contentWindow;
    const postedByAdapter =
      options.sessionHostAdapter?.postBridgeMessage?.(
        record.name,
        record.frameElement,
        envelope,
      ) ?? false;
    if (!postedByAdapter && contentWin) {
      contentWin.postMessage(envelope, "*");
    }

    let customDispatched = false;
    if (options.sessionHostAdapter?.dispatchCustomEvent) {
      customDispatched = options.sessionHostAdapter.dispatchCustomEvent(
        record.name,
        record.frameElement,
        event,
        payload,
      );
    }

    if (!customDispatched && contentWin) {
      try {
        const CustomEventCtor =
          (contentWin as Window & typeof globalThis).CustomEvent ??
          win?.CustomEvent ??
          CustomEvent;
        contentWin.dispatchEvent(
          new CustomEventCtor("presentor:message", {
            detail: { event, payload },
          }),
        );
      } catch {
        // Cross-origin frame without host adapter; postMessage envelope was still delivered.
      }
    }
  }

  function forceNavigateSessionFrame(record: SessionRecord, targetUrl: string): void {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      return;
    }
    record.url = trimmed;
    record.pendingBridgeMessages.length = 0;
    record.pendingNavigationUrl = normalizeSessionUrl(trimmed);
    const handledByAdapter =
      options.sessionHostAdapter?.navigateFrame?.(
        record.name,
        record.frameElement,
        trimmed,
      ) ?? false;
    if (!handledByAdapter) {
      record.frameElement.src = trimmed;
    }
    options.sessionHostAdapter?.registerFrame?.(record.name, record.frameElement);
  }

  function navigateSessionFrame(record: SessionRecord, targetUrl: string): void {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      return;
    }
    if (normalizeSessionUrl(record.url) === normalizeSessionUrl(trimmed)) {
      record.url = trimmed;
      return;
    }
    forceNavigateSessionFrame(record, trimmed);
  }

  function syncSessions(): void {
    const activeSceneEl = sceneElements[activeIndex] ?? null;
    const activeSlotBySession = new Map<string, HTMLElement>();

    if (activeSceneEl) {
      const slots = activeSceneEl.querySelectorAll<HTMLElement>("presentor-session");
      for (const slotEl of slots) {
        const name = resolveSlotSessionName(slotEl);
        if (!sessionRecords.has(name)) {
          const slotSrc = slotEl.getAttribute("src")?.trim() ?? "";
          const slotVp = parseSessionViewport(
            slotEl.getAttribute("viewport"),
            DEFAULT_DESKTOP_SESSION_VIEWPORT,
          );
          ensureSessionRecord(name, slotSrc, slotVp);
        }
        activeSlotBySession.set(name, slotEl);
      }
    }

    for (const record of sessionRecords.values()) {
      const slotEl = activeSlotBySession.get(record.name) ?? null;
      if (!slotEl || !activeSceneEl) {
        record.visible = false;
        record.activeSlotElement = null;
        record.geometry = null;
        record.hostElement.setAttribute("data-active", "false");
        record.hostElement.setAttribute("data-morph-ready", "false");
        record.hostElement.setAttribute("aria-hidden", "true");
        record.hostElement.style.visibility = "hidden";
        record.hostElement.style.opacity = "0";
        record.hostElement.style.pointerEvents = "none";
        continue;
      }

      const wasVisible = record.visible;
      const slotViewportAttr = slotEl.getAttribute("viewport");
      if (record.stepViewport) {
        record.viewport = { ...record.stepViewport };
      } else if (slotViewportAttr !== null && slotViewportAttr.trim().length > 0) {
        record.viewport = parseSessionViewport(slotViewportAttr, record.defaultViewport);
      } else {
        record.viewport = { ...record.defaultViewport };
      }

      const { geometry, effectivelyHidden } = measureSessionSlot(
        slotEl,
        activeSceneEl,
        stageEl,
        currentLayout,
        record.viewport,
      );

      record.visible = !effectivelyHidden;
      record.activeSlotElement = slotEl;
      record.geometry = geometry;

      if (effectivelyHidden) {
        record.hostElement.setAttribute("data-morph-ready", "false");
      } else if (!wasVisible) {
        record.hostElement.setAttribute("data-morph-ready", "false");
      }

      record.hostElement.setAttribute("data-active", effectivelyHidden ? "false" : "true");
      record.hostElement.setAttribute("aria-hidden", effectivelyHidden ? "true" : "false");
      record.hostElement.style.left = `${geometry.x}px`;
      record.hostElement.style.top = `${geometry.y}px`;
      record.hostElement.style.width = `${geometry.width}px`;
      record.hostElement.style.height = `${geometry.height}px`;
      record.hostElement.style.borderRadius = geometry.borderRadius;
      record.hostElement.style.opacity = String(geometry.opacity);
      record.hostElement.style.zIndex = String(geometry.zIndex);
      record.hostElement.style.visibility =
        effectivelyHidden && geometry.opacity > 0 ? "hidden" : "visible";
      record.hostElement.style.pointerEvents = effectivelyHidden ? "none" : "auto";
      record.hostElement.style.transform =
        geometry.rotationDeg !== 0 ? `rotate(${geometry.rotationDeg}deg)` : "";

      record.frameElement.style.left = `${geometry.offsetX}px`;
      record.frameElement.style.top = `${geometry.offsetY}px`;
      record.frameElement.style.width = `${geometry.viewportWidth}px`;
      record.frameElement.style.height = `${geometry.viewportHeight}px`;
      record.frameElement.style.transform = `scale(${geometry.scale})`;
      record.frameElement.setAttribute("data-viewport-width", String(geometry.viewportWidth));
      record.frameElement.setAttribute("data-viewport-height", String(geometry.viewportHeight));
      record.frameElement.setAttribute("data-viewport-scale", String(geometry.scale));

      if (!effectivelyHidden) {
        if (!wasVisible) {
          void record.hostElement.offsetHeight;
        }
        record.hostElement.setAttribute("data-morph-ready", "true");
      }
      wireSessionInnerDocument(record);
    }

    reconcileFocusIfSessionHidden();
  }

  function applyLayout(viewport: StageDimensions): void {
    currentViewport = { width: viewport.width, height: viewport.height };
    currentLayout = computeStageLayout(deck.stage, currentViewport);

    viewportEl.style.width = `${currentViewport.width}px`;
    viewportEl.style.height = `${currentViewport.height}px`;

    stageEl.style.width = `${currentLayout.logicalWidth}px`;
    stageEl.style.height = `${currentLayout.logicalHeight}px`;
    stageEl.style.left = `${currentLayout.offsetX}px`;
    stageEl.style.top = `${currentLayout.offsetY}px`;
    stageEl.style.transform = `scale(${currentLayout.scale})`;
    stageEl.style.setProperty("--stage-width", `${currentLayout.logicalWidth}px`);
    stageEl.style.setProperty("--stage-height", `${currentLayout.logicalHeight}px`);
    stageEl.style.setProperty("--stage-scale", String(currentLayout.scale));

    stageEl.setAttribute("data-scale", String(currentLayout.scale));
    stageEl.setAttribute("data-offset-x", String(currentLayout.offsetX));
    stageEl.setAttribute("data-offset-y", String(currentLayout.offsetY));

    if (sessionRecords.size > 0) {
      syncSessions();
    }
  }

  syncSceneAttributes();
  applyLayout(currentViewport);
  options.hostContainer.appendChild(viewportEl);

  // Mount persistent Session frames once viewportEl is connected to the document
  const declaredSessions = deck.sessions ?? {};
  for (const def of Object.values(declaredSessions)) {
    ensureSessionRecord(def.name, def.url, def.viewport);
  }

  // Also register any zero-touch inline <presentor-session> slots across mounted Scenes
  const inlineDiscovered = new Map<string, { src: string; viewportAttr: string | null }>();
  for (const sceneEl of sceneElements) {
    const slots = sceneEl.querySelectorAll<HTMLElement>("presentor-session");
    for (const slotEl of slots) {
      const name = resolveSlotSessionName(slotEl);
      if (sessionRecords.has(name)) {
        continue;
      }
      const slotSrc = slotEl.getAttribute("src")?.trim() ?? "";
      const slotVpAttr = slotEl.getAttribute("viewport");
      const prev = inlineDiscovered.get(name);
      if (!prev) {
        inlineDiscovered.set(name, { src: slotSrc, viewportAttr: slotVpAttr });
      } else {
        if (!prev.src && slotSrc) {
          prev.src = slotSrc;
        }
        if (!prev.viewportAttr && slotVpAttr) {
          prev.viewportAttr = slotVpAttr;
        }
      }
    }
  }
  for (const [name, info] of inlineDiscovered.entries()) {
    ensureSessionRecord(
      name,
      info.src,
      parseSessionViewport(info.viewportAttr, DEFAULT_DESKTOP_SESSION_VIEWPORT),
    );
  }

  let activeHookDirection: "enter" | "back" | null = null;
  const backExplicitlyNavigated = new Set<string>();
  const backExplicitlySetViewport = new Set<string>();

  function resolveSessionHandle(name: string): SceneSessionHandle {
    const record = sessionRecords.get(name);
    if (!record) {
      throw new Error(`Unknown Session "${name}".`);
    }

    const sessionHandle: SceneSessionHandle = {
      name: record.name,
      navigate(url: string): SceneSessionHandle {
        const trimmed = url.trim();
        if (activeHookDirection === "back") {
          backExplicitlyNavigated.add(record.name);
          record.scriptedUrl = trimmed;
          if (!record.drifted) {
            navigateSessionFrame(record, trimmed);
          }
        } else {
          record.scriptedUrl = trimmed;
          record.drifted = false;
          navigateSessionFrame(record, trimmed);
        }
        return sessionHandle;
      },
      setUrl(url: string): SceneSessionHandle {
        return sessionHandle.navigate(url);
      },
      setViewport(viewport: RawViewportSpec): SceneSessionHandle {
        const parsed = parseSessionViewport(viewport, record.defaultViewport);
        if (activeHookDirection === "back") {
          backExplicitlySetViewport.add(record.name);
        }
        record.stepViewport = { ...parsed };
        record.viewport = { ...parsed };
        syncSessions();
        return sessionHandle;
      },
      send(event: string, payload?: unknown): SceneSessionHandle {
        record.lastBridgeMessage = { event, payload };
        if (record.pendingNavigationUrl !== null) {
          record.pendingBridgeMessages.push({ event, payload });
        } else {
          deliverBridgeMessageNow(record, event, payload);
        }
        return sessionHandle;
      },
    };

    return sessionHandle;
  }

  function applySceneEntrySlotOverrides(sceneEl: HTMLElement): void {
    const slots = sceneEl.querySelectorAll<HTMLElement>("presentor-session");
    for (const slotEl of slots) {
      const name = resolveSlotSessionName(slotEl);
      const record = sessionRecords.get(name);
      if (!record) {
        continue;
      }
      const slotSrc = slotEl.getAttribute("src")?.trim();
      if (
        slotSrc &&
        normalizeSessionUrl(slotSrc) !== normalizeSessionUrl(record.scriptedUrl)
      ) {
        record.scriptedUrl = slotSrc;
        record.drifted = false;
        navigateSessionFrame(record, slotSrc);
      }
      const slotVpAttr = slotEl.getAttribute("viewport");
      if (slotVpAttr !== null && slotVpAttr.trim().length > 0) {
        record.stepViewport = null;
      }
    }
  }

  if (sceneElements[0]) {
    applySceneEntrySlotOverrides(sceneElements[0]);
  }
  syncSessions();

  for (let index = 0; index < deck.scenes.length; index++) {
    const sceneDef = deck.scenes[index]!;
    const sceneEl = sceneElements[index]!;
    if (sceneDef.scripts.length > 0) {
      const handle = createSceneHandle(sceneDef.id, index, sceneEl, {
        onRegisterStep(definition) {
          perSceneSteps[index]!.push(definition);
        },
        onRegisterBookmark(name) {
          if (name.trim().length > 0) {
            perSceneEntryBookmarks[index] = name;
          }
        },
        onResolveSession: resolveSessionHandle,
      });
      for (const script of sceneDef.scripts) {
        await executeSceneScript(script, handle);
      }
    }
  }

  syncSessions();
  syncFocusAttributes();
  syncPaletteAttributes();
  isBooting = false;

  function onViewportOutsideInteract(event: Event): void {
    const target = event.target;
    if (!target || typeof (target as Element).closest !== "function") {
      return;
    }
    const targetEl = target as Element;
    if (targetEl.closest("[data-presentor-session-host]")) {
      return;
    }
    if (targetEl.closest("[data-presentor-palette]")) {
      return;
    }
    if (focusState.owner === "session") {
      disengageSession();
    }
  }

  viewportEl.addEventListener("pointerdown", onViewportOutsideInteract);
  viewportEl.addEventListener("mousedown", onViewportOutsideInteract);
  viewportEl.addEventListener("click", onViewportOutsideInteract);

  function checkActiveFrameFocus(): void {
    if (isBooting || isDisengaging) {
      return;
    }
    const activeEl = doc.activeElement;
    if (!activeEl) {
      return;
    }
    for (const record of sessionRecords.values()) {
      if (record.frameElement === activeEl) {
        if (record.visible) {
          engageSession(record.name);
        } else {
          record.frameElement.blur();
          stageEl.focus({ preventScroll: true });
        }
        return;
      }
    }
  }

  win?.addEventListener("blur", checkActiveFrameFocus);
  doc.addEventListener("focusin", checkActiveFrameFocus);

  const ResizeObserverCtor = win?.ResizeObserver ?? globalThis.ResizeObserver;
  let slotResizeObserver: ResizeObserver | null = null;
  const observedSlots = new WeakSet<Element>();
  function observeSlotResizes(): void {
    if (!slotResizeObserver) {
      return;
    }
    const allSlots = scenesContainerEl.querySelectorAll("presentor-session");
    for (const slot of allSlots) {
      if (!observedSlots.has(slot)) {
        observedSlots.add(slot);
        slotResizeObserver.observe(slot);
      }
    }
  }
  if (ResizeObserverCtor) {
    slotResizeObserver = new ResizeObserverCtor(() => {
      syncSessions();
    });
    observeSlotResizes();
  }

  const MutationObserverCtor = win?.MutationObserver ?? globalThis.MutationObserver;
  let sceneMutationObserver: MutationObserver | null = null;
  if (MutationObserverCtor) {
    sceneMutationObserver = new MutationObserverCtor(() => {
      observeSlotResizes();
      syncSessions();
    });
    sceneMutationObserver.observe(scenesContainerEl, {
      attributes: true,
      childList: true,
      subtree: true,
    });
  }

  const timeline: TimelineBeat[] = [];
  for (let sceneIdx = 0; sceneIdx < deck.scenes.length; sceneIdx++) {
    const sceneDef = deck.scenes[sceneIdx]!;
    timeline.push({
      index: timeline.length,
      sceneId: sceneDef.id,
      sceneIndex: sceneIdx,
      sceneStepIndex: 0,
      bookmark: perSceneEntryBookmarks[sceneIdx],
      title: sceneDef.title,
      notes: sceneDef.notes,
    });

    const registered = perSceneSteps[sceneIdx]!;
    for (let sIdx = 0; sIdx < registered.length; sIdx++) {
      const stepDef = registered[sIdx]!;
      timeline.push({
        index: timeline.length,
        sceneId: sceneDef.id,
        sceneIndex: sceneIdx,
        sceneStepIndex: sIdx + 1,
        bookmark: stepDef.bookmark?.trim() ? stepDef.bookmark : undefined,
        title: stepDef.title,
        notes: stepDef.notes ?? sceneDef.notes,
        definition: stepDef,
      });
    }
  }

  const suppressionStyleEl = doc.createElement("style");
  suppressionStyleEl.setAttribute("data-presentor-transition-suppression", "");
  suppressionStyleEl.textContent = TRANSITION_SUPPRESSION_CSS;

  interface UndoEntry {
    readonly stepIndex: number;
    readonly viaJump: boolean;
  }

  let currentStepIndex = 0;
  const undoStack: UndoEntry[] = [];
  let transitionsSuppressed = false;
  let unsuppressRafId: number | null = null;
  stageEl.setAttribute("data-step-index", "0");
  stageEl.setAttribute("data-transitions-suppressed", "false");

  function cancelPendingUnsuppress(): void {
    if (unsuppressRafId !== null) {
      win?.cancelAnimationFrame?.(unsuppressRafId);
      unsuppressRafId = null;
    }
  }

  function setTransitionSuppression(suppressed: boolean): void {
    transitionsSuppressed = suppressed;
    stageEl.setAttribute("data-transitions-suppressed", suppressed ? "true" : "false");
    if (suppressed) {
      if (!suppressionStyleEl.isConnected) {
        viewportEl.appendChild(suppressionStyleEl);
      }
    } else if (suppressionStyleEl.isConnected) {
      suppressionStyleEl.remove();
    }
  }

  const beatCanonicalSnapshots = new Map<number, Map<string, SessionCanonicalSnapshot>>();

  function captureCanonicalSnapshot(): Map<string, SessionCanonicalSnapshot> {
    const snap = new Map<string, SessionCanonicalSnapshot>();
    for (const [name, record] of sessionRecords.entries()) {
      snap.set(name, {
        scriptedUrl: record.scriptedUrl,
        stepViewport: record.stepViewport ? { ...record.stepViewport } : null,
        effectiveViewport: { ...record.viewport },
      });
    }
    return snap;
  }

  beatCanonicalSnapshots.set(0, captureCanonicalSnapshot());

  function runBeatEnter(targetBeatIndex: number, instant: boolean): void {
    const beat = timeline[targetBeatIndex]!;
    const enteringNewScene = beat.sceneIndex !== activeIndex;
    if (enteringNewScene) {
      activeIndex = beat.sceneIndex;
      const enteredSceneEl = sceneElements[beat.sceneIndex];
      if (enteredSceneEl) {
        applySceneEntrySlotOverrides(enteredSceneEl);
      }
    }
    perSceneActiveStepIndex[beat.sceneIndex] = beat.sceneStepIndex;
    currentStepIndex = targetBeatIndex;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));
    syncSceneAttributes();

    if (enteringNewScene) {
      syncSessions();
    }

    if (beat.definition?.enter) {
      activeHookDirection = "enter";
      try {
        beat.definition.enter({ instant });
      } finally {
        activeHookDirection = null;
      }
    }
    syncSessions();
    beatCanonicalSnapshots.set(targetBeatIndex, captureCanonicalSnapshot());
  }

  function runBeatBack(leavingBeatIndex: number, instant: boolean): void {
    const leavingBeat = timeline[leavingBeatIndex]!;
    const prevBeat = timeline[leavingBeatIndex - 1]!;

    backExplicitlyNavigated.clear();
    backExplicitlySetViewport.clear();

    if (leavingBeat.definition?.back) {
      activeHookDirection = "back";
      try {
        leavingBeat.definition.back({ instant });
      } finally {
        activeHookDirection = null;
      }
    }

    if (leavingBeat.sceneIndex === prevBeat.sceneIndex) {
      perSceneActiveStepIndex[leavingBeat.sceneIndex] = prevBeat.sceneStepIndex;
    } else {
      perSceneActiveStepIndex[leavingBeat.sceneIndex] = 0;
      activeIndex = prevBeat.sceneIndex;
      perSceneActiveStepIndex[prevBeat.sceneIndex] = prevBeat.sceneStepIndex;
    }

    const prevSnapMap = beatCanonicalSnapshots.get(prevBeat.index);
    if (prevSnapMap) {
      for (const [name, record] of sessionRecords.entries()) {
        const prevSnap = prevSnapMap.get(name);
        if (!prevSnap) {
          continue;
        }
        if (!backExplicitlyNavigated.has(name)) {
          record.scriptedUrl = prevSnap.scriptedUrl;
        }
        if (!backExplicitlySetViewport.has(name)) {
          record.stepViewport = prevSnap.stepViewport ? { ...prevSnap.stepViewport } : null;
          record.viewport = { ...prevSnap.effectiveViewport };
        }
      }
    }

    currentStepIndex = prevBeat.index;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));
    syncSceneAttributes();
    syncSessions();
  }

  function moveTimeline(targetStepIndex: number, opts: { forceInstant: boolean }): boolean {
    if (timeline.length === 0) {
      return false;
    }
    const clampedTarget = Math.max(0, Math.min(timeline.length - 1, targetStepIndex));
    const startStep = currentStepIndex;
    if (clampedTarget === startStep) {
      return false;
    }

    const distance = Math.abs(clampedTarget - startStep);
    const instant = opts.forceInstant || distance > 1;

    if (instant) {
      cancelPendingUnsuppress();
      setTransitionSuppression(true);
    } else if (transitionsSuppressed) {
      void stageEl.offsetHeight;
      cancelPendingUnsuppress();
      setTransitionSuppression(false);
    }

    if (clampedTarget > startStep) {
      for (let i = startStep + 1; i <= clampedTarget; i++) {
        runBeatEnter(i, instant);
      }
    } else {
      for (let i = startStep; i > clampedTarget; i--) {
        runBeatBack(i, instant);
      }
    }

    if (instant) {
      void stageEl.offsetHeight;
      if (win?.requestAnimationFrame) {
        unsuppressRafId = win.requestAnimationFrame(() => {
          unsuppressRafId = null;
          void stageEl.offsetHeight;
          setTransitionSuppression(false);
        });
      }
    }

    return true;
  }

  function resetSession(name: string): void {
    const record = sessionRecords.get(name);
    if (!record) {
      throw new Error(`Unknown Session "${name}".`);
    }

    const snap = beatCanonicalSnapshots.get(currentStepIndex)?.get(name);
    const canonicalUrl = snap ? snap.scriptedUrl : record.initialUrl;
    const canonicalStepVp = snap?.stepViewport ? { ...snap.stepViewport } : null;
    const canonicalEffectiveVp = snap
      ? { ...snap.effectiveViewport }
      : { ...record.defaultViewport };

    const shouldReloadUrl =
      record.drifted ||
      normalizeSessionUrl(record.url) !== normalizeSessionUrl(canonicalUrl);

    record.scriptedUrl = canonicalUrl;
    record.drifted = false;
    record.stepViewport = canonicalStepVp;
    record.viewport = canonicalEffectiveVp;

    if (canonicalUrl && shouldReloadUrl) {
      forceNavigateSessionFrame(record, canonicalUrl);
    } else {
      record.url = canonicalUrl;
    }

    syncSessions();
    notifyStateChanged();
  }

  function stepForward(): boolean {
    if (timeline.length === 0 || currentStepIndex >= timeline.length - 1) {
      return false;
    }
    const prevStep = currentStepIndex;
    const moved = moveTimeline(prevStep + 1, { forceInstant: false });
    if (moved) {
      undoStack.push({ stepIndex: prevStep, viaJump: false });
      notifyStateChanged();
    }
    return moved;
  }

  function stepBack(): boolean {
    if (timeline.length === 0 || currentStepIndex <= 0) {
      return false;
    }
    const prevStep = currentStepIndex;
    const moved = moveTimeline(prevStep - 1, { forceInstant: false });
    if (moved) {
      undoStack.push({ stepIndex: prevStep, viaJump: false });
      notifyStateChanged();
    }
    return moved;
  }

  function buildBookmarks(): BookmarkSummary[] {
    const result: BookmarkSummary[] = [];
    for (const beat of timeline) {
      if (beat.bookmark) {
        result.push({
          name: beat.bookmark,
          stepIndex: beat.index,
          sceneId: beat.sceneId,
          sceneIndex: beat.sceneIndex,
          sceneStepIndex: beat.sceneStepIndex,
        });
      }
    }
    return result;
  }

  function nextBookmark(): boolean {
    const next = timeline.find((beat) => beat.bookmark && beat.index > currentStepIndex);
    if (!next) {
      return false;
    }
    const prevStep = currentStepIndex;
    const moved = moveTimeline(next.index, { forceInstant: true });
    if (moved) {
      undoStack.push({ stepIndex: prevStep, viaJump: true });
      notifyStateChanged();
    }
    return moved;
  }

  function prevBookmark(): boolean {
    for (let i = currentStepIndex - 1; i >= 0; i--) {
      const beat = timeline[i]!;
      if (beat.bookmark) {
        const prevStep = currentStepIndex;
        const moved = moveTimeline(beat.index, { forceInstant: true });
        if (moved) {
          undoStack.push({ stepIndex: prevStep, viaJump: true });
          notifyStateChanged();
        }
        return moved;
      }
    }
    return false;
  }

  function jumpToBookmark(bookmarkName: string): boolean {
    const target = timeline.find((beat) => beat.bookmark === bookmarkName);
    if (!target) {
      throw new Error(`Unknown Bookmark "${bookmarkName}".`);
    }
    if (target.index === currentStepIndex) {
      return false;
    }
    const prevStep = currentStepIndex;
    const moved = moveTimeline(target.index, { forceInstant: true });
    if (moved) {
      undoStack.push({ stepIndex: prevStep, viaJump: true });
      notifyStateChanged();
    }
    return moved;
  }

  function jumpToScene(sceneIdOrIndex: string | number): boolean {
    const targetBeat =
      typeof sceneIdOrIndex === "number"
        ? timeline.find(
            (beat) => beat.sceneIndex === sceneIdOrIndex && beat.sceneStepIndex === 0,
          )
        : timeline.find(
            (beat) => beat.sceneId === sceneIdOrIndex && beat.sceneStepIndex === 0,
          );
    if (!targetBeat) {
      throw new Error(`Unknown Scene "${String(sceneIdOrIndex)}".`);
    }
    if (targetBeat.index === currentStepIndex) {
      return false;
    }
    const prevStep = currentStepIndex;
    const moved = moveTimeline(targetBeat.index, { forceInstant: true });
    if (moved) {
      undoStack.push({ stepIndex: prevStep, viaJump: true });
      notifyStateChanged();
    }
    return moved;
  }

  function undo(): boolean {
    if (undoStack.length === 0) {
      return false;
    }
    const entry = undoStack.pop()!;
    const forceInstant =
      entry.viaJump || Math.abs(entry.stepIndex - currentStepIndex) > 1;
    const moved = moveTimeline(entry.stepIndex, { forceInstant });
    if (moved) {
      notifyStateChanged();
    }
    return moved;
  }

  function executeKeyAction(action: KeybindingAction): boolean {
    switch (action) {
      case "disengageSession":
        return disengageSession();
      case "forceStepForward":
      case "stepForward":
        return stepForward();
      case "forceStepBack":
      case "stepBack":
        return stepBack();
      case "openPalette":
        return togglePalette();
      case "undo":
        return undo();
      case "nextBookmark":
        return nextBookmark();
      case "prevBookmark":
        return prevBookmark();
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (paletteOpen && mountedPalette) {
      if (mountedPalette.handleKeyDown(event)) {
        return;
      }
    }

    const matched = matchKeybinding(event, resolvedKeybindings);
    if (!matched) {
      return;
    }

    if (matched.tier === "global") {
      event.preventDefault();
      executeKeyAction(matched.action);
      return;
    }

    if (focusState.owner === "session") {
      // Yield all stage-tier bindings to the focused Target App
      return;
    }

    event.preventDefault();
    executeKeyAction(matched.action);
  }

  win?.addEventListener("keydown", onKeyDown);

  function buildSceneSummaries(): MountedSceneSummary[] {
    return deck.scenes.map((sceneDef, index) => ({
      id: sceneDef.id,
      index,
      title: sceneDef.title,
      notes: sceneDef.notes,
      element: sceneElements[index]!,
      active: index === activeIndex,
      stepCount: perSceneSteps[index]!.length,
      activeStepIndex: perSceneActiveStepIndex[index] ?? 0,
    }));
  }

  function toMountedSessionSummary(record: SessionRecord): MountedSessionSummary {
    return {
      name: record.name,
      initialUrl: record.initialUrl,
      scriptedUrl: record.scriptedUrl,
      url: record.url,
      drifted: record.drifted,
      defaultViewport: { ...record.defaultViewport },
      viewport: { ...record.viewport },
      visible: record.visible,
      focused: focusState.owner === "session" && focusState.sessionName === record.name,
      lastBridgeMessage: record.lastBridgeMessage
        ? { ...record.lastBridgeMessage }
        : null,
      hostElement: record.hostElement,
      frameElement: record.frameElement,
      activeSlotElement: record.activeSlotElement,
      geometry: record.geometry ? { ...record.geometry } : null,
    };
  }

  mountPaletteImpl = (initialMode: PaletteViewMode = "commands"): void => {
    mountedPalette = mountCommandPalette(
      viewportEl,
      {
        getSnapshot() {
          syncSessions();
          return {
            scenes: buildSceneSummaries(),
            bookmarks: buildBookmarks(),
            sessions: Array.from(sessionRecords.values(), toMountedSessionSummary),
            focus:
              focusState.owner === "session"
                ? { owner: "session", sessionName: focusState.sessionName }
                : { owner: "stage", sessionName: null },
            keybindings: resolvedKeybindings,
            presenterViewOpen,
          };
        },
        onJumpToScene(sceneIdx) {
          jumpToScene(sceneIdx);
        },
        onJumpToBookmark(bookmarkName) {
          jumpToBookmark(bookmarkName);
        },
        onResetSession(sessionName) {
          resetSession(sessionName);
        },
        onDisengageSession() {
          disengageSession();
        },
        onTogglePresenterView() {
          if (options.onTogglePresenterView) {
            options.onTogglePresenterView();
          } else {
            setPresenterViewOpen(!presenterViewOpen);
          }
        },
        async onUpdateKeybinding(tier, action, chords) {
          if (options.onUpdateKeybinding) {
            await options.onUpdateKeybinding(tier, action, chords);
          } else {
            const patch =
              tier === "global"
                ? { global: { [action]: chords } }
                : { stage: { [action]: chords } };
            setKeybindings(resolveKeybindings(resolvedKeybindings, patch));
          }
        },
        async onResetKeybindings() {
          if (options.onResetKeybindings) {
            await options.onResetKeybindings();
          } else {
            setKeybindings(resolveKeybindings(deck.keybindings));
          }
        },
        onClose() {
          closePalette();
        },
      },
      initialMode,
    );
  };

  function toStepSummary(beat: TimelineBeat): StageStepSummary {
    return {
      index: beat.index,
      sceneId: beat.sceneId,
      sceneIndex: beat.sceneIndex,
      sceneStepIndex: beat.sceneStepIndex,
      bookmark: beat.bookmark,
      title: beat.title,
      notes: beat.notes,
    };
  }

  return {
    get viewportElement() {
      return viewportEl;
    },
    get stageElement() {
      return stageEl;
    },
    get sessionLayerElement() {
      return sessionLayerEl;
    },
    get paletteElement() {
      return mountedPalette ? mountedPalette.element : null;
    },
    get focus(): FocusState {
      return focusState.owner === "session"
        ? { owner: "session", sessionName: focusState.sessionName }
        : { owner: "stage", sessionName: null };
    },
    get keybindings(): ResolvedKeybindings {
      return resolvedKeybindings;
    },
    get paletteOpen(): boolean {
      return paletteOpen;
    },
    get presenterViewOpen(): boolean {
      return presenterViewOpen;
    },
    setKeybindings,
    setPresenterViewOpen,
    get activeSceneIndex() {
      return activeIndex;
    },
    get activeScene() {
      const summaries = buildSceneSummaries();
      const active = summaries[activeIndex];
      if (!active) {
        throw new Error("Deck contains no mounted Scenes.");
      }
      return active;
    },
    get scenes() {
      return buildSceneSummaries();
    },
    get sessions() {
      syncSessions();
      return Array.from(sessionRecords.values(), toMountedSessionSummary);
    },
    getSession(name: string) {
      syncSessions();
      const record = sessionRecords.get(name);
      return record ? toMountedSessionSummary(record) : undefined;
    },
    resetSession,
    syncSessions,
    engageSession,
    disengageSession,
    get activeStepIndex() {
      return currentStepIndex;
    },
    get activeStep() {
      const current = timeline[currentStepIndex];
      if (!current) {
        throw new Error("Deck contains no timeline Steps.");
      }
      return toStepSummary(current);
    },
    get steps() {
      return timeline.map(toStepSummary);
    },
    get bookmarks() {
      return buildBookmarks();
    },
    get canUndo() {
      return undoStack.length > 0;
    },
    get transitionsSuppressed() {
      return transitionsSuppressed;
    },
    getStageLayout() {
      return { ...currentLayout };
    },
    resizeViewport(width: number, height: number) {
      applyLayout({ width, height });
    },
    stepForward,
    stepBack,
    forceStepForward: stepForward,
    forceStepBack: stepBack,
    openPalette,
    closePalette,
    togglePalette,
    executeKeyAction,
    nextBookmark,
    prevBookmark,
    jumpToBookmark,
    jumpToScene,
    undo,
    destroy() {
      cancelPendingUnsuppress();
      mountedPalette?.destroy();
      mountedPalette = null;
      slotResizeObserver?.disconnect();
      sceneMutationObserver?.disconnect();
      unsubscribeSessionNavigation?.();
      options.sessionHostAdapter?.dispose?.();
      win?.removeEventListener("keydown", onKeyDown);
      win?.removeEventListener("blur", checkActiveFrameFocus);
      doc.removeEventListener("focusin", checkActiveFrameFocus);
      viewportEl.remove();
    },
  };
}

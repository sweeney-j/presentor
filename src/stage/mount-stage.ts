import {
  keybindingUpdateToPatch,
  matchKeybinding,
  resolveKeybindings,
  type KeybindingAction,
  type KeybindingUpdate,
  type ResolvedKeybindings,
} from "../keybindings/keybindings.js";
import {
  mountCommandPalette,
  type MountCommandPaletteOptions,
  type MountedCommandPalette,
  type PaletteViewMode,
} from "../palette/command-palette.js";
import {
  SceneScriptExecutionError,
  createSceneHandle,
  executeSceneScript,
} from "./run-scene-module.js";
import { scopeSceneCss } from "./scope-css.js";
import { measureSessionSlot } from "./session-geometry.js";
import {
  DEFAULT_DESKTOP_SESSION_VIEWPORT,
  parseSessionViewport,
  type RawViewportSpec,
} from "./session-viewport.js";
import type {
  BookmarkSummary,
  DevAuthoringError,
  FocusState,
  LoadedDeckBundle,
  LoadedSceneDefinition,
  MountedSceneSummary,
  MountedSessionSummary,
  PreflightStateSnapshot,
  PresentorBridgeEnvelope,
  SceneSessionHandle,
  SceneStepDefinition,
  SessionBridgeMessage,
  SessionDefinition,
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

.presentor-dev-error-overlay {
  position: absolute;
  inset: 0;
  z-index: 2147483647;
  background: rgba(9, 13, 22, 0.88);
  color: #f8fafc;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 48px;
  box-sizing: border-box;
  pointer-events: auto;
  user-select: text;
}

.presentor-dev-error-panel {
  width: min(1040px, 100%);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: #1e0b10;
  border: 1px solid #ef4444;
  border-radius: 12px;
  padding: 24px;
  box-sizing: border-box;
  box-shadow: 0 24px 48px rgba(0, 0, 0, 0.6);
}

.presentor-dev-error-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #fca5a5;
}

.presentor-dev-error-source {
  font-size: 13px;
  color: #cbd5e1;
  word-break: break-all;
}

.presentor-dev-error-message {
  margin: 0;
  padding: 14px;
  border-radius: 8px;
  background: #090d16;
  border: 1px solid #7f1d1d;
  color: #fecaca;
  font-size: 13px;
  line-height: 1.5;
  max-height: 520px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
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
  onSessionLoadFailed?(
    listener: (sessionName: string, errorDescription: string, validatedUrl?: string) => void,
  ): () => void;
  dispose?(): void;
}

export interface MountStageOptions {
  hostContainer: HTMLElement;
  viewport: StageDimensions;
  devMode?: boolean;
  onDevError?: (error: DevAuthoringError | null) => void;
  keybindings?: ResolvedKeybindings;
  sessionHostAdapter?: SessionHostAdapter;
  presenterViewOpen?: boolean;
  fullscreen?: boolean;
  onDisengageSession?: () => void;
  onFocusHostSurface?: () => void;
  onRunPreflight?: () => void | Promise<unknown>;
  onTogglePresenterView?: () => void;
  onToggleFullscreen?: () => void | boolean | Promise<boolean>;
  onSetFullscreen?: (fullscreen: boolean) => void | boolean | Promise<boolean>;
  onUpdateKeybinding?: (update: KeybindingUpdate) => void | Promise<void>;
  onResetKeybindings?: () => void | Promise<void>;
  onStateChange?: () => void;
}

export interface MountedStageController {
  readonly viewportElement: HTMLElement;
  readonly stageElement: HTMLElement;
  readonly sessionLayerElement: HTMLElement;
  readonly paletteElement: HTMLElement | null;
  readonly settingsElement: HTMLElement | null;
  readonly focus: FocusState;
  readonly keybindings: ResolvedKeybindings;
  readonly paletteOpen: boolean;
  readonly settingsOpen: boolean;
  readonly presenterViewOpen: boolean;
  readonly fullscreen: boolean;
  setKeybindings(next: ResolvedKeybindings): void;
  setPresenterViewOpen(open: boolean): void;
  syncFullscreenState(fullscreen: boolean): void;
  setFullscreen(fullscreen: boolean): boolean;
  enterFullscreen(): boolean;
  exitFullscreen(): boolean;
  toggleFullscreen(): boolean;
  readonly activeSceneIndex: number;
  readonly activeScene: MountedSceneSummary;
  readonly scenes: ReadonlyArray<MountedSceneSummary>;
  readonly sessions: ReadonlyArray<MountedSessionSummary>;
  getSession(name: string): MountedSessionSummary | undefined;
  setSessionHealth(name: string, healthy: boolean, healthError?: string): void;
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
  readonly devError: DevAuthoringError | null;
  setDevError(error: DevAuthoringError | null): void;
  getStageLayout(): StageLayoutMetrics;
  resizeViewport(width: number, height: number): void;
  updateDeck(nextDeck: LoadedDeckBundle): Promise<void>;
  stepForward(): boolean;
  stepBack(): boolean;
  forceStepForward(): boolean;
  forceStepBack(): boolean;
  openPalette(initialMode?: PaletteViewMode): void;
  closePalette(): void;
  togglePalette(): boolean;
  openSettings(): void;
  closeSettings(): void;
  toggleSettings(): boolean;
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
  healthy: boolean;
  healthError: string | undefined;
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

interface MountedSceneRecord {
  definition: LoadedSceneDefinition;
  readonly scopeId: string;
  readonly element: HTMLElement;
  styleElement: HTMLStyleElement | null;
  steps: SceneStepDefinition[];
  entryBookmark: string | undefined;
  activeStepIndex: number;
  hasScriptError?: boolean;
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

export function toDevAuthoringError(
  err: unknown,
  fallbackSourcePath?: string,
): DevAuthoringError {
  if (err instanceof SceneScriptExecutionError) {
    return {
      message: err.message,
      sourcePath: err.sourcePath || fallbackSourcePath,
      stack: err.stack,
    };
  }
  if (err instanceof Error) {
    return {
      message: err.message,
      sourcePath: fallbackSourcePath,
      stack: err.stack,
    };
  }
  return {
    message: String(err),
    sourcePath: fallbackSourcePath,
  };
}

export function syncStageSessionHealthFromPreflight(
  stage: MountedStageController,
  snapshot: PreflightStateSnapshot,
): void {
  if (snapshot.status === "passed") {
    const crashedSvc = snapshot.services.find(
      (svc) => !svc.running && (svc.exitCode !== 0 || svc.signal !== null),
    );
    if (crashedSvc) {
      const msg = `Managed service "${crashedSvc.name}" exited unexpectedly.`;
      if (stage.getSession(crashedSvc.name)) {
        stage.setSessionHealth(crashedSvc.name, false, msg);
      } else {
        for (const sessionName of Object.keys(snapshot.readiness)) {
          stage.setSessionHealth(sessionName, false, msg);
        }
      }
      return;
    }

    for (const [sessionName, readiness] of Object.entries(snapshot.readiness)) {
      if (readiness.ready) {
        const existing = stage.getSession(sessionName);
        if (existing && !existing.healthy) {
          if (!existing.drifted) {
            stage.resetSession(sessionName);
          } else {
            stage.setSessionHealth(sessionName, true);
          }
        }
      }
    }
    return;
  }

  if (snapshot.status === "failed") {
    const fallbackErr = snapshot.error ?? "Preflight verification failed.";
    let markedAny = false;
    for (const [sessionName, readiness] of Object.entries(snapshot.readiness)) {
      if (!readiness.ready) {
        stage.setSessionHealth(sessionName, false, readiness.lastError ?? fallbackErr);
        markedAny = true;
      } else {
        stage.setSessionHealth(sessionName, true);
      }
    }
    if (!markedAny && snapshot.failureKind === "service-crash") {
      for (const svc of snapshot.services) {
        if (!svc.running && stage.getSession(svc.name)) {
          stage.setSessionHealth(svc.name, false, fallbackErr);
          markedAny = true;
        }
      }
    }
    if (!markedAny && snapshot.error) {
      for (const session of stage.sessions) {
        stage.setSessionHealth(session.name, false, fallbackErr);
      }
    }
  }
}

function areSceneDefinitionsEqual(a: LoadedSceneDefinition, b: LoadedSceneDefinition): boolean {
  if (
    a.id !== b.id ||
    a.title !== b.title ||
    a.notes !== b.notes ||
    a.bookmark !== b.bookmark ||
    a.sourcePath !== b.sourcePath ||
    a.html !== b.html ||
    a.styles.length !== b.styles.length ||
    a.scripts.length !== b.scripts.length
  ) {
    return false;
  }
  for (let i = 0; i < a.styles.length; i++) {
    if (a.styles[i] !== b.styles[i]) {
      return false;
    }
  }
  for (let i = 0; i < a.scripts.length; i++) {
    const sa = a.scripts[i]!;
    const sb = b.scripts[i]!;
    if (sa.code !== sb.code || sa.sourceUrl !== sb.sourceUrl) {
      return false;
    }
  }
  return true;
}

function areSessionDefinitionsEqual(a: SessionDefinition, b: SessionDefinition): boolean {
  return (
    a.url === b.url &&
    a.viewport.width === b.viewport.width &&
    a.viewport.height === b.viewport.height
  );
}

export async function mountStage(
  initialDeck: LoadedDeckBundle,
  options: MountStageOptions,
): Promise<MountedStageController> {
  const doc = options.hostContainer.ownerDocument;
  const win = doc.defaultView;
  let currentDeck: LoadedDeckBundle = initialDeck;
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
  stageEl.setAttribute("data-logical-width", String(currentDeck.stage.width));
  stageEl.setAttribute("data-logical-height", String(currentDeck.stage.height));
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

  let currentDevError: DevAuthoringError | null = null;
  let devErrorOverlayEl: HTMLElement | null = null;

  function setDevError(error: DevAuthoringError | null): void {
    currentDevError = error ? { ...error } : null;
    if (!currentDevError) {
      if (devErrorOverlayEl) {
        devErrorOverlayEl.remove();
        devErrorOverlayEl = null;
      }
      options.onDevError?.(null);
      return;
    }

    if (!devErrorOverlayEl) {
      devErrorOverlayEl = doc.createElement("div");
      devErrorOverlayEl.className = "presentor-dev-error-overlay";
      devErrorOverlayEl.setAttribute("data-presentor-dev-error", "");

      const panelEl = doc.createElement("div");
      panelEl.className = "presentor-dev-error-panel";

      const titleEl = doc.createElement("h2");
      titleEl.className = "presentor-dev-error-title";
      titleEl.setAttribute("data-presentor-dev-error-title", "");
      titleEl.textContent = "Authoring Error — Fix and save to hot-reload";
      panelEl.appendChild(titleEl);

      const sourceEl = doc.createElement("div");
      sourceEl.className = "presentor-dev-error-source";
      sourceEl.setAttribute("data-presentor-dev-error-source", "");
      panelEl.appendChild(sourceEl);

      const msgEl = doc.createElement("pre");
      msgEl.className = "presentor-dev-error-message";
      msgEl.setAttribute("data-presentor-dev-error-message", "");
      panelEl.appendChild(msgEl);

      devErrorOverlayEl.appendChild(panelEl);
      stageEl.appendChild(devErrorOverlayEl);
    }

    const sourceEl = devErrorOverlayEl.querySelector<HTMLElement>(
      "[data-presentor-dev-error-source]",
    );
    if (sourceEl) {
      if (currentDevError.sourcePath) {
        sourceEl.hidden = false;
        sourceEl.textContent = currentDevError.sourcePath;
      } else {
        sourceEl.hidden = true;
        sourceEl.textContent = "";
      }
    }

    const msgEl = devErrorOverlayEl.querySelector<HTMLElement>(
      "[data-presentor-dev-error-message]",
    );
    if (msgEl) {
      msgEl.textContent = currentDevError.message;
    }

    options.onDevError?.(currentDevError);
  }

  const stageMountCounter = Math.random().toString(36).slice(2, 8);
  let sceneScopeSeq = 0;
  let sceneRecords: MountedSceneRecord[] = [];

  for (let index = 0; index < currentDeck.scenes.length; index++) {
    const sceneDef = currentDeck.scenes[index]!;
    const scopeId = `scene-${stageMountCounter}-${sceneScopeSeq++}`;

    let scopedStyleEl: HTMLStyleElement | null = null;
    if (sceneDef.styles.length > 0) {
      scopedStyleEl = doc.createElement("style");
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

    sceneRecords.push({
      definition: sceneDef,
      scopeId,
      element: sceneEl,
      styleElement: scopedStyleEl,
      steps: [],
      entryBookmark: sceneDef.bookmark?.trim() ? sceneDef.bookmark : undefined,
      activeStepIndex: 0,
    });
  }

  interface TimelineStep {
    readonly index: number;
    readonly sceneId: string;
    readonly sceneIndex: number;
    readonly sceneStepIndex: number;
    readonly bookmark?: string;
    readonly title?: string;
    readonly notes?: string;
    readonly definition?: SceneStepDefinition;
  }

  function syncSceneAttributes(): void {
    for (let i = 0; i < sceneRecords.length; i++) {
      const rec = sceneRecords[i]!;
      const el = rec.element;
      const isActive = i === activeIndex;
      el.setAttribute("data-scene-index", String(i));
      el.setAttribute("data-active", isActive ? "true" : "false");
      el.setAttribute("aria-hidden", isActive ? "false" : "true");
      el.setAttribute(
        "data-scene-position",
        i < activeIndex ? "past" : i > activeIndex ? "future" : "active",
      );
      el.setAttribute("data-scene-step", String(rec.activeStepIndex));
    }
  }

  let resolvedKeybindings: ResolvedKeybindings =
    options.keybindings ?? resolveKeybindings(currentDeck.keybindings);
  let currentLayout = computeStageLayout(currentDeck.stage, currentViewport);
  const sessionRecords = new Map<string, SessionRecord>();
  let anonymousSlotCounter = 0;
  let isBooting = true;
  let isDisengaging = false;
  let focusState: FocusState = { owner: "stage", sessionName: null };
  let activeModalMode: "closed" | "palette" | "settings" = "closed";
  let presenterViewOpen = Boolean(options.presenterViewOpen);
  let isFullscreen = Boolean(options.fullscreen);
  let mountedPalette: MountedCommandPalette | null = null;
  let mountPaletteImpl: ((paletteOptions?: MountCommandPaletteOptions) => void) | null = null;

  function notifyStateChanged(): void {
    if (!isBooting) {
      mountedPalette?.refresh();
      options.onStateChange?.();
    }
  }

  function syncPaletteAttributes(): void {
    const paletteVal = activeModalMode === "palette" ? "true" : "false";
    const settingsVal = activeModalMode === "settings" ? "true" : "false";
    stageEl.setAttribute("data-palette-open", paletteVal);
    viewportEl.setAttribute("data-palette-open", paletteVal);
    stageEl.setAttribute("data-settings-open", settingsVal);
    viewportEl.setAttribute("data-settings-open", settingsVal);
  }

  function syncFullscreenAttributes(): void {
    const val = isFullscreen ? "true" : "false";
    stageEl.setAttribute("data-fullscreen", val);
    viewportEl.setAttribute("data-fullscreen", val);
  }

  function closeModal(): void {
    if (activeModalMode === "closed" && !mountedPalette) {
      return;
    }
    activeModalMode = "closed";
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

  function openPalette(initialMode: PaletteViewMode = "commands"): void {
    if (activeModalMode === "palette" && mountedPalette) {
      if (initialMode === "settings") {
        mountedPalette.openSettingsView();
      } else {
        mountedPalette.openCommandsView();
      }
      return;
    }
    const wasClosed = activeModalMode === "closed";
    if (mountedPalette) {
      mountedPalette.destroy();
      mountedPalette = null;
    }
    activeModalMode = "palette";
    syncPaletteAttributes();
    if (wasClosed) {
      options.onFocusHostSurface?.();
    }
    mountPaletteImpl?.({ initialMode, standaloneSettings: false });
    options.onStateChange?.();
  }

  function closePalette(): void {
    if (activeModalMode !== "palette") {
      return;
    }
    closeModal();
  }

  function togglePalette(): boolean {
    if (activeModalMode !== "closed") {
      closeModal();
    } else {
      openPalette();
    }
    return activeModalMode === "palette";
  }

  function openSettings(): void {
    if (activeModalMode === "settings" && mountedPalette) {
      return;
    }
    const wasClosed = activeModalMode === "closed";
    if (mountedPalette) {
      mountedPalette.destroy();
      mountedPalette = null;
    }
    activeModalMode = "settings";
    syncPaletteAttributes();
    if (wasClosed) {
      options.onFocusHostSurface?.();
    }
    mountPaletteImpl?.({ initialMode: "settings", standaloneSettings: true });
    options.onStateChange?.();
  }

  function closeSettings(): void {
    if (activeModalMode !== "settings") {
      return;
    }
    closeModal();
  }

  function toggleSettings(): boolean {
    if (activeModalMode === "settings") {
      closeSettings();
    } else {
      openSettings();
    }
    return activeModalMode === "settings";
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

  function syncFullscreenState(fullscreen: boolean): void {
    const next = Boolean(fullscreen);
    if (isFullscreen === next) {
      syncFullscreenAttributes();
      return;
    }
    isFullscreen = next;
    syncFullscreenAttributes();
    notifyStateChanged();
  }

  function setFullscreen(fullscreen: boolean): boolean {
    const target = Boolean(fullscreen);
    if (options.onSetFullscreen) {
      const res = options.onSetFullscreen(target);
      if (typeof res === "boolean") {
        syncFullscreenState(res);
        return res;
      }
      syncFullscreenState(target);
      void Promise.resolve(res).then((resolved) => {
        if (typeof resolved === "boolean") {
          syncFullscreenState(resolved);
        }
      });
      return isFullscreen;
    }
    syncFullscreenState(target);
    return isFullscreen;
  }

  function enterFullscreen(): boolean {
    return setFullscreen(true);
  }

  function exitFullscreen(): boolean {
    return setFullscreen(false);
  }

  function toggleFullscreen(): boolean {
    const next = !isFullscreen;
    if (options.onToggleFullscreen) {
      const res = options.onToggleFullscreen();
      if (typeof res === "boolean") {
        syncFullscreenState(res);
        return res;
      }
      syncFullscreenState(next);
      void Promise.resolve(res).then((resolved) => {
        if (typeof resolved === "boolean") {
          syncFullscreenState(resolved);
        }
      });
      return isFullscreen;
    }
    return setFullscreen(next);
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

  function setSessionHealth(name: string, healthy: boolean, healthError?: string): void {
    const record = sessionRecords.get(name);
    if (!record) {
      return;
    }
    const normalizedError = healthy ? undefined : healthError?.trim() || "Session unhealthy";
    if (record.healthy === healthy && record.healthError === normalizedError) {
      return;
    }
    record.healthy = healthy;
    record.healthError = normalizedError;
    record.hostElement.setAttribute("data-healthy", healthy ? "true" : "false");
    notifyStateChanged();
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
    hostEl.setAttribute("data-healthy", "true");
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
      healthy: true,
      healthError: undefined,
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
      if (!record.healthy) {
        setSessionHealth(record.name, true);
      }
      flushPendingBridgeMessages(record);
    });

    frameEl.addEventListener("error", (event) => {
      record.pendingNavigationUrl = null;
      record.pendingBridgeMessages.length = 0;
      const errMsg =
        (event as ErrorEvent)?.message?.trim() || "Failed to load Session frame";
      setSessionHealth(record.name, false, errMsg);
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

  const unsubscribeSessionLoadFailure =
    options.sessionHostAdapter?.onSessionLoadFailed?.((sessionName, errorDescription) => {
      setSessionHealth(sessionName, false, errorDescription);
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

  let deferredMoveNavigations: Map<string, string> | null = null;

  function applyFrameNavigationElement(record: SessionRecord, targetUrl: string): void {
    const handledByAdapter =
      options.sessionHostAdapter?.navigateFrame?.(
        record.name,
        record.frameElement,
        targetUrl,
      ) ?? false;
    if (!handledByAdapter) {
      record.frameElement.src = targetUrl;
    }
    options.sessionHostAdapter?.registerFrame?.(record.name, record.frameElement);
  }

  function forceNavigateSessionFrame(record: SessionRecord, targetUrl: string): void {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      return;
    }
    record.url = trimmed;
    record.pendingBridgeMessages.length = 0;
    record.pendingNavigationUrl = normalizeSessionUrl(trimmed);
    if (deferredMoveNavigations !== null) {
      deferredMoveNavigations.set(record.name, trimmed);
      return;
    }
    applyFrameNavigationElement(record, trimmed);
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
    const activeSceneEl = sceneRecords[activeIndex]?.element ?? null;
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
    currentLayout = computeStageLayout(currentDeck.stage, currentViewport);

    viewportEl.style.width = `${currentViewport.width}px`;
    viewportEl.style.height = `${currentViewport.height}px`;

    stageEl.setAttribute("data-logical-width", String(currentDeck.stage.width));
    stageEl.setAttribute("data-logical-height", String(currentDeck.stage.height));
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

  function registerInlineSessionsAcrossScenes(records: ReadonlyArray<MountedSceneRecord>): void {
    const inlineDiscovered = new Map<string, { src: string; viewportAttr: string | null }>();
    for (const rec of records) {
      const slots = rec.element.querySelectorAll<HTMLElement>("presentor-session");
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
  }

  syncSceneAttributes();
  applyLayout(currentViewport);
  options.hostContainer.appendChild(viewportEl);

  // Mount persistent Session frames once viewportEl is connected to the document
  const declaredSessions = currentDeck.sessions ?? {};
  for (const def of Object.values(declaredSessions)) {
    ensureSessionRecord(def.name, def.url, def.viewport);
  }

  registerInlineSessionsAcrossScenes(sceneRecords);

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
          } else {
            record.drifted = normalizeSessionUrl(record.url) !== normalizeSessionUrl(trimmed);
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

  if (sceneRecords[0]) {
    applySceneEntrySlotOverrides(sceneRecords[0].element);
  }
  syncSessions();

  for (let index = 0; index < sceneRecords.length; index++) {
    const rec = sceneRecords[index]!;
    const sceneDef = rec.definition;
    if (sceneDef.scripts.length > 0) {
      const handle = createSceneHandle(
        sceneDef.id,
        () => sceneRecords.indexOf(rec),
        rec.element,
        {
          onRegisterStep(definition) {
            rec.steps.push(definition);
          },
          onRegisterBookmark(name) {
            if (name.trim().length > 0) {
              rec.entryBookmark = name;
            }
          },
          onResolveSession: resolveSessionHandle,
        },
      );
      try {
        for (const script of sceneDef.scripts) {
          await executeSceneScript(script, handle);
        }
      } catch (err) {
        if (!options.devMode) {
          throw err;
        }
        rec.hasScriptError = true;
        setDevError(toDevAuthoringError(err, sceneDef.sourcePath));
      }
    }
  }

  syncSessions();
  syncFocusAttributes();
  syncPaletteAttributes();
  syncFullscreenAttributes();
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
    if (targetEl.closest("[data-presentor-palette], [data-presentor-settings-modal]")) {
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

  const activeTransitions = new Map<EventTarget, Set<string>>();
  const activeAnimations = new Map<EventTarget, Set<string>>();
  let animationSyncRafId: number | null = null;

  function isInternalHostTarget(target: EventTarget | null): boolean {
    if (!target || typeof (target as Node).nodeType !== "number") {
      return false;
    }
    const node = target as Node;
    return sessionLayerEl.contains(node) || focusCueEl.contains(node);
  }

  function pruneDisconnectedAnimationTargets(): void {
    for (const target of activeTransitions.keys()) {
      if (typeof (target as Node).isConnected === "boolean" && !(target as Node).isConnected) {
        activeTransitions.delete(target);
      }
    }
    for (const target of activeAnimations.keys()) {
      if (typeof (target as Node).isConnected === "boolean" && !(target as Node).isConnected) {
        activeAnimations.delete(target);
      }
    }
  }

  function hasActiveStageAnimations(): boolean {
    pruneDisconnectedAnimationTargets();
    return activeTransitions.size > 0 || activeAnimations.size > 0;
  }

  function cancelAnimationSyncLoop(): void {
    if (animationSyncRafId !== null) {
      win?.cancelAnimationFrame?.(animationSyncRafId);
      animationSyncRafId = null;
    }
  }

  function scheduleAnimationSyncLoop(): void {
    if (animationSyncRafId !== null || !win?.requestAnimationFrame) {
      return;
    }
    const tick = (): void => {
      animationSyncRafId = null;
      if (!hasActiveStageAnimations()) {
        return;
      }
      syncSessions();
      if (hasActiveStageAnimations()) {
        animationSyncRafId = win.requestAnimationFrame(tick);
      }
    };
    animationSyncRafId = win.requestAnimationFrame(tick);
  }

  function onStageTransitionStart(event: Event): void {
    if (isInternalHostTarget(event.target) || !event.target) {
      return;
    }
    const prop = (event as TransitionEvent).propertyName || "__default__";
    let bucket = activeTransitions.get(event.target);
    if (!bucket) {
      bucket = new Set();
      activeTransitions.set(event.target, bucket);
    }
    bucket.add(prop);
    scheduleAnimationSyncLoop();
  }

  function onStageTransitionEnd(event: Event): void {
    if (isInternalHostTarget(event.target) || !event.target) {
      return;
    }
    const prop = (event as TransitionEvent).propertyName || "__default__";
    const bucket = activeTransitions.get(event.target);
    if (bucket) {
      if (prop === "__default__") {
        activeTransitions.delete(event.target);
      } else {
        bucket.delete(prop);
        bucket.delete("__default__");
        if (bucket.size === 0) {
          activeTransitions.delete(event.target);
        }
      }
    }
    syncSessions();
    if (!hasActiveStageAnimations()) {
      cancelAnimationSyncLoop();
    }
  }

  function onStageAnimationStart(event: Event): void {
    if (isInternalHostTarget(event.target) || !event.target) {
      return;
    }
    const animName = (event as AnimationEvent).animationName || "__default__";
    let bucket = activeAnimations.get(event.target);
    if (!bucket) {
      bucket = new Set();
      activeAnimations.set(event.target, bucket);
    }
    bucket.add(animName);
    scheduleAnimationSyncLoop();
  }

  function onStageAnimationEnd(event: Event): void {
    if (isInternalHostTarget(event.target) || !event.target) {
      return;
    }
    const animName = (event as AnimationEvent).animationName || "__default__";
    const bucket = activeAnimations.get(event.target);
    if (bucket) {
      if (animName === "__default__") {
        activeAnimations.delete(event.target);
      } else {
        bucket.delete(animName);
        bucket.delete("__default__");
        if (bucket.size === 0) {
          activeAnimations.delete(event.target);
        }
      }
    }
    syncSessions();
    if (!hasActiveStageAnimations()) {
      cancelAnimationSyncLoop();
    }
  }

  stageEl.addEventListener("transitionrun", onStageTransitionStart);
  stageEl.addEventListener("transitionstart", onStageTransitionStart);
  stageEl.addEventListener("transitionend", onStageTransitionEnd);
  stageEl.addEventListener("transitioncancel", onStageTransitionEnd);
  stageEl.addEventListener("animationstart", onStageAnimationStart);
  stageEl.addEventListener("animationend", onStageAnimationEnd);
  stageEl.addEventListener("animationcancel", onStageAnimationEnd);

  const timeline: TimelineStep[] = [];
  function rebuildTimeline(): void {
    timeline.length = 0;
    for (let sceneIdx = 0; sceneIdx < sceneRecords.length; sceneIdx++) {
      const rec = sceneRecords[sceneIdx]!;
      const sceneDef = rec.definition;
      timeline.push({
        index: timeline.length,
        sceneId: sceneDef.id,
        sceneIndex: sceneIdx,
        sceneStepIndex: 0,
        bookmark: rec.entryBookmark,
        title: sceneDef.title,
        notes: sceneDef.notes,
      });

      for (let sIdx = 0; sIdx < rec.steps.length; sIdx++) {
        const stepDef = rec.steps[sIdx]!;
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
  }
  rebuildTimeline();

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

  const stepCanonicalSnapshots = new Map<number, Map<string, SessionCanonicalSnapshot>>();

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

  stepCanonicalSnapshots.set(0, captureCanonicalSnapshot());

  function runStepEnter(targetStepIndex: number, instant: boolean): void {
    const step = timeline[targetStepIndex]!;
    const enteringNewScene = step.sceneIndex !== activeIndex;
    if (enteringNewScene) {
      activeIndex = step.sceneIndex;
      const enteredSceneEl = sceneRecords[step.sceneIndex]?.element;
      if (enteredSceneEl) {
        applySceneEntrySlotOverrides(enteredSceneEl);
      }
    }
    const rec = sceneRecords[step.sceneIndex];
    if (rec) {
      rec.activeStepIndex = step.sceneStepIndex;
    }
    currentStepIndex = targetStepIndex;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));
    syncSceneAttributes();

    if (enteringNewScene) {
      syncSessions();
    }

    if (step.definition?.enter) {
      activeHookDirection = "enter";
      try {
        step.definition.enter({ instant });
      } finally {
        activeHookDirection = null;
      }
    }
    syncSessions();
    stepCanonicalSnapshots.set(targetStepIndex, captureCanonicalSnapshot());
  }

  function runStepBack(leavingStepIndex: number, instant: boolean): void {
    const leavingStep = timeline[leavingStepIndex]!;
    const prevStep = timeline[leavingStepIndex - 1]!;

    const preBackState = new Map<
      string,
      { readonly wasDrifted: boolean; readonly leavingScriptedUrl: string }
    >();
    for (const [name, record] of sessionRecords.entries()) {
      preBackState.set(name, {
        wasDrifted: record.drifted,
        leavingScriptedUrl: record.scriptedUrl,
      });
    }

    backExplicitlyNavigated.clear();
    backExplicitlySetViewport.clear();

    if (leavingStep.definition?.back) {
      activeHookDirection = "back";
      try {
        leavingStep.definition.back({ instant });
      } finally {
        activeHookDirection = null;
      }
    }

    if (leavingStep.sceneIndex === prevStep.sceneIndex) {
      const rec = sceneRecords[leavingStep.sceneIndex];
      if (rec) {
        rec.activeStepIndex = prevStep.sceneStepIndex;
      }
    } else {
      const leavingRec = sceneRecords[leavingStep.sceneIndex];
      if (leavingRec) {
        leavingRec.activeStepIndex = 0;
      }
      activeIndex = prevStep.sceneIndex;
      const prevRec = sceneRecords[prevStep.sceneIndex];
      if (prevRec) {
        prevRec.activeStepIndex = prevStep.sceneStepIndex;
      }
    }

    const prevSnapMap = stepCanonicalSnapshots.get(prevStep.index);
    if (prevSnapMap) {
      for (const [name, record] of sessionRecords.entries()) {
        const prevSnap = prevSnapMap.get(name);
        if (!prevSnap) {
          continue;
        }
        if (!backExplicitlyNavigated.has(name)) {
          const pre = preBackState.get(name);
          const wasDrifted = pre?.wasDrifted ?? record.drifted;
          const leavingScriptedUrl = pre?.leavingScriptedUrl ?? record.scriptedUrl;
          record.scriptedUrl = prevSnap.scriptedUrl;
          if (
            normalizeSessionUrl(prevSnap.scriptedUrl) !==
            normalizeSessionUrl(leavingScriptedUrl)
          ) {
            if (!wasDrifted) {
              record.drifted = false;
              navigateSessionFrame(record, prevSnap.scriptedUrl);
            } else {
              record.drifted =
                normalizeSessionUrl(record.url) !== normalizeSessionUrl(prevSnap.scriptedUrl);
            }
          } else if (wasDrifted) {
            record.drifted =
              normalizeSessionUrl(record.url) !== normalizeSessionUrl(prevSnap.scriptedUrl);
          }
        }
        if (!backExplicitlySetViewport.has(name)) {
          record.stepViewport = prevSnap.stepViewport ? { ...prevSnap.stepViewport } : null;
          record.viewport = { ...prevSnap.effectiveViewport };
        }
      }
    }

    currentStepIndex = prevStep.index;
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

    const initialUrlsBeforeMove = new Map<string, string>();
    const batchNavigations = distance > 1 ? new Map<string, string>() : null;
    if (batchNavigations) {
      for (const [name, record] of sessionRecords.entries()) {
        initialUrlsBeforeMove.set(name, record.url);
      }
      deferredMoveNavigations = batchNavigations;
    }

    try {
      if (clampedTarget > startStep) {
        for (let i = startStep + 1; i <= clampedTarget; i++) {
          runStepEnter(i, instant);
        }
      } else {
        for (let i = startStep; i > clampedTarget; i--) {
          runStepBack(i, instant);
        }
      }
    } finally {
      deferredMoveNavigations = null;
    }

    if (batchNavigations) {
      for (const [name, targetUrl] of batchNavigations.entries()) {
        const record = sessionRecords.get(name);
        if (!record) {
          continue;
        }
        const initialUrl = initialUrlsBeforeMove.get(name) ?? "";
        if (normalizeSessionUrl(targetUrl) !== normalizeSessionUrl(initialUrl)) {
          applyFrameNavigationElement(record, targetUrl);
        } else {
          record.pendingNavigationUrl = null;
          flushPendingBridgeMessages(record);
        }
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

    const snap = stepCanonicalSnapshots.get(currentStepIndex)?.get(name);
    const canonicalUrl = snap ? snap.scriptedUrl : record.initialUrl;
    const canonicalStepVp = snap?.stepViewport ? { ...snap.stepViewport } : null;
    const canonicalEffectiveVp = snap
      ? { ...snap.effectiveViewport }
      : { ...record.defaultViewport };

    const wasHealthy = record.healthy;
    const shouldReloadUrl =
      !wasHealthy ||
      record.drifted ||
      normalizeSessionUrl(record.url) !== normalizeSessionUrl(canonicalUrl);

    record.scriptedUrl = canonicalUrl;
    record.drifted = false;
    record.healthy = true;
    record.healthError = undefined;
    record.hostElement.setAttribute("data-healthy", "true");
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
    for (const step of timeline) {
      if (step.bookmark) {
        result.push({
          name: step.bookmark,
          stepIndex: step.index,
          sceneId: step.sceneId,
          sceneIndex: step.sceneIndex,
          sceneStepIndex: step.sceneStepIndex,
        });
      }
    }
    return result;
  }

  function nextBookmark(): boolean {
    const next = timeline.find((step) => step.bookmark && step.index > currentStepIndex);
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
      const step = timeline[i]!;
      if (step.bookmark) {
        const prevStep = currentStepIndex;
        const moved = moveTimeline(step.index, { forceInstant: true });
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
    const target = timeline.find((step) => step.bookmark === bookmarkName);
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
    const targetStep =
      typeof sceneIdOrIndex === "number"
        ? timeline.find(
            (step) => step.sceneIndex === sceneIdOrIndex && step.sceneStepIndex === 0,
          )
        : timeline.find(
            (step) => step.sceneId === sceneIdOrIndex && step.sceneStepIndex === 0,
          );
    if (!targetStep) {
      throw new Error(`Unknown Scene "${String(sceneIdOrIndex)}".`);
    }
    if (targetStep.index === currentStepIndex) {
      return false;
    }
    const prevStep = currentStepIndex;
    const moved = moveTimeline(targetStep.index, { forceInstant: true });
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
      case "toggleFullscreen":
        toggleFullscreen();
        return true;
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (activeModalMode !== "closed" && mountedPalette) {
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

  async function updateDeck(nextDeck: LoadedDeckBundle): Promise<void> {
    const prevActiveRecord = sceneRecords[activeIndex];
    const prevActiveSceneId = prevActiveRecord?.definition.id;
    const prevActiveSceneIndex = activeIndex;
    const prevActiveSceneStepIndex = prevActiveRecord?.activeStepIndex ?? 0;

    let nextActiveIndex =
      prevActiveSceneId !== undefined
        ? nextDeck.scenes.findIndex((scene) => scene.id === prevActiveSceneId)
        : -1;
    const matchedSameScene = nextActiveIndex !== -1;
    if (!matchedSameScene) {
      nextActiveIndex =
        nextDeck.scenes.length > 0
          ? Math.max(0, Math.min(nextDeck.scenes.length - 1, prevActiveSceneIndex))
          : 0;
    }

    const candidatesById = new Map<string, MountedSceneRecord[]>();
    for (const rec of sceneRecords) {
      const bucket = candidatesById.get(rec.definition.id) ?? [];
      bucket.push(rec);
      candidatesById.set(rec.definition.id, bucket);
    }

    const stagedNodes: Element[] = [];
    const newlyAddedSessionNames: string[] = [];
    const reusedRecords = new Set<MountedSceneRecord>();
    const nextSceneRecords: MountedSceneRecord[] = [];
    const wasSuppressedBefore = transitionsSuppressed;
    let suppressedForReplay = false;
    let currentScenePathBeingEvaluated: string | undefined;

    for (const nextDef of Object.values(nextDeck.sessions ?? {})) {
      if (!sessionRecords.has(nextDef.name)) {
        ensureSessionRecord(nextDef.name, nextDef.url, nextDef.viewport);
        newlyAddedSessionNames.push(nextDef.name);
      }
    }

    const enableReplaySuppression = () => {
      if (!suppressedForReplay) {
        suppressedForReplay = true;
        cancelPendingUnsuppress();
        setTransitionSuppression(true);
      }
    };

    try {
      for (let nextIdx = 0; nextIdx < nextDeck.scenes.length; nextIdx++) {
        const nextSceneDef = nextDeck.scenes[nextIdx]!;
        currentScenePathBeingEvaluated = nextSceneDef.sourcePath;
        const bucket = candidatesById.get(nextSceneDef.id);
        const existingCandidate = bucket && bucket.length > 0 ? bucket.shift()! : undefined;

        if (
          existingCandidate &&
          !existingCandidate.hasScriptError &&
          areSceneDefinitionsEqual(existingCandidate.definition, nextSceneDef)
        ) {
          reusedRecords.add(existingCandidate);
          nextSceneRecords.push(existingCandidate);
          continue;
        }

        const scopeId = existingCandidate?.scopeId ?? `scene-${stageMountCounter}-${sceneScopeSeq++}`;
        let stagedStyleEl: HTMLStyleElement | null = null;
        if (nextSceneDef.styles.length > 0) {
          stagedStyleEl = doc.createElement("style");
          stagedStyleEl.setAttribute("data-presentor-scene-styles", nextSceneDef.id);
          stagedStyleEl.textContent = nextSceneDef.styles
            .map((rawCss) => scopeSceneCss(rawCss, scopeId))
            .join("\n");
          viewportEl.appendChild(stagedStyleEl);
          stagedNodes.push(stagedStyleEl);
        }

        const stagedSceneEl = doc.createElement("div");
        stagedSceneEl.className = "presentor-scene";
        stagedSceneEl.setAttribute("data-presentor-scene", nextSceneDef.id);
        stagedSceneEl.setAttribute("data-scene-index", String(nextIdx));
        stagedSceneEl.setAttribute("data-scene-scope", scopeId);
        stagedSceneEl.setAttribute("data-active", nextIdx === nextActiveIndex ? "true" : "false");
        stagedSceneEl.innerHTML = nextSceneDef.html;
        scenesContainerEl.appendChild(stagedSceneEl);
        stagedNodes.push(stagedSceneEl);

        const stagedRecord: MountedSceneRecord = {
          definition: nextSceneDef,
          scopeId,
          element: stagedSceneEl,
          styleElement: stagedStyleEl,
          steps: [],
          entryBookmark: nextSceneDef.bookmark?.trim() ? nextSceneDef.bookmark : undefined,
          activeStepIndex: 0,
        };

        if (nextSceneDef.scripts.length > 0) {
          const handle = createSceneHandle(
            nextSceneDef.id,
            () => {
              const committedIdx = sceneRecords.indexOf(stagedRecord);
              return committedIdx !== -1 ? committedIdx : nextIdx;
            },
            stagedSceneEl,
            {
              onRegisterStep(definition) {
                stagedRecord.steps.push(definition);
              },
              onRegisterBookmark(name) {
                if (name.trim().length > 0) {
                  stagedRecord.entryBookmark = name;
                }
              },
              onResolveSession: resolveSessionHandle,
            },
          );
          for (const script of nextSceneDef.scripts) {
            await executeSceneScript(script, handle);
          }
        }

        const targetSceneStep =
          nextIdx < nextActiveIndex
            ? stagedRecord.steps.length
            : nextIdx === nextActiveIndex
              ? matchedSameScene
                ? Math.min(prevActiveSceneStepIndex, stagedRecord.steps.length)
                : 0
              : 0;

        if (targetSceneStep > 0) {
          enableReplaySuppression();
          for (let s = 0; s < targetSceneStep; s++) {
            stagedRecord.activeStepIndex = s + 1;
            stagedSceneEl.setAttribute("data-scene-step", String(s + 1));
            activeHookDirection = "enter";
            try {
              stagedRecord.steps[s]!.enter({ instant: true });
            } catch (stepErr) {
              throw new SceneScriptExecutionError(
                nextSceneDef.id,
                nextSceneDef.sourcePath,
                stepErr,
              );
            } finally {
              activeHookDirection = null;
            }
          }
        }
        stagedRecord.activeStepIndex = targetSceneStep;
        nextSceneRecords.push(stagedRecord);
      }
    } catch (err) {
      for (const node of stagedNodes) {
        node.remove();
      }
      for (const addedSessionName of newlyAddedSessionNames) {
        const added = sessionRecords.get(addedSessionName);
        if (added) {
          added.hostElement.remove();
          sessionRecords.delete(addedSessionName);
        }
      }
      if (suppressedForReplay && !wasSuppressedBefore) {
        setTransitionSuppression(false);
      }
      if (options.devMode) {
        setDevError(toDevAuthoringError(err, currentScenePathBeingEvaluated));
        return;
      }
      throw err;
    }

    // Reconcile step positions for any reused Scenes whose relative position shifted
    for (let nextIdx = 0; nextIdx < nextSceneRecords.length; nextIdx++) {
      const rec = nextSceneRecords[nextIdx]!;
      if (!reusedRecords.has(rec)) {
        continue;
      }
      if (nextIdx < nextActiveIndex && rec.activeStepIndex < rec.steps.length) {
        enableReplaySuppression();
        for (let s = rec.activeStepIndex; s < rec.steps.length; s++) {
          rec.activeStepIndex = s + 1;
          rec.steps[s]!.enter({ instant: true });
        }
      } else if (nextIdx > nextActiveIndex && rec.activeStepIndex > 0) {
        enableReplaySuppression();
        for (let s = rec.activeStepIndex - 1; s >= 0; s--) {
          rec.steps[s]?.back?.({ instant: true });
        }
        rec.activeStepIndex = 0;
      } else if (nextIdx === nextActiveIndex && !matchedSameScene && rec.activeStepIndex > 0) {
        enableReplaySuppression();
        for (let s = rec.activeStepIndex - 1; s >= 0; s--) {
          rec.steps[s]?.back?.({ instant: true });
        }
        rec.activeStepIndex = 0;
      }
    }

    // Remove superseded or deleted Scene DOM & scoped styles
    for (const oldRec of sceneRecords) {
      if (!reusedRecords.has(oldRec)) {
        oldRec.element.remove();
        oldRec.styleElement?.remove();
      }
    }

    // Ensure Scene elements appear in exact Deck order without unnecessarily detaching unchanged nodes
    for (let i = 0; i < nextSceneRecords.length; i++) {
      const expectedEl = nextSceneRecords[i]!.element;
      const currentChild = scenesContainerEl.children[i] ?? null;
      if (currentChild !== expectedEl) {
        scenesContainerEl.insertBefore(expectedEl, currentChild);
      }
    }

    // Reconcile persistent Sessions: keep existing Sessions alive unless their declared config in deck.json changed
    const prevDeclaredSessions = currentDeck.sessions ?? {};
    const nextDeclaredSessions = nextDeck.sessions ?? {};

    const inlineReferencedNames = new Set<string>();
    for (const rec of nextSceneRecords) {
      const slots = rec.element.querySelectorAll<HTMLElement>("presentor-session");
      for (const slotEl of slots) {
        inlineReferencedNames.add(resolveSlotSessionName(slotEl));
      }
    }

    for (const [name, prevDef] of Object.entries(prevDeclaredSessions)) {
      const nextDef = nextDeclaredSessions[name];
      if (!nextDef) {
        if (!inlineReferencedNames.has(name)) {
          const existingSession = sessionRecords.get(name);
          if (existingSession) {
            existingSession.hostElement.remove();
            sessionRecords.delete(name);
          }
        }
      } else if (!areSessionDefinitionsEqual(prevDef, nextDef)) {
        const existingSession = sessionRecords.get(name);
        if (existingSession) {
          existingSession.hostElement.remove();
          sessionRecords.delete(name);
        }
        ensureSessionRecord(nextDef.name, nextDef.url, nextDef.viewport);
      }
    }

    for (const nextDef of Object.values(nextDeclaredSessions)) {
      if (!sessionRecords.has(nextDef.name)) {
        ensureSessionRecord(nextDef.name, nextDef.url, nextDef.viewport);
      }
    }

    currentDeck = nextDeck;
    sceneRecords = nextSceneRecords;
    activeIndex = nextActiveIndex;

    registerInlineSessionsAcrossScenes(sceneRecords);
    rebuildTimeline();

    const activeSceneStep = sceneRecords[activeIndex]?.activeStepIndex ?? 0;
    const matchedStep = timeline.find(
      (step) => step.sceneIndex === activeIndex && step.sceneStepIndex === activeSceneStep,
    );
    currentStepIndex = matchedStep ? matchedStep.index : 0;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));

    for (let u = undoStack.length - 1; u >= 0; u--) {
      if (undoStack[u]!.stepIndex >= timeline.length) {
        undoStack.splice(u, 1);
      }
    }

    syncSceneAttributes();
    const activeSceneRec = sceneRecords[activeIndex];
    if (activeSceneRec) {
      applySceneEntrySlotOverrides(activeSceneRec.element);
    }
    applyLayout(currentViewport);
    observeSlotResizes();
    syncSessions();
    stepCanonicalSnapshots.set(currentStepIndex, captureCanonicalSnapshot());
    setDevError(null);
    notifyStateChanged();

    if (suppressedForReplay) {
      void stageEl.offsetHeight;
      if (win?.requestAnimationFrame) {
        unsuppressRafId = win.requestAnimationFrame(() => {
          unsuppressRafId = null;
          void stageEl.offsetHeight;
          setTransitionSuppression(false);
        });
      } else {
        setTransitionSuppression(false);
      }
    }
  }

  function buildSceneSummaries(): MountedSceneSummary[] {
    return sceneRecords.map((rec, index) => ({
      id: rec.definition.id,
      index,
      title: rec.definition.title,
      notes: rec.definition.notes,
      element: rec.element,
      active: index === activeIndex,
      stepCount: rec.steps.length,
      activeStepIndex: rec.activeStepIndex,
    }));
  }

  function toMountedSessionSummary(record: SessionRecord): MountedSessionSummary {
    return {
      name: record.name,
      initialUrl: record.initialUrl,
      scriptedUrl: record.scriptedUrl,
      url: record.url,
      drifted: record.drifted,
      healthy: record.healthy,
      ...(record.healthError !== undefined ? { healthError: record.healthError } : {}),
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

  mountPaletteImpl = (paletteOptions: MountCommandPaletteOptions = {}): void => {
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
            fullscreen: isFullscreen,
            devMode: Boolean(options.devMode),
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
        onRunPreflight:
          options.devMode && options.onRunPreflight
            ? () => options.onRunPreflight?.()
            : undefined,
        onTogglePresenterView() {
          if (options.onTogglePresenterView) {
            options.onTogglePresenterView();
          } else {
            setPresenterViewOpen(!presenterViewOpen);
          }
        },
        onToggleFullscreen() {
          toggleFullscreen();
        },
        async onUpdateKeybinding(update) {
          if (options.onUpdateKeybinding) {
            await options.onUpdateKeybinding(update);
          } else {
            setKeybindings(
              resolveKeybindings(resolvedKeybindings, keybindingUpdateToPatch(update)),
            );
          }
        },
        async onResetKeybindings() {
          if (options.onResetKeybindings) {
            await options.onResetKeybindings();
          } else {
            setKeybindings(resolveKeybindings(currentDeck.keybindings));
          }
        },
        onClose() {
          closeModal();
        },
      },
      paletteOptions,
    );
  };

  function toStepSummary(step: TimelineStep): StageStepSummary {
    return {
      index: step.index,
      sceneId: step.sceneId,
      sceneIndex: step.sceneIndex,
      sceneStepIndex: step.sceneStepIndex,
      bookmark: step.bookmark,
      title: step.title,
      notes: step.notes,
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
      return activeModalMode === "palette" && mountedPalette ? mountedPalette.element : null;
    },
    get settingsElement() {
      return activeModalMode === "settings" && mountedPalette ? mountedPalette.element : null;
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
      return activeModalMode === "palette";
    },
    get settingsOpen(): boolean {
      return activeModalMode === "settings";
    },
    get presenterViewOpen(): boolean {
      return presenterViewOpen;
    },
    get fullscreen(): boolean {
      return isFullscreen;
    },
    setKeybindings,
    setPresenterViewOpen,
    syncFullscreenState,
    setFullscreen,
    enterFullscreen,
    exitFullscreen,
    toggleFullscreen,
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
    setSessionHealth,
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
    get devError() {
      return currentDevError ? { ...currentDevError } : null;
    },
    setDevError,
    getStageLayout() {
      return { ...currentLayout };
    },
    resizeViewport(width: number, height: number) {
      applyLayout({ width, height });
    },
    updateDeck,
    stepForward,
    stepBack,
    forceStepForward: stepForward,
    forceStepBack: stepBack,
    openPalette,
    closePalette,
    togglePalette,
    openSettings,
    closeSettings,
    toggleSettings,
    executeKeyAction,
    nextBookmark,
    prevBookmark,
    jumpToBookmark,
    jumpToScene,
    undo,
    destroy() {
      cancelPendingUnsuppress();
      cancelAnimationSyncLoop();
      activeTransitions.clear();
      activeAnimations.clear();
      stageEl.removeEventListener("transitionrun", onStageTransitionStart);
      stageEl.removeEventListener("transitionstart", onStageTransitionStart);
      stageEl.removeEventListener("transitionend", onStageTransitionEnd);
      stageEl.removeEventListener("transitioncancel", onStageTransitionEnd);
      stageEl.removeEventListener("animationstart", onStageAnimationStart);
      stageEl.removeEventListener("animationend", onStageAnimationEnd);
      stageEl.removeEventListener("animationcancel", onStageAnimationEnd);
      mountedPalette?.destroy();
      mountedPalette = null;
      slotResizeObserver?.disconnect();
      sceneMutationObserver?.disconnect();
      unsubscribeSessionNavigation?.();
      unsubscribeSessionLoadFailure?.();
      options.sessionHostAdapter?.dispose?.();
      win?.removeEventListener("keydown", onKeyDown);
      win?.removeEventListener("blur", checkActiveFrameFocus);
      doc.removeEventListener("focusin", checkActiveFrameFocus);
      viewportEl.remove();
    },
  };
}

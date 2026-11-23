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
} from "./session-viewport.js";
import type {
  BookmarkSummary,
  DevAuthoringError,
  LoadedDeckBundle,
  LoadedSceneDefinition,
  MountedSceneSummary,
  MountedSessionSummary,
  SceneStepDefinition,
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

.presentor-session-frame {
  position: absolute;
  border: 0;
  transform-origin: 0 0;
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

export interface MountStageOptions {
  hostContainer: HTMLElement;
  viewport: StageDimensions;
  devMode?: boolean;
  onDevError?: (error: DevAuthoringError | null) => void;
}

export interface MountedStageController {
  readonly viewportElement: HTMLElement;
  readonly stageElement: HTMLElement;
  readonly sessionLayerElement: HTMLElement;
  readonly activeSceneIndex: number;
  readonly activeScene: MountedSceneSummary;
  readonly scenes: ReadonlyArray<MountedSceneSummary>;
  readonly sessions: ReadonlyArray<MountedSessionSummary>;
  getSession(name: string): MountedSessionSummary | undefined;
  syncSessions(): void;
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
  url: string;
  lastScriptedUrl: string;
  readonly defaultViewport: StageDimensions;
  viewport: StageDimensions;
  visible: boolean;
  readonly hostElement: HTMLElement;
  readonly frameElement: HTMLIFrameElement;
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

  let currentLayout = computeStageLayout(currentDeck.stage, currentViewport);
  const sessionRecords = new Map<string, SessionRecord>();
  let anonymousSlotCounter = 0;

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
    hostEl.setAttribute("aria-hidden", "true");
    hostEl.style.visibility = "hidden";
    hostEl.style.opacity = "0";
    hostEl.style.pointerEvents = "none";

    const frameEl = doc.createElement("iframe");
    frameEl.className = "presentor-session-frame";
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

    if (initialUrl) {
      frameEl.src = initialUrl;
    }

    const record: SessionRecord = {
      name,
      initialUrl,
      url: initialUrl,
      lastScriptedUrl: initialUrl,
      defaultViewport: { ...defaultViewport },
      viewport: { ...defaultViewport },
      visible: false,
      hostElement: hostEl,
      frameElement: frameEl,
      activeSlotElement: null,
      geometry: null,
    };

    sessionRecords.set(name, record);
    return record;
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
        record.hostElement.setAttribute("aria-hidden", "true");
        record.hostElement.style.visibility = "hidden";
        record.hostElement.style.opacity = "0";
        record.hostElement.style.pointerEvents = "none";
        continue;
      }

      const slotSrc = slotEl.getAttribute("src")?.trim();
      if (slotSrc && slotSrc !== record.lastScriptedUrl) {
        record.lastScriptedUrl = slotSrc;
        record.url = slotSrc;
        record.frameElement.src = slotSrc;
      }

      const slotViewportAttr = slotEl.getAttribute("viewport");
      record.viewport =
        slotViewportAttr !== null && slotViewportAttr.trim().length > 0
          ? parseSessionViewport(slotViewportAttr, record.defaultViewport)
          : { ...record.defaultViewport };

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
    }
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

  function runBeatEnter(targetBeatIndex: number, instant: boolean): void {
    const beat = timeline[targetBeatIndex]!;
    if (beat.sceneIndex !== activeIndex) {
      activeIndex = beat.sceneIndex;
    }
    const rec = sceneRecords[beat.sceneIndex];
    if (rec) {
      rec.activeStepIndex = beat.sceneStepIndex;
    }
    currentStepIndex = targetBeatIndex;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));
    syncSceneAttributes();

    if (beat.definition?.enter) {
      beat.definition.enter({ instant });
    }
    syncSessions();
  }

  function runBeatBack(leavingBeatIndex: number, instant: boolean): void {
    const leavingBeat = timeline[leavingBeatIndex]!;
    const prevBeat = timeline[leavingBeatIndex - 1]!;

    if (leavingBeat.definition?.back) {
      leavingBeat.definition.back({ instant });
    }

    if (leavingBeat.sceneIndex === prevBeat.sceneIndex) {
      const rec = sceneRecords[leavingBeat.sceneIndex];
      if (rec) {
        rec.activeStepIndex = prevBeat.sceneStepIndex;
      }
    } else {
      const leavingRec = sceneRecords[leavingBeat.sceneIndex];
      if (leavingRec) {
        leavingRec.activeStepIndex = 0;
      }
      activeIndex = prevBeat.sceneIndex;
      const prevRec = sceneRecords[prevBeat.sceneIndex];
      if (prevRec) {
        prevRec.activeStepIndex = prevBeat.sceneStepIndex;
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

  function stepForward(): boolean {
    if (timeline.length === 0 || currentStepIndex >= timeline.length - 1) {
      return false;
    }
    const prevStep = currentStepIndex;
    const moved = moveTimeline(prevStep + 1, { forceInstant: false });
    if (moved) {
      undoStack.push({ stepIndex: prevStep, viaJump: false });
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
    return moveTimeline(entry.stepIndex, { forceInstant });
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.metaKey || event.altKey || event.ctrlKey) {
      return;
    }
    if (event.shiftKey) {
      if (event.key === "ArrowRight") {
        event.preventDefault();
        nextBookmark();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        prevBookmark();
      } else if (event.key === "Z" || event.key === "z") {
        event.preventDefault();
        undo();
      }
      return;
    }
    const isSpace = event.key === " " || event.key === "Space" || event.code === "Space";
    if (event.key === "ArrowRight" || isSpace) {
      event.preventDefault();
      stepForward();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepBack();
    } else if (event.key === "z" || event.key === "Z") {
      event.preventDefault();
      undo();
    }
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
    const reusedRecords = new Set<MountedSceneRecord>();
    const nextSceneRecords: MountedSceneRecord[] = [];
    const wasSuppressedBefore = transitionsSuppressed;
    let suppressedForReplay = false;
    let currentScenePathBeingEvaluated: string | undefined;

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
            try {
              stagedRecord.steps[s]!.enter({ instant: true });
            } catch (stepErr) {
              throw new SceneScriptExecutionError(
                nextSceneDef.id,
                nextSceneDef.sourcePath,
                stepErr,
              );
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
    const matchedBeat = timeline.find(
      (beat) => beat.sceneIndex === activeIndex && beat.sceneStepIndex === activeSceneStep,
    );
    currentStepIndex = matchedBeat ? matchedBeat.index : 0;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));

    for (let u = undoStack.length - 1; u >= 0; u--) {
      if (undoStack[u]!.stepIndex >= timeline.length) {
        undoStack.splice(u, 1);
      }
    }

    syncSceneAttributes();
    applyLayout(currentViewport);
    observeSlotResizes();
    syncSessions();
    setDevError(null);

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
      url: record.url,
      defaultViewport: { ...record.defaultViewport },
      viewport: { ...record.viewport },
      visible: record.visible,
      hostElement: record.hostElement,
      frameElement: record.frameElement,
      activeSlotElement: record.activeSlotElement,
      geometry: record.geometry ? { ...record.geometry } : null,
    };
  }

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
    syncSessions,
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
    nextBookmark,
    prevBookmark,
    jumpToBookmark,
    jumpToScene,
    undo,
    destroy() {
      cancelPendingUnsuppress();
      slotResizeObserver?.disconnect();
      sceneMutationObserver?.disconnect();
      win?.removeEventListener("keydown", onKeyDown);
      viewportEl.remove();
    },
  };
}

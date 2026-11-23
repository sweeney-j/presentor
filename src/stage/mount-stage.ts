import { createSceneHandle, executeSceneScript } from "./run-scene-module.js";
import { scopeSceneCss } from "./scope-css.js";
import { measureSessionSlot } from "./session-geometry.js";
import {
  DEFAULT_DESKTOP_SESSION_VIEWPORT,
  parseSessionViewport,
} from "./session-viewport.js";
import type {
  LoadedDeckBundle,
  MountedSceneSummary,
  MountedSessionSummary,
  SessionSlotGeometry,
  StageDimensions,
  StageLayoutMetrics,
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
  getStageLayout(): StageLayoutMetrics;
  resizeViewport(width: number, height: number): void;
  stepForward(): void;
  stepBack(): void;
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
    }
  }

  let currentLayout = computeStageLayout(deck.stage, currentViewport);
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

  syncSessions();

  for (let index = 0; index < deck.scenes.length; index++) {
    const sceneDef = deck.scenes[index]!;
    const sceneEl = sceneElements[index]!;
    if (sceneDef.scripts.length > 0) {
      const handle = createSceneHandle(sceneDef.id, index, sceneEl);
      for (const script of sceneDef.scripts) {
        await executeSceneScript(script, handle);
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

  function goToScene(targetIndex: number): void {
    if (deck.scenes.length === 0) {
      return;
    }
    const clamped = Math.max(0, Math.min(deck.scenes.length - 1, targetIndex));
    if (clamped === activeIndex) {
      return;
    }
    activeIndex = clamped;
    syncSceneAttributes();
    syncSessions();
  }

  function stepForward(): void {
    goToScene(activeIndex + 1);
  }

  function stepBack(): void {
    goToScene(activeIndex - 1);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) {
      return;
    }
    const isSpace = event.key === " " || event.key === "Space" || event.code === "Space";
    if (event.key === "ArrowRight" || isSpace) {
      event.preventDefault();
      stepForward();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepBack();
    }
  }

  win?.addEventListener("keydown", onKeyDown);

  function buildSceneSummaries(): MountedSceneSummary[] {
    return deck.scenes.map((sceneDef, index) => ({
      id: sceneDef.id,
      index,
      title: sceneDef.title,
      element: sceneElements[index]!,
      active: index === activeIndex,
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
    getStageLayout() {
      return { ...currentLayout };
    },
    resizeViewport(width: number, height: number) {
      applyLayout({ width, height });
    },
    stepForward,
    stepBack,
    destroy() {
      slotResizeObserver?.disconnect();
      sceneMutationObserver?.disconnect();
      win?.removeEventListener("keydown", onKeyDown);
      viewportEl.remove();
    },
  };
}

import { createSceneHandle, executeSceneScript } from "./run-scene-module.js";
import { scopeSceneCss } from "./scope-css.js";
import type {
  LoadedDeckBundle,
  MountedSceneSummary,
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
  z-index: 1;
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
  readonly activeSceneIndex: number;
  readonly activeScene: MountedSceneSummary;
  readonly scenes: ReadonlyArray<MountedSceneSummary>;
  getStageLayout(): StageLayoutMetrics;
  resizeViewport(width: number, height: number): void;
  stepForward(): void;
  stepBack(): void;
  destroy(): void;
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

  let stageMountCounter = Math.random().toString(36).slice(2, 8);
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
  }

  syncSceneAttributes();
  applyLayout(currentViewport);
  options.hostContainer.appendChild(viewportEl);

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

  return {
    get viewportElement() {
      return viewportEl;
    },
    get stageElement() {
      return stageEl;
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
    getStageLayout() {
      return { ...currentLayout };
    },
    resizeViewport(width: number, height: number) {
      applyLayout({ width, height });
    },
    stepForward,
    stepBack,
    destroy() {
      win?.removeEventListener("keydown", onKeyDown);
      viewportEl.remove();
    },
  };
}

import { createSceneHandle, executeSceneScript } from "./run-scene-module.js";
import { scopeSceneCss } from "./scope-css.js";
import type {
  BookmarkSummary,
  LoadedDeckBundle,
  MountedSceneSummary,
  SceneStepDefinition,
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
  z-index: 1;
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
}

export interface MountedStageController {
  readonly viewportElement: HTMLElement;
  readonly stageElement: HTMLElement;
  readonly activeSceneIndex: number;
  readonly activeScene: MountedSceneSummary;
  readonly scenes: ReadonlyArray<MountedSceneSummary>;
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
  nextBookmark(): boolean;
  prevBookmark(): boolean;
  jumpToBookmark(bookmarkName: string): boolean;
  jumpToScene(sceneIdOrIndex: string | number): boolean;
  undo(): boolean;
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
      const handle = createSceneHandle(sceneDef.id, index, sceneEl, {
        onRegisterStep(definition) {
          perSceneSteps[index]!.push(definition);
        },
        onRegisterBookmark(name) {
          if (name.trim().length > 0) {
            perSceneEntryBookmarks[index] = name;
          }
        },
      });
      for (const script of sceneDef.scripts) {
        await executeSceneScript(script, handle);
      }
    }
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

  function runBeatEnter(targetBeatIndex: number, instant: boolean): void {
    const beat = timeline[targetBeatIndex]!;
    if (beat.sceneIndex !== activeIndex) {
      activeIndex = beat.sceneIndex;
    }
    perSceneActiveStepIndex[beat.sceneIndex] = beat.sceneStepIndex;
    currentStepIndex = targetBeatIndex;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));
    syncSceneAttributes();

    if (beat.definition?.enter) {
      beat.definition.enter({ instant });
    }
  }

  function runBeatBack(leavingBeatIndex: number, instant: boolean): void {
    const leavingBeat = timeline[leavingBeatIndex]!;
    const prevBeat = timeline[leavingBeatIndex - 1]!;

    if (leavingBeat.definition?.back) {
      leavingBeat.definition.back({ instant });
    }

    if (leavingBeat.sceneIndex === prevBeat.sceneIndex) {
      perSceneActiveStepIndex[leavingBeat.sceneIndex] = prevBeat.sceneStepIndex;
    } else {
      perSceneActiveStepIndex[leavingBeat.sceneIndex] = 0;
      activeIndex = prevBeat.sceneIndex;
      perSceneActiveStepIndex[prevBeat.sceneIndex] = prevBeat.sceneStepIndex;
    }

    currentStepIndex = prevBeat.index;
    stageEl.setAttribute("data-step-index", String(currentStepIndex));
    syncSceneAttributes();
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

  function buildSceneSummaries(): MountedSceneSummary[] {
    return deck.scenes.map((sceneDef, index) => ({
      id: sceneDef.id,
      index,
      title: sceneDef.title,
      element: sceneElements[index]!,
      active: index === activeIndex,
      stepCount: perSceneSteps[index]!.length,
      activeStepIndex: perSceneActiveStepIndex[index] ?? 0,
    }));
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
    nextBookmark,
    prevBookmark,
    jumpToBookmark,
    jumpToScene,
    undo,
    destroy() {
      cancelPendingUnsuppress();
      win?.removeEventListener("keydown", onKeyDown);
      viewportEl.remove();
    },
  };
}

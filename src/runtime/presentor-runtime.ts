import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import { mountStage, type MountedStageController } from "../stage/mount-stage.js";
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

    const stageController = await mountStage(deckBundle, {
      hostContainer,
      viewport,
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

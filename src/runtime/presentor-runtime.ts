import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import { mountStage, type MountedStageController } from "../stage/mount-stage.js";
import type {
  LoadedDeckBundle,
  MountedSceneSummary,
  MountedSessionSummary,
  SessionDefinition,
  StageDimensions,
  StageLayoutMetrics,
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

  getStageLayout(): StageLayoutMetrics {
    return this.stageController.getStageLayout();
  }

  resizeViewport(width: number, height: number): void {
    this.stageController.resizeViewport(width, height);
  }

  stepForward(): void {
    this.stageController.stepForward();
  }

  stepBack(): void {
    this.stageController.stepBack();
  }

  pressKey(keyOrInit: string | KeyboardEventInit): void {
    const win = this.viewportElement.ownerDocument.defaultView ?? window;
    const init: KeyboardEventInit =
      typeof keyOrInit === "string"
        ? keyOrInit === "Space" || keyOrInit === " "
          ? { key: " ", code: "Space", bubbles: true, cancelable: true }
          : { key: keyOrInit, code: keyOrInit, bubbles: true, cancelable: true }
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

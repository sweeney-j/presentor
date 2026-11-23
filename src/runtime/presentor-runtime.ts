import {
  matchGlobalKeybinding,
  parseKeyChordInit,
  resolveKeybindings,
  type KeybindingAction,
  type RawKeybindingsConfig,
  type ResolvedKeybindings,
} from "../keybindings/keybindings.js";
import {
  loadKeybindingsFile,
  resolveDefaultKeybindingsPath,
} from "../keybindings/load-keybindings-file.js";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import { mountStage, type MountedStageController } from "../stage/mount-stage.js";
import type {
  BookmarkSummary,
  FocusState,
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
  keybindingsPath?: string;
  keybindings?: RawKeybindingsConfig;
}

export interface DeckSummary {
  readonly title?: string;
  readonly directory: string;
  readonly stage: StageDimensions;
  readonly sceneCount: number;
  readonly sessions: Readonly<Record<string, SessionDefinition>>;
  readonly keybindings?: RawKeybindingsConfig;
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
    const [deckBundle, userKeybindings] = await Promise.all([
      loadDeckFromDirectory(deckDir),
      loadKeybindingsFile(options.keybindingsPath ?? resolveDefaultKeybindingsPath()),
    ]);
    const resolvedKeybindings = resolveKeybindings(
      userKeybindings,
      deckBundle.keybindings,
      options.keybindings,
    );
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
      keybindings: resolvedKeybindings,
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
      keybindings: this.deckBundle.keybindings,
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

  get focus(): FocusState {
    return this.stageController.focus;
  }

  get keybindings(): ResolvedKeybindings {
    return this.stageController.keybindings;
  }

  get paletteOpen(): boolean {
    return this.stageController.paletteOpen;
  }

  engageSession(sessionName: string): boolean {
    return this.stageController.engageSession(sessionName);
  }

  disengageSession(): boolean {
    return this.stageController.disengageSession();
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

  forceStepForward(): boolean {
    return this.stageController.forceStepForward();
  }

  forceStepBack(): boolean {
    return this.stageController.forceStepBack();
  }

  openPalette(): void {
    this.stageController.openPalette();
  }

  closePalette(): void {
    this.stageController.closePalette();
  }

  togglePalette(): boolean {
    return this.stageController.togglePalette();
  }

  executeKeyAction(action: KeybindingAction): boolean {
    return this.stageController.executeKeyAction(action);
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

  pressKey(keyOrInit: string | KeyboardEventInit): boolean {
    const win = this.viewportElement.ownerDocument.defaultView ?? window;
    const init: KeyboardEventInit =
      typeof keyOrInit === "string"
        ? parseKeyChordInit(keyOrInit)
        : { bubbles: true, cancelable: true, ...keyOrInit };

    // 1. Global-tier presenter chords are intercepted at window level regardless of focus owner
    const globalMatch = matchGlobalKeybinding(
      {
        key: init.key ?? "",
        code: init.code,
        metaKey: init.metaKey,
        ctrlKey: init.ctrlKey,
        altKey: init.altKey,
        shiftKey: init.shiftKey,
      },
      this.keybindings,
    );
    if (globalMatch) {
      const event = new win.KeyboardEvent("keydown", init);
      win.dispatchEvent(event);
      return event.defaultPrevented;
    }

    // 2. When a Session holds focus, all non-global keys route strictly to the Target App
    const currentFocus = this.focus;
    if (currentFocus.owner === "session") {
      const focusedSession = this.getSession(currentFocus.sessionName);
      if (focusedSession) {
        try {
          const innerDoc = focusedSession.frameElement.contentDocument;
          const innerWin = focusedSession.frameElement.contentWindow;
          if (innerDoc && innerWin && "KeyboardEvent" in innerWin) {
            const innerTarget = innerDoc.activeElement ?? innerDoc.body ?? innerDoc;
            const InnerKeyboardEvent = (
              innerWin as Window & { KeyboardEvent: typeof KeyboardEvent }
            ).KeyboardEvent;
            innerTarget.dispatchEvent(new InnerKeyboardEvent("keydown", init));
            return false;
          }
        } catch {
          // Cross-origin frame
        }
      }
      const event = new win.KeyboardEvent("keydown", init);
      win.dispatchEvent(event);
      return false;
    }

    // 3. Stage Focus: dispatch to Stage window
    const event = new win.KeyboardEvent("keydown", init);
    win.dispatchEvent(event);
    return event.defaultPrevented;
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

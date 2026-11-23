import type { LaunchMode } from "../cli-args.js";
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
import {
  mountPreflightGateView,
  type PreflightGateView,
} from "../preflight/preflight-gate-view.js";
import {
  createPreflightController,
  type PreflightController,
} from "../preflight/preflight-runner.js";
import {
  computeStageLayout,
  mountStage,
  type MountedStageController,
} from "../stage/mount-stage.js";
import type {
  BookmarkSummary,
  FocusState,
  LoadedDeckBundle,
  MountedSceneSummary,
  MountedSessionSummary,
  PreflightDefinition,
  PreflightStateSnapshot,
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
  mode?: LaunchMode;
  skipPreflight?: boolean;
  awaitPreflight?: boolean;
  preflightTimeoutMs?: number;
  preflightIntervalMs?: number;
  onPreflightUpdate?: (state: PreflightStateSnapshot) => void;
}

export interface DeckSummary {
  readonly title?: string;
  readonly directory: string;
  readonly stage: StageDimensions;
  readonly sceneCount: number;
  readonly sessions: Readonly<Record<string, SessionDefinition>>;
  readonly preflight?: PreflightDefinition;
  readonly keybindings?: RawKeybindingsConfig;
}

export class PresentorRuntime {
  private readonly deckBundle: LoadedDeckBundle;
  private readonly hostContainer: HTMLElement;
  private readonly ownedContainer: HTMLElement | null;
  private readonly launchMode: LaunchMode;
  private readonly resolvedKeybindings: ResolvedKeybindings;
  private readonly preflightController: PreflightController;
  private currentViewport: StageDimensions;
  private stageController: MountedStageController | null = null;
  private gateView: PreflightGateView | null = null;
  private unlockTask: Promise<void> | null = null;
  private closed = false;

  private constructor(
    deckBundle: LoadedDeckBundle,
    hostContainer: HTMLElement,
    ownedContainer: HTMLElement | null,
    viewport: StageDimensions,
    launchMode: LaunchMode,
    resolvedKeybindings: ResolvedKeybindings,
    options: PresentorRuntimeOptions,
    skipPreflight = false,
  ) {
    this.deckBundle = deckBundle;
    this.hostContainer = hostContainer;
    this.ownedContainer = ownedContainer;
    this.currentViewport = { ...viewport };
    this.launchMode = launchMode;
    this.resolvedKeybindings = resolvedKeybindings;

    this.preflightController = createPreflightController(deckBundle, {
      skip: skipPreflight,
      timeoutMs: options.preflightTimeoutMs,
      intervalMs: options.preflightIntervalMs,
      onUpdate: (snapshot) => {
        this.gateView?.update(snapshot);
        options.onPreflightUpdate?.(snapshot);
      },
    });

    if (!skipPreflight) {
      this.gateView = mountPreflightGateView({
        hostContainer: this.hostContainer,
        deckTitle: deckBundle.title,
        viewport: this.currentViewport,
        initialState: this.preflightController.getSnapshot(),
        onRetry: () => {
          void this.retryPreflight();
        },
      });
    }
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
    const mode: LaunchMode = options.mode ?? "present";
    const skipPreflight = options.skipPreflight ?? mode === "dev";
    const awaitPreflight = options.awaitPreflight ?? true;

    let ownedContainer: HTMLElement | null = null;
    let hostContainer = options.container;
    if (!hostContainer) {
      ownedContainer = document.createElement("div");
      ownedContainer.setAttribute("data-presentor-runtime-root", "");
      document.body.appendChild(ownedContainer);
      hostContainer = ownedContainer;
    }

    const runtime = new PresentorRuntime(
      deckBundle,
      hostContainer,
      ownedContainer,
      viewport,
      mode,
      resolvedKeybindings,
      options,
      skipPreflight,
    );

    const bootPromise = runtime.startInitialPreflightAndUnlock();
    if (awaitPreflight) {
      await bootPromise;
    }

    return runtime;
  }

  private async ensureStageMounted(): Promise<void> {
    if (this.closed || this.stageController) {
      return;
    }
    if (!this.unlockTask) {
      this.unlockTask = (async () => {
        this.gateView?.destroy();
        this.gateView = null;
        if (!this.closed) {
          this.stageController = await mountStage(this.deckBundle, {
            hostContainer: this.hostContainer,
            viewport: this.currentViewport,
            keybindings: this.resolvedKeybindings,
          });
        }
      })().finally(() => {
        this.unlockTask = null;
      });
    }
    await this.unlockTask;
  }

  private async startInitialPreflightAndUnlock(): Promise<PreflightStateSnapshot> {
    const snapshot = await this.preflightController.start();
    if (snapshot.status === "passed" || snapshot.status === "skipped") {
      await this.ensureStageMounted();
    }
    return snapshot;
  }

  get mode(): LaunchMode {
    return this.launchMode;
  }

  get stageLocked(): boolean {
    return this.stageController === null;
  }

  get preflight(): PreflightStateSnapshot {
    return this.preflightController.getSnapshot();
  }

  async waitForPreflight(): Promise<PreflightStateSnapshot> {
    const snapshot = await this.preflightController.waitForCompletion();
    if (snapshot.status === "passed" || snapshot.status === "skipped") {
      await this.ensureStageMounted();
    }
    return this.preflightController.getSnapshot();
  }

  async runPreflight(): Promise<PreflightStateSnapshot> {
    return this.retryPreflight();
  }

  async retryPreflight(): Promise<PreflightStateSnapshot> {
    if (this.closed) {
      return this.preflightController.getSnapshot();
    }
    if (!this.stageController && !this.gateView) {
      this.gateView = mountPreflightGateView({
        hostContainer: this.hostContainer,
        deckTitle: this.deckBundle.title,
        viewport: this.currentViewport,
        initialState: this.preflightController.getSnapshot(),
        onRetry: () => {
          void this.retryPreflight();
        },
      });
    }
    const snapshot = await this.preflightController.retry();
    if (snapshot.status === "passed") {
      await this.ensureStageMounted();
    }
    return this.preflightController.getSnapshot();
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
      preflight: this.deckBundle.preflight,
      keybindings: this.deckBundle.keybindings,
    };
  }

  get viewportElement(): HTMLElement {
    if (this.stageController) {
      return this.stageController.viewportElement;
    }
    if (this.gateView) {
      return this.gateView.viewportElement;
    }
    return this.hostContainer;
  }

  get stageElement(): HTMLElement {
    if (!this.stageController) {
      throw new Error("Stage is locked until Preflight succeeds.");
    }
    return this.stageController.stageElement;
  }

  get sessionLayerElement(): HTMLElement {
    if (!this.stageController) {
      throw new Error("Stage is locked until Preflight succeeds.");
    }
    return this.stageController.sessionLayerElement;
  }

  get focus(): FocusState {
    return this.stageController
      ? this.stageController.focus
      : { owner: "stage", sessionName: null };
  }

  get keybindings(): ResolvedKeybindings {
    return this.stageController ? this.stageController.keybindings : this.resolvedKeybindings;
  }

  get paletteOpen(): boolean {
    return this.stageController ? this.stageController.paletteOpen : false;
  }

  engageSession(sessionName: string): boolean {
    return this.stageController ? this.stageController.engageSession(sessionName) : false;
  }

  disengageSession(): boolean {
    return this.stageController ? this.stageController.disengageSession() : false;
  }

  get activeSceneIndex(): number {
    if (!this.stageController) {
      throw new Error("Stage is locked until Preflight succeeds.");
    }
    return this.stageController.activeSceneIndex;
  }

  get activeScene(): MountedSceneSummary {
    if (!this.stageController) {
      throw new Error("Stage is locked until Preflight succeeds.");
    }
    return this.stageController.activeScene;
  }

  get scenes(): ReadonlyArray<MountedSceneSummary> {
    return this.stageController ? this.stageController.scenes : [];
  }

  get sessions(): ReadonlyArray<MountedSessionSummary> {
    return this.stageController ? this.stageController.sessions : [];
  }

  getSession(name: string): MountedSessionSummary | undefined {
    return this.stageController?.getSession(name);
  }

  get activeStepIndex(): number {
    if (!this.stageController) {
      throw new Error("Stage is locked until Preflight succeeds.");
    }
    return this.stageController.activeStepIndex;
  }

  get activeStep(): StageStepSummary {
    if (!this.stageController) {
      throw new Error("Stage is locked until Preflight succeeds.");
    }
    return this.stageController.activeStep;
  }

  get steps(): ReadonlyArray<StageStepSummary> {
    return this.stageController ? this.stageController.steps : [];
  }

  get bookmarks(): ReadonlyArray<BookmarkSummary> {
    return this.stageController ? this.stageController.bookmarks : [];
  }

  get canUndo(): boolean {
    return this.stageController ? this.stageController.canUndo : false;
  }

  get transitionsSuppressed(): boolean {
    return this.stageController ? this.stageController.transitionsSuppressed : false;
  }

  getStageLayout(): StageLayoutMetrics {
    if (this.stageController) {
      return this.stageController.getStageLayout();
    }
    return computeStageLayout(this.deckBundle.stage, this.currentViewport);
  }

  resizeViewport(width: number, height: number): void {
    this.currentViewport = { width, height };
    this.gateView?.resizeViewport(width, height);
    this.stageController?.resizeViewport(width, height);
  }

  stepForward(): boolean {
    return this.stageController ? this.stageController.stepForward() : false;
  }

  stepBack(): boolean {
    return this.stageController ? this.stageController.stepBack() : false;
  }

  forceStepForward(): boolean {
    return this.stageController ? this.stageController.forceStepForward() : false;
  }

  forceStepBack(): boolean {
    return this.stageController ? this.stageController.forceStepBack() : false;
  }

  openPalette(): void {
    this.stageController?.openPalette();
  }

  closePalette(): void {
    this.stageController?.closePalette();
  }

  togglePalette(): boolean {
    return this.stageController ? this.stageController.togglePalette() : false;
  }

  executeKeyAction(action: KeybindingAction): boolean {
    return this.stageController ? this.stageController.executeKeyAction(action) : false;
  }

  nextBookmark(): boolean {
    return this.stageController ? this.stageController.nextBookmark() : false;
  }

  prevBookmark(): boolean {
    return this.stageController ? this.stageController.prevBookmark() : false;
  }

  jumpToBookmark(bookmarkName: string): boolean {
    return this.stageController ? this.stageController.jumpToBookmark(bookmarkName) : false;
  }

  jumpToScene(sceneIdOrIndex: string | number): boolean {
    return this.stageController ? this.stageController.jumpToScene(sceneIdOrIndex) : false;
  }

  undo(): boolean {
    return this.stageController ? this.stageController.undo() : false;
  }

  pressKey(keyOrInit: string | KeyboardEventInit): boolean {
    if (!this.stageController) {
      return false;
    }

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

    const win = this.hostContainer.ownerDocument.defaultView as
      | (Window & { happyDOM?: { waitUntilComplete(): Promise<void> } })
      | null;
    if (this.stageController && win?.happyDOM) {
      try {
        await win.happyDOM.waitUntilComplete();
      } catch {
        // Ignore any in-flight HappyDOM frame errors during shutdown
      }
    }

    this.gateView?.destroy();
    this.gateView = null;
    this.stageController?.destroy();
    this.stageController = null;
    this.ownedContainer?.remove();
    await this.preflightController.close();
  }
}

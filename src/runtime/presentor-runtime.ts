import type { LaunchMode } from "../cli-args.js";
import { createDeckWatcher, type DeckWatcher } from "../dev/deck-watcher.js";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import { mountPreflightGateView, type PreflightGateView } from "../preflight/preflight-gate-view.js";
import {
  createPreflightController,
  type PreflightController,
} from "../preflight/preflight-runner.js";
import {
  computeStageLayout,
  mountStage,
  toDevAuthoringError,
  type MountedStageController,
} from "../stage/mount-stage.js";
import type {
  BookmarkSummary,
  DevAuthoringError,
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
  mode?: LaunchMode;
  skipPreflight?: boolean;
  awaitPreflight?: boolean;
  preflightTimeoutMs?: number;
  preflightIntervalMs?: number;
  onPreflightUpdate?: (state: PreflightStateSnapshot) => void;
  onDevError?: (error: DevAuthoringError | null) => void;
}

export interface DeckSummary {
  readonly title?: string;
  readonly directory: string;
  readonly stage: StageDimensions;
  readonly sceneCount: number;
  readonly sessions: Readonly<Record<string, SessionDefinition>>;
  readonly preflight?: PreflightDefinition;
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
  private deckBundle: LoadedDeckBundle;
  private readonly hostContainer: HTMLElement;
  private readonly ownedContainer: HTMLElement | null;
  private readonly launchMode: LaunchMode;
  private readonly preflightController: PreflightController;
  private readonly runtimeOptions: PresentorRuntimeOptions;
  private deckWatcher: DeckWatcher | null = null;
  private pendingDevError: DevAuthoringError | null = null;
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
    options: PresentorRuntimeOptions,
    skipPreflight = false,
  ) {
    this.deckBundle = deckBundle;
    this.hostContainer = hostContainer;
    this.ownedContainer = ownedContainer;
    this.currentViewport = { ...viewport };
    this.launchMode = launchMode;
    this.runtimeOptions = options;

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
        onSkip:
          this.launchMode === "dev"
            ? () => {
                void this.skipPreflight();
              }
            : undefined,
      });
    }
  }

  static async open(
    deckDir: string,
    options: PresentorRuntimeOptions = {},
  ): Promise<PresentorRuntime> {
    const deckBundle = await loadDeckFromDirectory(deckDir);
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
      options,
      skipPreflight,
    );

    const bootPromise = runtime.startInitialPreflightAndUnlock();
    if (awaitPreflight) {
      await bootPromise;
    }

    if (mode === "dev" && !runtime.closed) {
      runtime.startDevWatcher();
    }

    return runtime;
  }

  private startDevWatcher(): void {
    if (this.deckWatcher || this.closed || this.launchMode !== "dev") {
      return;
    }
    this.deckWatcher = createDeckWatcher({
      deckDir: this.deckBundle.directory,
      initialWatchedFiles: this.deckBundle.watchedFiles,
      onReload: async (nextBundle) => {
        if (this.closed) {
          return;
        }
        this.deckBundle = nextBundle;
        this.preflightController.updateDeck(nextBundle);
        this.pendingDevError = null;
        if (this.stageController) {
          await this.stageController.updateDeck(nextBundle);
        }
      },
      onError: (err) => {
        if (this.closed) {
          return;
        }
        const maybeErrno = err as NodeJS.ErrnoException | undefined;
        const devErr = toDevAuthoringError(err, maybeErrno?.path);
        if (this.stageController) {
          this.stageController.setDevError(devErr);
        } else {
          this.pendingDevError = devErr;
          this.runtimeOptions.onDevError?.(devErr);
        }
      },
    });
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
            devMode: this.launchMode === "dev",
            onDevError: (err) => {
              this.runtimeOptions.onDevError?.(err);
            },
          });
          if (this.pendingDevError) {
            this.stageController.setDevError(this.pendingDevError);
            this.pendingDevError = null;
          }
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

  async skipPreflight(): Promise<PreflightStateSnapshot> {
    if (this.launchMode !== "dev") {
      throw new Error("Preflight is mandatory in present mode and cannot be skipped.");
    }
    if (this.closed) {
      return this.preflightController.getSnapshot();
    }
    const snapshot = await this.preflightController.skip();
    await this.ensureStageMounted();
    return snapshot;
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
        onSkip:
          this.launchMode === "dev"
            ? () => {
                void this.skipPreflight();
              }
            : undefined,
      });
    }
    const snapshot = await this.preflightController.retry();
    if (snapshot.status === "passed" || snapshot.status === "skipped") {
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

  get devError(): DevAuthoringError | null {
    if (this.stageController) {
      return this.stageController.devError;
    }
    return this.pendingDevError ? { ...this.pendingDevError } : null;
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

  pressKey(keyOrInit: string | KeyboardEventInit): void {
    if (!this.stageController) {
      return;
    }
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

    if (this.deckWatcher) {
      const watcher = this.deckWatcher;
      this.deckWatcher = null;
      await watcher.close();
    }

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

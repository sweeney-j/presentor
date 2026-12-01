import type { LaunchMode } from "../cli-args.js";
import { createDeckWatcher, type DeckWatcher } from "../dev/deck-watcher.js";
import {
  applyKeybindingUpdate,
  createDefaultKeybindingsConfig,
  isGlobalKeyAction,
  matchGlobalKeybinding,
  parseKeyChordInit,
  resolveKeybindings,
  type GlobalKeyAction,
  type KeybindingAction,
  type KeybindingUpdate,
  type RawKeyChordSpec,
  type RawKeybindingsConfig,
  type ResolvedKeybindings,
  type StageKeyAction,
} from "../keybindings/keybindings.js";
import {
  loadKeybindingsFile,
  resolveDefaultKeybindingsPath,
  saveKeybindingsFile,
} from "../keybindings/load-keybindings-file.js";
import type { PaletteViewMode } from "../palette/command-palette.js";
import { loadDeckFromDirectory } from "../manifest/load-deck.js";
import {
  mountPreflightGateView,
  type PreflightGateView,
} from "../preflight/preflight-gate-view.js";
import {
  buildPresenterStateSnapshot,
  executePresenterActionOnStage,
  mountPresenterView,
  type MountedPresenterView,
  type PresenterAction,
} from "../presenter/presenter-view.js";
import {
  createPreflightController,
  type PreflightController,
} from "../preflight/preflight-runner.js";
import {
  computeStageLayout,
  mountStage,
  syncStageSessionHealthFromPreflight,
  toDevAuthoringError,
  type MountedStageController,
  type SessionHostAdapter,
} from "../stage/mount-stage.js";
import {
  mountStageShell,
  type MountedStageShell,
  type StageShellWindowControls,
} from "../stage/stage-shell.js";
import type {
  BookmarkSummary,
  DevAuthoringError,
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
  windowViewport?: StageDimensions;
  platform?: NodeJS.Platform;
  windowControls?: StageShellWindowControls;
  container?: HTMLElement;
  presenterContainer?: HTMLElement;
  keybindingsPath?: string;
  keybindings?: RawKeybindingsConfig;
  mode?: LaunchMode;
  windowed?: boolean;
  skipPreflight?: boolean;
  awaitPreflight?: boolean;
  preflightTimeoutMs?: number;
  preflightIntervalMs?: number;
  onPreflightUpdate?: (state: PreflightStateSnapshot) => void;
  onDevError?: (error: DevAuthoringError | null) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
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

interface HappyDomNavigationSettings {
  beforeContentCallback: ((targetWindow: Window & typeof globalThis) => void) | null;
}

interface HappyDomApiLike {
  settings: {
    navigation: HappyDomNavigationSettings;
  };
}

function createHappyDomSessionHostAdapter(
  hostWindow: (Window & typeof globalThis) | null,
): SessionHostAdapter | undefined {
  const happyDomApi = (hostWindow as unknown as { happyDOM?: HappyDomApiLike } | null)
    ?.happyDOM;
  if (!hostWindow || !happyDomApi?.settings?.navigation) {
    return undefined;
  }

  const navSettings = happyDomApi.settings.navigation;
  const previousCallback = navSettings.beforeContentCallback;
  const frameElementBySession = new Map<string, HTMLIFrameElement>();
  const targetWindowBySession = new Map<string, Window & typeof globalThis>();
  const navigationListeners = new Set<(sessionName: string, url: string) => void>();
  const instrumentedWindows = new WeakSet<Window>();

  function emitNavigation(sessionName: string, url: string): void {
    for (const listener of navigationListeners) {
      listener(sessionName, url);
    }
  }

  function matchSessionForTargetWindow(
    targetWindow: Window & typeof globalThis,
  ): string | undefined {
    const probeToken = {};
    let matchedSession: string | undefined;
    Object.defineProperty(targetWindow, "opener", {
      value: probeToken,
      configurable: true,
    });
    try {
      for (const [sessionName, frameEl] of frameElementBySession.entries()) {
        if (frameEl.contentWindow?.opener === probeToken) {
          matchedSession = sessionName;
          break;
        }
      }
    } finally {
      delete (targetWindow as { opener?: unknown }).opener;
    }
    if (matchedSession !== undefined) {
      return matchedSession;
    }

    for (const [sessionName, prevWin] of targetWindowBySession.entries()) {
      if (prevWin.closed) {
        return sessionName;
      }
    }
    return undefined;
  }

  function instrumentTargetWindowHistory(
    sessionName: string,
    targetWindow: Window & typeof globalThis,
  ): void {
    if (instrumentedWindows.has(targetWindow)) {
      return;
    }
    instrumentedWindows.add(targetWindow);

    const origPushState = targetWindow.history.pushState.bind(targetWindow.history);
    targetWindow.history.pushState = (...args: Parameters<History["pushState"]>): void => {
      origPushState(...args);
      emitNavigation(sessionName, targetWindow.location.href);
    };

    const origReplaceState = targetWindow.history.replaceState.bind(targetWindow.history);
    targetWindow.history.replaceState = (
      ...args: Parameters<History["replaceState"]>
    ): void => {
      origReplaceState(...args);
      emitNavigation(sessionName, targetWindow.location.href);
    };

    targetWindow.addEventListener("popstate", () => {
      emitNavigation(sessionName, targetWindow.location.href);
    });
    targetWindow.addEventListener("hashchange", () => {
      emitNavigation(sessionName, targetWindow.location.href);
    });
  }

  const ourCallback = (targetWindow: Window & typeof globalThis): void => {
    previousCallback?.(targetWindow);
    const sessionName = matchSessionForTargetWindow(targetWindow);
    if (!sessionName) {
      return;
    }
    targetWindowBySession.set(sessionName, targetWindow);
    instrumentTargetWindowHistory(sessionName, targetWindow);
    emitNavigation(sessionName, targetWindow.location.href);
  };

  navSettings.beforeContentCallback = ourCallback;

  return {
    registerFrame(sessionName: string, frameElement: HTMLIFrameElement): void {
      frameElementBySession.set(sessionName, frameElement);
    },
    postBridgeMessage(
      sessionName: string,
      _frameElement: HTMLIFrameElement,
      envelope,
    ): boolean {
      const targetWin = targetWindowBySession.get(sessionName);
      if (!targetWin || targetWin.closed) {
        return false;
      }
      targetWin.postMessage(envelope, "*");
      return true;
    },
    dispatchCustomEvent(
      sessionName: string,
      _frameElement: HTMLIFrameElement,
      event: string,
      payload: unknown,
    ): boolean {
      const targetWin = targetWindowBySession.get(sessionName);
      if (!targetWin || targetWin.closed) {
        return false;
      }
      let clonedPayload = payload;
      try {
        clonedPayload = structuredClone(payload);
      } catch {
        // Keep original reference if payload is not structured-cloneable
      }
      const ev = new targetWin.CustomEvent("presentor:message", {
        detail: { event, payload: clonedPayload },
      });
      targetWin.dispatchEvent(ev);
      return true;
    },
    navigateFrame(
      _sessionName: string,
      frameElement: HTMLIFrameElement,
      url: string,
    ): boolean {
      if (frameElement.getAttribute("src") === url) {
        frameElement.setAttribute("src", "");
      }
      frameElement.setAttribute("src", url);
      return true;
    },
    getFrameUrl(sessionName: string): string | null {
      const targetWin = targetWindowBySession.get(sessionName);
      if (!targetWin || targetWin.closed) {
        return null;
      }
      return targetWin.location.href;
    },
    onSessionDidNavigate(
      listener: (sessionName: string, url: string) => void,
    ): () => void {
      navigationListeners.add(listener);
      return () => {
        navigationListeners.delete(listener);
      };
    },
    dispose(): void {
      if (navSettings.beforeContentCallback === ourCallback) {
        navSettings.beforeContentCallback = previousCallback;
      }
      navigationListeners.clear();
      frameElementBySession.clear();
      targetWindowBySession.clear();
    },
  };
}

export class PresentorRuntime {
  private deckBundle: LoadedDeckBundle;
  private readonly hostContainer: HTMLElement;
  private readonly ownedContainer: HTMLElement | null;
  private readonly launchMode: LaunchMode;
  private readonly keybindingsPath: string;
  private readonly optionKeybindings: RawKeybindingsConfig | undefined;
  private userKeybindings: RawKeybindingsConfig | undefined;
  private resolvedKeybindings: ResolvedKeybindings;
  private readonly preflightController: PreflightController;
  private readonly runtimeOptions: PresentorRuntimeOptions;
  private deckWatcher: DeckWatcher | null = null;
  private pendingDevError: DevAuthoringError | null = null;
  private currentViewport: StageDimensions;
  private currentWindowViewport: StageDimensions | null;
  private readonly shell: MountedStageShell;
  private stageController: MountedStageController | null = null;
  private gateView: PreflightGateView | null = null;
  private unlockTask: Promise<void> | null = null;
  private readonly customPresenterContainer: HTMLElement | undefined;
  private ownedPresenterContainer: HTMLElement | null = null;
  private mountedPresenterView: MountedPresenterView | null = null;
  private isPresenterViewOpen = false;
  private readonly isWindowedLaunch: boolean;
  private isFullscreen = false;
  private autoEnteredFullscreenOnUnlock = false;
  private closed = false;

  private constructor(
    deckBundle: LoadedDeckBundle,
    hostContainer: HTMLElement,
    ownedContainer: HTMLElement | null,
    viewport: StageDimensions,
    launchMode: LaunchMode,
    keybindingsPath: string,
    userKeybindings: RawKeybindingsConfig | undefined,
    resolvedKeybindings: ResolvedKeybindings,
    options: PresentorRuntimeOptions,
    skipPreflight = false,
  ) {
    this.deckBundle = deckBundle;
    this.hostContainer = hostContainer;
    this.ownedContainer = ownedContainer;
    this.launchMode = launchMode;
    this.keybindingsPath = keybindingsPath;
    this.userKeybindings = userKeybindings;
    this.optionKeybindings = options.keybindings;
    this.resolvedKeybindings = resolvedKeybindings;
    this.runtimeOptions = options;
    this.customPresenterContainer = options.presenterContainer;
    this.isWindowedLaunch = Boolean(options.windowed);
    this.shell = mountStageShell({
      hostContainer: this.hostContainer,
      title: deckBundle.title,
      fullscreen: this.isFullscreen,
      stageLocked: true,
      platform: options.platform,
      windowControls: options.windowControls,
      onToggleSettings: () => {
        this.toggleSettings();
      },
    });
    if (options.windowViewport) {
      this.currentWindowViewport = { ...options.windowViewport };
      this.currentViewport = this.shell.computeContentViewport(
        this.currentWindowViewport.width,
        this.currentWindowViewport.height,
      );
    } else {
      this.currentWindowViewport = null;
      this.currentViewport = { ...viewport };
    }

    this.preflightController = createPreflightController(deckBundle, {
      skip: skipPreflight,
      timeoutMs: options.preflightTimeoutMs,
      intervalMs: options.preflightIntervalMs,
      onUpdate: (snapshot) => {
        this.gateView?.update(snapshot);
        if (this.stageController) {
          syncStageSessionHealthFromPreflight(this.stageController, snapshot);
        }
        options.onPreflightUpdate?.(snapshot);
      },
    });

    if (!skipPreflight) {
      this.gateView = mountPreflightGateView({
        hostContainer: this.shell.contentElement,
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
    const keybindingsPath = options.keybindingsPath ?? resolveDefaultKeybindingsPath();
    const [deckBundle, userKeybindings] = await Promise.all([
      loadDeckFromDirectory(deckDir),
      loadKeybindingsFile(keybindingsPath),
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
      keybindingsPath,
      userKeybindings,
      resolvedKeybindings,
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

  private computeResolvedKeybindings(): ResolvedKeybindings {
    return resolveKeybindings(
      this.userKeybindings,
      this.deckBundle.keybindings,
      this.optionKeybindings,
    );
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
        this.shell.setTitle(nextBundle.title);
        this.resolvedKeybindings = this.computeResolvedKeybindings();
        this.preflightController.updateDeck(nextBundle);
        this.pendingDevError = null;
        if (this.stageController) {
          this.stageController.setKeybindings(this.resolvedKeybindings);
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
          let enteredFullscreenOnUnlock = false;
          if (
            !this.autoEnteredFullscreenOnUnlock &&
            this.launchMode === "present" &&
            !this.isWindowedLaunch
          ) {
            this.autoEnteredFullscreenOnUnlock = true;
            if (!this.isFullscreen) {
              this.isFullscreen = true;
              enteredFullscreenOnUnlock = true;
            }
          }
          this.shell.setFullscreen(this.isFullscreen);
          if (this.currentWindowViewport) {
            this.currentViewport = this.shell.computeContentViewport(
              this.currentWindowViewport.width,
              this.currentWindowViewport.height,
            );
          }

          const hostWindow =
            (this.hostContainer.ownerDocument.defaultView as
              | (Window & typeof globalThis)
              | null) ?? null;
          const sessionHostAdapter = createHappyDomSessionHostAdapter(hostWindow);
          this.stageController = await mountStage(this.deckBundle, {
            hostContainer: this.shell.contentElement,
            viewport: this.currentViewport,
            devMode: this.launchMode === "dev",
            onDevError: (err) => {
              this.runtimeOptions.onDevError?.(err);
            },
            keybindings: this.resolvedKeybindings,
            sessionHostAdapter,
            presenterViewOpen: this.isPresenterViewOpen,
            fullscreen: this.isFullscreen,
            onRunPreflight:
              this.launchMode === "dev"
                ? () => this.runPreflight()
                : undefined,
            onTogglePresenterView: () => {
              this.togglePresenterView();
            },
            onToggleFullscreen: () => this.applyFullscreen(!this.isFullscreen),
            onSetFullscreen: (fullscreen) => this.applyFullscreen(fullscreen),
            onUpdateKeybinding: async (update) => {
              await this.updateKeybinding(update);
            },
            onResetKeybindings: async () => {
              await this.resetKeybindings();
            },
            onStateChange: () => {
              this.shell.setSettingsOpen(Boolean(this.stageController?.settingsOpen));
              this.syncPresenterViewState();
            },
          });
          this.shell.setStageLocked(false);
          syncStageSessionHealthFromPreflight(
            this.stageController,
            this.preflightController.getSnapshot(),
          );
          if (this.pendingDevError) {
            this.stageController.setDevError(this.pendingDevError);
            this.pendingDevError = null;
          }
          if (this.isPresenterViewOpen) {
            this.ensurePresenterViewMounted();
          }
          if (enteredFullscreenOnUnlock) {
            this.runtimeOptions.onFullscreenChange?.(true);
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
        hostContainer: this.shell.contentElement,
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
      keybindings: this.deckBundle.keybindings,
    };
  }

  get shellElement(): HTMLElement {
    return this.shell.shellElement;
  }

  get headerBarElement(): HTMLElement {
    return this.shell.headerBarElement;
  }

  get viewportElement(): HTMLElement {
    if (this.stageController) {
      return this.stageController.viewportElement;
    }
    if (this.gateView) {
      return this.gateView.viewportElement;
    }
    return this.shell.contentElement;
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

  get paletteElement(): HTMLElement | null {
    return this.stageController ? this.stageController.paletteElement : null;
  }

  get settingsOpen(): boolean {
    return this.stageController ? this.stageController.settingsOpen : false;
  }

  get settingsElement(): HTMLElement | null {
    return this.stageController ? this.stageController.settingsElement : null;
  }

  get settingsButtonElement(): HTMLButtonElement {
    return this.shell.settingsButtonElement;
  }

  get presenterViewOpen(): boolean {
    return this.isPresenterViewOpen;
  }

  get presenterView(): MountedPresenterView | null {
    return this.mountedPresenterView;
  }

  get windowed(): boolean {
    return this.isWindowedLaunch;
  }

  get fullscreen(): boolean {
    return this.isFullscreen;
  }

  private applyFullscreen(target: boolean): boolean {
    if (this.closed || !this.stageController) {
      return false;
    }
    const next = Boolean(target);
    const changed = this.isFullscreen !== next;
    this.isFullscreen = next;
    this.shell.setFullscreen(next);
    if (this.currentWindowViewport) {
      const contentViewport = this.shell.computeContentViewport(
        this.currentWindowViewport.width,
        this.currentWindowViewport.height,
      );
      this.currentViewport = contentViewport;
      this.stageController.resizeViewport(contentViewport.width, contentViewport.height);
    }
    this.stageController.syncFullscreenState(next);
    if (changed) {
      this.runtimeOptions.onFullscreenChange?.(next);
    }
    return this.isFullscreen;
  }

  setFullscreen(fullscreen: boolean): boolean {
    return this.applyFullscreen(fullscreen);
  }

  enterFullscreen(): boolean {
    return this.applyFullscreen(true);
  }

  exitFullscreen(): boolean {
    return this.applyFullscreen(false);
  }

  toggleFullscreen(): boolean {
    if (!this.stageController) {
      return false;
    }
    return this.applyFullscreen(!this.isFullscreen);
  }

  private syncPresenterViewState(): void {
    if (!this.mountedPresenterView || !this.stageController) {
      return;
    }
    this.mountedPresenterView.update(
      buildPresenterStateSnapshot(this.deckBundle.title, this.stageController),
    );
  }

  private ensurePresenterViewMounted(): void {
    if (this.closed || !this.stageController || this.mountedPresenterView) {
      return;
    }
    const doc = this.hostContainer.ownerDocument;
    let targetContainer = this.customPresenterContainer;
    if (!targetContainer) {
      this.ownedPresenterContainer = doc.createElement("div");
      this.ownedPresenterContainer.setAttribute("data-presentor-presenter-window-root", "");
      doc.body.appendChild(this.ownedPresenterContainer);
      targetContainer = this.ownedPresenterContainer;
    }

    this.mountedPresenterView = mountPresenterView({
      hostContainer: targetContainer,
      initialState: buildPresenterStateSnapshot(this.deckBundle.title, this.stageController),
      onAction: (action: PresenterAction) => {
        if (this.stageController) {
          executePresenterActionOnStage(this.stageController, action);
        }
      },
    });
  }

  openPresenterView(): MountedPresenterView | null {
    if (this.closed) {
      return null;
    }
    this.isPresenterViewOpen = true;
    this.stageController?.setPresenterViewOpen(true);
    this.ensurePresenterViewMounted();
    return this.mountedPresenterView;
  }

  closePresenterView(): void {
    this.isPresenterViewOpen = false;
    this.mountedPresenterView?.destroy();
    this.mountedPresenterView = null;
    this.ownedPresenterContainer?.remove();
    this.ownedPresenterContainer = null;
    this.stageController?.setPresenterViewOpen(false);
  }

  togglePresenterView(): boolean {
    if (this.isPresenterViewOpen) {
      this.closePresenterView();
    } else {
      this.openPresenterView();
    }
    return this.isPresenterViewOpen;
  }

  updateKeybinding(update: KeybindingUpdate): Promise<ResolvedKeybindings>;
  updateKeybinding(
    tier: "global",
    action: GlobalKeyAction,
    chords: RawKeyChordSpec,
  ): Promise<ResolvedKeybindings>;
  updateKeybinding(
    tier: "stage",
    action: StageKeyAction,
    chords: RawKeyChordSpec,
  ): Promise<ResolvedKeybindings>;
  async updateKeybinding(
    updateOrTier: KeybindingUpdate | "global" | "stage",
    action?: KeybindingAction,
    chords?: RawKeyChordSpec,
  ): Promise<ResolvedKeybindings> {
    let update: KeybindingUpdate;
    if (typeof updateOrTier === "object") {
      update = updateOrTier;
    } else if (!action) {
      throw new Error("Keybinding action is required.");
    } else if (updateOrTier === "global" && isGlobalKeyAction(action)) {
      update = { tier: "global", action, chords: chords ?? [] };
    } else if (updateOrTier === "stage" && !isGlobalKeyAction(action)) {
      update = { tier: "stage", action, chords: chords ?? [] };
    } else {
      throw new Error(`Invalid keybinding action "${action}" for tier "${updateOrTier}".`);
    }

    const persistedUserConfig = applyKeybindingUpdate(this.userKeybindings, update);
    this.userKeybindings = persistedUserConfig;
    await saveKeybindingsFile(persistedUserConfig, this.keybindingsPath);

    this.resolvedKeybindings = this.computeResolvedKeybindings();
    this.stageController?.setKeybindings(this.resolvedKeybindings);
    return this.resolvedKeybindings;
  }

  async resetKeybindings(): Promise<ResolvedKeybindings> {
    const persistedDefaults = createDefaultKeybindingsConfig();
    this.userKeybindings = persistedDefaults;
    await saveKeybindingsFile(persistedDefaults, this.keybindingsPath);

    this.resolvedKeybindings = this.computeResolvedKeybindings();
    this.stageController?.setKeybindings(this.resolvedKeybindings);
    return this.resolvedKeybindings;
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

  resetSession(name: string): void {
    if (!this.stageController) {
      throw new Error("Stage is locked until Preflight succeeds.");
    }
    this.stageController.resetSession(name);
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

  resizeWindow(width: number, height: number): void {
    this.currentWindowViewport = { width, height };
    const contentViewport = this.shell.computeContentViewport(width, height);
    this.resizeViewport(contentViewport.width, contentViewport.height);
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

  openPalette(initialMode?: PaletteViewMode): void {
    this.stageController?.openPalette(initialMode);
  }

  closePalette(): void {
    this.stageController?.closePalette();
  }

  togglePalette(): boolean {
    return this.stageController ? this.stageController.togglePalette() : false;
  }

  openSettings(): void {
    this.stageController?.openSettings();
  }

  closeSettings(): void {
    this.stageController?.closeSettings();
  }

  toggleSettings(): boolean {
    return this.stageController ? this.stageController.toggleSettings() : false;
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

    const doc = this.viewportElement.ownerDocument;
    const win = doc.defaultView ?? window;
    const init: KeyboardEventInit =
      typeof keyOrInit === "string"
        ? parseKeyChordInit(keyOrInit)
        : { bubbles: true, cancelable: true, ...keyOrInit };

    // 0. While the Presenter Command Palette or standalone Settings modal is open, all keys route strictly to the modal UI
    if (this.paletteOpen || this.settingsOpen) {
      const activeEl = doc.activeElement;
      const modalEl = this.paletteElement ?? this.settingsElement;
      const target: EventTarget =
        activeEl && modalEl && modalEl.contains(activeEl) ? activeEl : win;
      const event = new win.KeyboardEvent("keydown", init);
      target.dispatchEvent(event);
      return event.defaultPrevented;
    }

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

    this.closePresenterView();
    this.gateView?.destroy();
    this.gateView = null;
    this.stageController?.destroy();
    this.stageController = null;
    this.shell.destroy();
    this.ownedContainer?.remove();
    await this.preflightController.close();
  }
}

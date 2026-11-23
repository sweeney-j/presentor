import type { ResolvedKeybindings } from "../keybindings/keybindings.js";
import type { MountedStageController } from "../stage/mount-stage.js";
import type {
  BookmarkSummary,
  FocusState,
  MountedSceneSummary,
  StageDimensions,
  StageStepSummary,
} from "../stage/types.js";

const PRESENTER_VIEW_CSS = `
.presentor-pv-root {
  width: 100%;
  height: 100%;
  min-height: 100vh;
  box-sizing: border-box;
  background: #090d16;
  color: #f8fafc;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  overflow-y: auto;
  user-select: text;
}

.presentor-pv-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 14px 18px;
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 12px;
}

.presentor-pv-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.presentor-pv-deck-title {
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}

.presentor-pv-progress {
  font-size: 12px;
  color: #94a3b8;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.presentor-pv-timer-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.presentor-pv-timer-display {
  font-size: 24px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #38bdf8;
  min-width: 78px;
  text-align: center;
}

.presentor-pv-nav-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.presentor-pv-btn {
  appearance: none;
  padding: 7px 12px;
  border-radius: 8px;
  border: 1px solid #334155;
  background: #1e293b;
  color: #f1f5f9;
  font-size: 13px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
}

.presentor-pv-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.presentor-pv-btn[data-variant="primary"] {
  background: #0284c7;
  border-color: #38bdf8;
  color: #ffffff;
}

.presentor-pv-btn[data-variant="danger"] {
  background: #7f1d1d;
  border-color: #f87171;
  color: #fecaca;
}

.presentor-pv-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 16px;
  flex: 1;
}

.presentor-pv-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.presentor-pv-card {
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 12px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.presentor-pv-card-heading {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #94a3b8;
}

.presentor-pv-notes {
  font-size: 18px;
  line-height: 1.6;
  color: #f1f5f9;
  white-space: pre-wrap;
  min-height: 140px;
}

.presentor-pv-notes[data-has-notes="false"] {
  color: #64748b;
  font-style: italic;
  font-size: 14px;
}

.presentor-pv-step-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #020617;
  border: 1px solid #1e293b;
}

.presentor-pv-step-title {
  font-size: 15px;
  font-weight: 700;
  color: #f8fafc;
}

.presentor-pv-step-meta {
  font-size: 12px;
  color: #94a3b8;
}

.presentor-pv-bookmarks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.presentor-pv-bookmark-btn {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid #334155;
  background: #020617;
  color: #e2e8f0;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.presentor-pv-bookmark-btn[data-active="true"] {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}

.presentor-pv-focus-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #020617;
  border: 1px solid #1e293b;
}

.presentor-pv-focus-banner[data-session-focused="true"] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.22);
}

.presentor-pv-session-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.presentor-pv-session-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 8px;
  background: #020617;
  border: 1px solid #1e293b;
}

.presentor-pv-session-card[data-drifted="true"],
.presentor-pv-session-card[data-healthy="false"] {
  border-color: #f87171;
  background: rgba(127, 29, 29, 0.28);
}

.presentor-pv-session-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.presentor-pv-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.presentor-pv-pill {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  background: #1e293b;
  color: #cbd5e1;
}

.presentor-pv-pill[data-tone="focused"] {
  background: #0369a1;
  color: #e0f2fe;
}

.presentor-pv-pill[data-tone="healthy"] {
  background: rgba(6, 95, 70, 0.55);
  color: #a7f3d0;
}

.presentor-pv-pill[data-tone="drifted"],
.presentor-pv-pill[data-tone="unhealthy"] {
  background: #991b1b;
  color: #fecaca;
}

.presentor-pv-session-url {
  font-size: 11px;
  color: #94a3b8;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  word-break: break-all;
}

.presentor-pv-session-error {
  font-size: 11px;
  color: #fecaca;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  word-break: break-word;
}
`;

export interface PresenterSessionStatus {
  readonly name: string;
  readonly url: string;
  readonly scriptedUrl: string;
  readonly drifted: boolean;
  readonly healthy: boolean;
  readonly healthError?: string;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly viewport: StageDimensions;
}

export interface PresenterStepInfo {
  readonly index: number;
  readonly totalSteps: number;
  readonly sceneId: string;
  readonly sceneIndex: number;
  readonly totalScenes: number;
  readonly sceneTitle?: string;
  readonly sceneStepIndex: number;
  readonly sceneStepCount: number;
  readonly title: string;
  readonly rawTitle?: string;
  readonly bookmark?: string;
  readonly notes: string;
}

export interface PresenterTimerSnapshot {
  readonly running: boolean;
  readonly elapsedMs: number;
  readonly formatted: string;
}

export interface PresenterStateSnapshot {
  readonly deckTitle?: string;
  readonly focus: FocusState;
  readonly canUndo: boolean;
  readonly currentStep: PresenterStepInfo;
  readonly nextStep: PresenterStepInfo | null;
  readonly bookmarks: ReadonlyArray<BookmarkSummary>;
  readonly sessions: ReadonlyArray<PresenterSessionStatus>;
  readonly keybindings: ResolvedKeybindings;
}

export type PresenterAction =
  | { readonly type: "stepForward" }
  | { readonly type: "stepBack" }
  | { readonly type: "undo" }
  | { readonly type: "jumpToBookmark"; readonly bookmarkName: string }
  | { readonly type: "jumpToScene"; readonly sceneIndex: number }
  | { readonly type: "disengageSession" }
  | { readonly type: "resetSession"; readonly sessionName: string }
  | { readonly type: "openPalette" };

function resolvePresenterStepTitle(
  step: StageStepSummary,
  scene: MountedSceneSummary | undefined,
): string {
  if (step.title && step.title.trim().length > 0) {
    return step.title.trim();
  }
  if (step.sceneStepIndex === 0) {
    return scene?.title ?? step.bookmark ?? step.sceneId;
  }
  if (step.bookmark && step.bookmark.trim().length > 0) {
    return step.bookmark.trim();
  }
  const baseScene = scene?.title ?? step.sceneId;
  return `${baseScene} — Step ${step.sceneStepIndex}`;
}

function toPresenterStepInfo(
  step: StageStepSummary,
  scenes: ReadonlyArray<MountedSceneSummary>,
  totalSteps: number,
): PresenterStepInfo {
  const scene = scenes[step.sceneIndex];
  return {
    index: step.index,
    totalSteps,
    sceneId: step.sceneId,
    sceneIndex: step.sceneIndex,
    totalScenes: scenes.length,
    sceneTitle: scene?.title,
    sceneStepIndex: step.sceneStepIndex,
    sceneStepCount: scene?.stepCount ?? 0,
    title: resolvePresenterStepTitle(step, scene),
    rawTitle: step.title,
    bookmark: step.bookmark,
    notes: step.notes ?? "",
  };
}

export function buildPresenterStateSnapshot(
  deckTitle: string | undefined,
  stage: MountedStageController,
): PresenterStateSnapshot {
  const scenes = stage.scenes;
  const steps = stage.steps;
  const activeIdx = stage.activeStepIndex;
  const currentRaw =
    steps[activeIdx] ?? {
      index: 0,
      sceneId: scenes[0]?.id ?? "scene-1",
      sceneIndex: 0,
      sceneStepIndex: 0,
    };
  const nextRaw = activeIdx + 1 < steps.length ? steps[activeIdx + 1]! : null;

  return {
    deckTitle,
    focus: stage.focus,
    canUndo: stage.canUndo,
    currentStep: toPresenterStepInfo(currentRaw, scenes, steps.length),
    nextStep: nextRaw ? toPresenterStepInfo(nextRaw, scenes, steps.length) : null,
    bookmarks: stage.bookmarks,
    sessions: stage.sessions.map((s) => ({
      name: s.name,
      url: s.url,
      scriptedUrl: s.scriptedUrl,
      drifted: s.drifted,
      healthy: s.healthy,
      ...(s.healthError !== undefined ? { healthError: s.healthError } : {}),
      visible: s.visible,
      focused: s.focused,
      viewport: { ...s.viewport },
    })),
    keybindings: stage.keybindings,
  };
}

export function executePresenterActionOnStage(
  stage: MountedStageController,
  action: PresenterAction,
): boolean {
  switch (action.type) {
    case "stepForward":
      return stage.stepForward();
    case "stepBack":
      return stage.stepBack();
    case "undo":
      return stage.undo();
    case "jumpToBookmark":
      return stage.jumpToBookmark(action.bookmarkName);
    case "jumpToScene":
      return stage.jumpToScene(action.sceneIndex);
    case "disengageSession":
      return stage.disengageSession();
    case "resetSession":
      stage.resetSession(action.sessionName);
      return true;
    case "openPalette":
      stage.openPalette();
      return true;
  }
}

export function formatElapsedTimer(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${String(hours).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

export interface MountPresenterViewOptions {
  hostContainer: HTMLElement;
  initialState: PresenterStateSnapshot;
  onAction(action: PresenterAction): void;
  onClose?(): void;
}

export interface MountedPresenterView {
  readonly element: HTMLElement;
  readonly state: PresenterStateSnapshot;
  readonly timer: PresenterTimerSnapshot;
  update(state: PresenterStateSnapshot): void;
  startTimer(): void;
  pauseTimer(): void;
  resetTimer(): void;
  stepForward(): void;
  stepBack(): void;
  undo(): void;
  jumpToBookmark(bookmarkName: string): void;
  disengageSession(): void;
  resetSession(sessionName: string): void;
  destroy(): void;
}

export function mountPresenterView(options: MountPresenterViewOptions): MountedPresenterView {
  const doc = options.hostContainer.ownerDocument;
  let currentState: PresenterStateSnapshot = options.initialState;

  let accumulatedMs = 0;
  let runningSinceMs: number | null = null;
  let timerIntervalId: ReturnType<typeof setInterval> | null = null;

  const rootEl = doc.createElement("div");
  rootEl.className = "presentor-pv-root";
  rootEl.setAttribute("data-presentor-presenter-view", "");

  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-presentor-presenter-styles", "");
  styleEl.textContent = PRESENTER_VIEW_CSS;
  rootEl.appendChild(styleEl);

  // Top bar: Deck info + Elapsed Timer + Transport Controls
  const topBarEl = doc.createElement("div");
  topBarEl.className = "presentor-pv-topbar";

  const titleGroupEl = doc.createElement("div");
  titleGroupEl.className = "presentor-pv-title-group";
  const deckTitleEl = doc.createElement("div");
  deckTitleEl.className = "presentor-pv-deck-title";
  deckTitleEl.setAttribute("data-presenter-deck-title", "");
  const progressEl = doc.createElement("div");
  progressEl.className = "presentor-pv-progress";
  progressEl.setAttribute("data-presenter-progress", "");
  titleGroupEl.appendChild(deckTitleEl);
  titleGroupEl.appendChild(progressEl);

  const timerGroupEl = doc.createElement("div");
  timerGroupEl.className = "presentor-pv-timer-group";
  const timerDisplayEl = doc.createElement("span");
  timerDisplayEl.className = "presentor-pv-timer-display";
  timerDisplayEl.setAttribute("data-presenter-timer-display", "");
  timerDisplayEl.textContent = "00:00";

  const timerStartBtn = doc.createElement("button");
  timerStartBtn.type = "button";
  timerStartBtn.className = "presentor-pv-btn";
  timerStartBtn.setAttribute("data-presenter-timer", "start");
  timerStartBtn.textContent = "Start";

  const timerPauseBtn = doc.createElement("button");
  timerPauseBtn.type = "button";
  timerPauseBtn.className = "presentor-pv-btn";
  timerPauseBtn.setAttribute("data-presenter-timer", "pause");
  timerPauseBtn.textContent = "Pause";

  const timerResetBtn = doc.createElement("button");
  timerResetBtn.type = "button";
  timerResetBtn.className = "presentor-pv-btn";
  timerResetBtn.setAttribute("data-presenter-timer", "reset");
  timerResetBtn.textContent = "Reset";

  timerGroupEl.appendChild(timerDisplayEl);
  timerGroupEl.appendChild(timerStartBtn);
  timerGroupEl.appendChild(timerPauseBtn);
  timerGroupEl.appendChild(timerResetBtn);

  const navGroupEl = doc.createElement("div");
  navGroupEl.className = "presentor-pv-nav-group";

  const stepBackBtn = doc.createElement("button");
  stepBackBtn.type = "button";
  stepBackBtn.className = "presentor-pv-btn";
  stepBackBtn.setAttribute("data-presenter-action", "step-back");
  stepBackBtn.textContent = "← Step Back";
  stepBackBtn.addEventListener("click", () => {
    options.onAction({ type: "stepBack" });
  });

  const stepForwardBtn = doc.createElement("button");
  stepForwardBtn.type = "button";
  stepForwardBtn.className = "presentor-pv-btn";
  stepForwardBtn.setAttribute("data-variant", "primary");
  stepForwardBtn.setAttribute("data-presenter-action", "step-forward");
  stepForwardBtn.textContent = "Step Forward →";
  stepForwardBtn.addEventListener("click", () => {
    options.onAction({ type: "stepForward" });
  });

  const undoBtn = doc.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "presentor-pv-btn";
  undoBtn.setAttribute("data-presenter-action", "undo");
  undoBtn.textContent = "Undo";
  undoBtn.addEventListener("click", () => {
    options.onAction({ type: "undo" });
  });

  navGroupEl.appendChild(stepBackBtn);
  navGroupEl.appendChild(stepForwardBtn);
  navGroupEl.appendChild(undoBtn);

  topBarEl.appendChild(titleGroupEl);
  topBarEl.appendChild(timerGroupEl);
  topBarEl.appendChild(navGroupEl);
  rootEl.appendChild(topBarEl);

  // Two-column main grid
  const gridEl = doc.createElement("div");
  gridEl.className = "presentor-pv-grid";

  const leftColEl = doc.createElement("div");
  leftColEl.className = "presentor-pv-col";

  // Speaker Notes Card
  const notesCardEl = doc.createElement("section");
  notesCardEl.className = "presentor-pv-card";
  const notesHeading = doc.createElement("h2");
  notesHeading.className = "presentor-pv-card-heading";
  notesHeading.textContent = "Speaker Notes";
  const notesContentEl = doc.createElement("div");
  notesContentEl.className = "presentor-pv-notes";
  notesContentEl.setAttribute("data-presenter-notes", "");
  notesCardEl.appendChild(notesHeading);
  notesCardEl.appendChild(notesContentEl);

  // Current & Next Step Summary Card
  const stepsCardEl = doc.createElement("section");
  stepsCardEl.className = "presentor-pv-card";
  const stepsHeading = doc.createElement("h2");
  stepsHeading.className = "presentor-pv-card-heading";
  stepsHeading.textContent = "Timeline Progression";

  const currentStepBox = doc.createElement("div");
  currentStepBox.className = "presentor-pv-step-box";
  currentStepBox.setAttribute("data-presenter-current-step", "");

  const nextStepBox = doc.createElement("div");
  nextStepBox.className = "presentor-pv-step-box";
  nextStepBox.setAttribute("data-presenter-next-step", "");

  stepsCardEl.appendChild(stepsHeading);
  stepsCardEl.appendChild(currentStepBox);
  stepsCardEl.appendChild(nextStepBox);

  leftColEl.appendChild(notesCardEl);
  leftColEl.appendChild(stepsCardEl);

  const rightColEl = doc.createElement("div");
  rightColEl.className = "presentor-pv-col";

  // Bookmarks Card
  const bookmarksCardEl = doc.createElement("section");
  bookmarksCardEl.className = "presentor-pv-card";
  const bookmarksHeading = doc.createElement("h2");
  bookmarksHeading.className = "presentor-pv-card-heading";
  bookmarksHeading.textContent = "Bookmarks (Instant Jump)";
  const bookmarksWrapEl = doc.createElement("div");
  bookmarksWrapEl.className = "presentor-pv-bookmarks";
  bookmarksWrapEl.setAttribute("data-presenter-bookmarks", "");
  bookmarksCardEl.appendChild(bookmarksHeading);
  bookmarksCardEl.appendChild(bookmarksWrapEl);

  // Live Sessions & Focus Arbitration Card
  const sessionsCardEl = doc.createElement("section");
  sessionsCardEl.className = "presentor-pv-card";
  const sessionsHeading = doc.createElement("h2");
  sessionsHeading.className = "presentor-pv-card-heading";
  sessionsHeading.textContent = "Focus & Live Sessions";

  const focusBannerEl = doc.createElement("div");
  focusBannerEl.className = "presentor-pv-focus-banner";
  focusBannerEl.setAttribute("data-presenter-focus-status", "");
  const focusLabelEl = doc.createElement("span");
  const disengageBtn = doc.createElement("button");
  disengageBtn.type = "button";
  disengageBtn.className = "presentor-pv-btn";
  disengageBtn.setAttribute("data-presenter-action", "disengage-session");
  disengageBtn.textContent = "Disengage Session";
  disengageBtn.addEventListener("click", () => {
    options.onAction({ type: "disengageSession" });
  });
  focusBannerEl.appendChild(focusLabelEl);
  focusBannerEl.appendChild(disengageBtn);

  const sessionListEl = doc.createElement("div");
  sessionListEl.className = "presentor-pv-session-list";
  sessionListEl.setAttribute("data-presenter-sessions", "");

  sessionsCardEl.appendChild(sessionsHeading);
  sessionsCardEl.appendChild(focusBannerEl);
  sessionsCardEl.appendChild(sessionListEl);

  rightColEl.appendChild(bookmarksCardEl);
  rightColEl.appendChild(sessionsCardEl);

  gridEl.appendChild(leftColEl);
  gridEl.appendChild(rightColEl);
  rootEl.appendChild(gridEl);

  function computeElapsedMs(): number {
    if (runningSinceMs === null) {
      return accumulatedMs;
    }
    return accumulatedMs + Math.max(0, Date.now() - runningSinceMs);
  }

  function syncTimerUi(): void {
    const running = runningSinceMs !== null;
    const elapsedMs = computeElapsedMs();
    timerDisplayEl.textContent = formatElapsedTimer(elapsedMs);
    timerStartBtn.disabled = running;
    timerPauseBtn.disabled = !running;
  }

  function startTimer(): void {
    if (runningSinceMs !== null) {
      return;
    }
    runningSinceMs = Date.now();
    timerIntervalId = globalThis.setInterval(() => {
      syncTimerUi();
    }, 250);
    syncTimerUi();
  }

  function pauseTimer(): void {
    if (runningSinceMs === null) {
      return;
    }
    accumulatedMs = computeElapsedMs();
    runningSinceMs = null;
    if (timerIntervalId !== null) {
      globalThis.clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
    syncTimerUi();
  }

  function resetTimer(): void {
    runningSinceMs = null;
    accumulatedMs = 0;
    if (timerIntervalId !== null) {
      globalThis.clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
    syncTimerUi();
  }

  timerStartBtn.addEventListener("click", startTimer);
  timerPauseBtn.addEventListener("click", pauseTimer);
  timerResetBtn.addEventListener("click", resetTimer);

  function renderState(state: PresenterStateSnapshot): void {
    currentState = state;
    const cur = state.currentStep;
    const next = state.nextStep;

    deckTitleEl.textContent = state.deckTitle
      ? `${state.deckTitle} — Presenter View`
      : "Presentor — Presenter View";
    progressEl.textContent = `Scene ${cur.sceneIndex + 1} / ${Math.max(1, cur.totalScenes)} · Step ${cur.index + 1} / ${Math.max(1, cur.totalSteps)}`;

    stepBackBtn.disabled = cur.index <= 0;
    stepForwardBtn.disabled = cur.index >= cur.totalSteps - 1;
    undoBtn.disabled = !state.canUndo;

    if (cur.notes.trim().length > 0) {
      notesContentEl.setAttribute("data-has-notes", "true");
      notesContentEl.textContent = cur.notes;
    } else {
      notesContentEl.setAttribute("data-has-notes", "false");
      notesContentEl.textContent = "No speaker notes for this Step.";
    }

    currentStepBox.innerHTML = "";
    const curMeta = doc.createElement("span");
    curMeta.className = "presentor-pv-step-meta";
    curMeta.textContent = cur.bookmark
      ? `Current · ${cur.sceneId} · Bookmark: ${cur.bookmark}`
      : `Current · ${cur.sceneId}`;
    const curTitle = doc.createElement("span");
    curTitle.className = "presentor-pv-step-title";
    curTitle.textContent = cur.title;
    currentStepBox.appendChild(curMeta);
    currentStepBox.appendChild(curTitle);

    nextStepBox.innerHTML = "";
    const nextMeta = doc.createElement("span");
    nextMeta.className = "presentor-pv-step-meta";
    nextMeta.textContent = next
      ? next.bookmark
        ? `Up Next · ${next.sceneId} · Bookmark: ${next.bookmark}`
        : `Up Next · ${next.sceneId}`
      : "Up Next";
    const nextTitle = doc.createElement("span");
    nextTitle.className = "presentor-pv-step-title";
    nextTitle.textContent = next ? next.title : "End of Deck";
    nextStepBox.appendChild(nextMeta);
    nextStepBox.appendChild(nextTitle);

    bookmarksWrapEl.innerHTML = "";
    if (state.bookmarks.length === 0) {
      const emptyBm = doc.createElement("span");
      emptyBm.className = "presentor-pv-step-meta";
      emptyBm.textContent = "No Bookmarks declared in this Deck.";
      bookmarksWrapEl.appendChild(emptyBm);
    } else {
      for (const bm of state.bookmarks) {
        const bmBtn = doc.createElement("button");
        bmBtn.type = "button";
        bmBtn.className = "presentor-pv-bookmark-btn";
        bmBtn.setAttribute("data-presenter-bookmark", bm.name);
        bmBtn.setAttribute("data-active", bm.stepIndex === cur.index ? "true" : "false");
        bmBtn.textContent = bm.name;
        bmBtn.addEventListener("click", () => {
          options.onAction({ type: "jumpToBookmark", bookmarkName: bm.name });
        });
        bookmarksWrapEl.appendChild(bmBtn);
      }
    }

    const isSessionFocused = state.focus.owner === "session";
    focusBannerEl.setAttribute("data-session-focused", isSessionFocused ? "true" : "false");
    focusLabelEl.textContent = isSessionFocused
      ? `Session Focus: ${state.focus.sessionName}`
      : "Stage Focus (Deck owns keyboard)";
    disengageBtn.disabled = !isSessionFocused;

    sessionListEl.innerHTML = "";
    if (state.sessions.length === 0) {
      const emptySess = doc.createElement("span");
      emptySess.className = "presentor-pv-step-meta";
      emptySess.textContent = "No live Target App Sessions in this Deck.";
      sessionListEl.appendChild(emptySess);
    } else {
      for (const s of state.sessions) {
        const isHealthy = s.healthy !== false;
        const cardEl = doc.createElement("div");
        cardEl.className = "presentor-pv-session-card";
        cardEl.setAttribute("data-presenter-session", s.name);
        cardEl.setAttribute("data-focused", s.focused ? "true" : "false");
        cardEl.setAttribute("data-drifted", s.drifted ? "true" : "false");
        cardEl.setAttribute("data-healthy", isHealthy ? "true" : "false");
        cardEl.setAttribute("data-visible", s.visible ? "true" : "false");

        const hdrEl = doc.createElement("div");
        hdrEl.className = "presentor-pv-session-header";

        const nameStrong = doc.createElement("strong");
        nameStrong.textContent = s.name;

        const badgesWrap = doc.createElement("div");
        badgesWrap.className = "presentor-pv-badges";

        const healthPill = doc.createElement("span");
        healthPill.className = "presentor-pv-pill";
        healthPill.setAttribute("data-presenter-session-health", s.name);
        if (isHealthy) {
          healthPill.setAttribute("data-tone", "healthy");
          healthPill.textContent = "Healthy";
        } else {
          healthPill.setAttribute("data-tone", "unhealthy");
          healthPill.textContent = "Unhealthy";
        }
        badgesWrap.appendChild(healthPill);

        const visPill = doc.createElement("span");
        visPill.className = "presentor-pv-pill";
        visPill.textContent = s.visible
          ? `Visible (${s.viewport.width}×${s.viewport.height})`
          : "Background";
        badgesWrap.appendChild(visPill);

        if (s.focused) {
          const focPill = doc.createElement("span");
          focPill.className = "presentor-pv-pill";
          focPill.setAttribute("data-tone", "focused");
          focPill.textContent = "Focused";
          badgesWrap.appendChild(focPill);
        }

        const driftPill = doc.createElement("span");
        driftPill.className = "presentor-pv-pill";
        if (s.drifted) {
          driftPill.setAttribute("data-tone", "drifted");
          driftPill.textContent = "Drifted (Off-script)";
        } else {
          driftPill.textContent = "On-script";
        }
        badgesWrap.appendChild(driftPill);

        const resetSessionBtn = doc.createElement("button");
        resetSessionBtn.type = "button";
        resetSessionBtn.className = "presentor-pv-btn";
        if (s.drifted || !isHealthy) {
          resetSessionBtn.setAttribute("data-variant", "danger");
        }
        resetSessionBtn.setAttribute("data-presenter-reset-session", s.name);
        resetSessionBtn.textContent = "Reset Session";
        resetSessionBtn.addEventListener("click", () => {
          options.onAction({ type: "resetSession", sessionName: s.name });
        });

        hdrEl.appendChild(nameStrong);
        hdrEl.appendChild(badgesWrap);
        hdrEl.appendChild(resetSessionBtn);

        const urlInfoEl = doc.createElement("div");
        urlInfoEl.className = "presentor-pv-session-url";
        urlInfoEl.textContent = s.drifted
          ? `Live: ${s.url} · Scripted: ${s.scriptedUrl}`
          : `URL: ${s.url}`;

        cardEl.appendChild(hdrEl);
        cardEl.appendChild(urlInfoEl);
        if (!isHealthy && s.healthError) {
          const errEl = doc.createElement("div");
          errEl.className = "presentor-pv-session-error";
          errEl.setAttribute("data-presenter-session-error", s.name);
          errEl.textContent = s.healthError;
          cardEl.appendChild(errEl);
        }
        sessionListEl.appendChild(cardEl);
      }
    }
  }

  syncTimerUi();
  renderState(currentState);
  options.hostContainer.appendChild(rootEl);

  return {
    get element() {
      return rootEl;
    },
    get state() {
      return currentState;
    },
    get timer(): PresenterTimerSnapshot {
      const elapsedMs = computeElapsedMs();
      return {
        running: runningSinceMs !== null,
        elapsedMs,
        formatted: formatElapsedTimer(elapsedMs),
      };
    },
    update(state: PresenterStateSnapshot) {
      renderState(state);
    },
    startTimer,
    pauseTimer,
    resetTimer,
    stepForward() {
      options.onAction({ type: "stepForward" });
    },
    stepBack() {
      options.onAction({ type: "stepBack" });
    },
    undo() {
      options.onAction({ type: "undo" });
    },
    jumpToBookmark(bookmarkName: string) {
      options.onAction({ type: "jumpToBookmark", bookmarkName });
    },
    disengageSession() {
      options.onAction({ type: "disengageSession" });
    },
    resetSession(sessionName: string) {
      options.onAction({ type: "resetSession", sessionName });
    },
    destroy() {
      if (timerIntervalId !== null) {
        globalThis.clearInterval(timerIntervalId);
        timerIntervalId = null;
      }
      rootEl.remove();
      options.onClose?.();
    },
  };
}

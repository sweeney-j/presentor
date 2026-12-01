import type { StageDimensions } from "./types.js";

export const STAGE_HEADER_HEIGHT = 38;

const STAGE_SHELL_CSS = `
.presentor-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: #000000;
  overflow: hidden;
  box-sizing: border-box;
}

.presentor-header-bar {
  flex: 0 0 ${STAGE_HEADER_HEIGHT}px;
  height: ${STAGE_HEADER_HEIGHT}px;
  min-height: ${STAGE_HEADER_HEIGHT}px;
  width: 100%;
  display: grid;
  grid-template-columns: minmax(12px, 1fr) minmax(0, auto) minmax(12px, 1fr);
  align-items: center;
  padding: 0 8px 0 12px;
  box-sizing: border-box;
  background: #0b1120;
  border-bottom: 1px solid #1e293b;
  color: #e2e8f0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  user-select: none;
  -webkit-app-region: drag;
}

.presentor-shell[data-platform="darwin"] > .presentor-header-bar {
  grid-template-columns: minmax(76px, 1fr) minmax(0, auto) minmax(76px, 1fr);
  padding-left: 8px;
}

.presentor-shell[data-fullscreen="true"] > .presentor-header-bar {
  display: none;
}

.presentor-header-left {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 100%;
}

.presentor-shell[data-platform="darwin"] .presentor-header-left {
  min-width: 76px;
}

.presentor-header-title {
  min-width: 0;
  padding: 0 8px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: #cbd5e1;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.presentor-header-right {
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  -webkit-app-region: no-drag;
}

.presentor-header-slot {
  display: flex;
  align-items: center;
  gap: 2px;
  -webkit-app-region: no-drag;
}

.presentor-header-slot[hidden] {
  display: none;
}

.presentor-header-settings-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.presentor-header-settings-btn:hover:not(:disabled) {
  background: #1e293b;
  color: #f8fafc;
}

.presentor-header-settings-btn[data-active="true"]:not(:disabled) {
  background: #1e293b;
  border-color: #38bdf8;
  color: #38bdf8;
}

.presentor-header-settings-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.presentor-window-control {
  appearance: none;
  width: 28px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #cbd5e1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background-color 120ms ease, color 120ms ease;
}

.presentor-window-control:hover {
  background: rgba(148, 163, 184, 0.18);
  color: #f8fafc;
}

.presentor-window-control[data-presentor-window-control="close"]:hover {
  background: #dc2626;
  color: #ffffff;
}

.presentor-window-control:focus-visible {
  outline: 1px solid #38bdf8;
  outline-offset: -1px;
}

.presentor-shell-content {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  position: relative;
  overflow: hidden;
}
`;

export interface StageShellWindowControls {
  maximized?: boolean;
  onMinimize?: () => void | Promise<void>;
  onToggleMaximize?: () => void | boolean | Promise<void | boolean>;
  onClose?: () => void | Promise<void>;
}

export interface StageShellOptions {
  hostContainer: HTMLElement;
  title?: string;
  fullscreen?: boolean;
  stageLocked?: boolean;
  settingsOpen?: boolean;
  platform?: string;
  windowControls?: StageShellWindowControls;
  onToggleSettings?: () => void;
}

export interface MountedStageShell {
  readonly shellElement: HTMLElement;
  readonly headerBarElement: HTMLElement;
  readonly headerTitleElement: HTMLElement;
  readonly headerLeftElement: HTMLElement;
  readonly headerRightElement: HTMLElement;
  readonly settingsSlotElement: HTMLElement;
  readonly settingsButtonElement: HTMLButtonElement;
  readonly windowControlsSlotElement: HTMLElement;
  readonly contentElement: HTMLElement;
  readonly headerHeight: number;
  readonly fullscreen: boolean;
  readonly stageLocked: boolean;
  readonly settingsOpen: boolean;
  readonly platform: string;
  readonly maximized: boolean;
  setTitle(title?: string): void;
  setFullscreen(fullscreen: boolean): void;
  setStageLocked(locked: boolean): void;
  setSettingsOpen(open: boolean): void;
  setPlatform(platform: string): void;
  setMaximized(maximized: boolean): void;
  computeContentViewport(windowWidth: number, windowHeight: number): StageDimensions;
  destroy(): void;
}

function resolveDefaultPlatform(): string {
  if (typeof process !== "undefined" && typeof process.platform === "string") {
    return process.platform;
  }
  if (typeof navigator !== "undefined") {
    const navPlatform = (navigator.platform || navigator.userAgent || "").toLowerCase();
    if (navPlatform.includes("mac")) {
      return "darwin";
    }
    if (navPlatform.includes("win")) {
      return "win32";
    }
  }
  return "linux";
}

function formatDeckHeaderTitle(title?: string): string {
  const trimmed = title?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "Presentor";
}

function createWindowControlSvg(
  doc: Document,
  kind: "minimize" | "maximize" | "restore" | "close",
): SVGSVGElement {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.35");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  if (kind === "minimize") {
    const line = doc.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", "2");
    line.setAttribute("y1", "6");
    line.setAttribute("x2", "10");
    line.setAttribute("y2", "6");
    svg.appendChild(line);
  } else if (kind === "maximize") {
    const rect = doc.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", "2.25");
    rect.setAttribute("y", "2.25");
    rect.setAttribute("width", "7.5");
    rect.setAttribute("height", "7.5");
    rect.setAttribute("rx", "0.75");
    svg.appendChild(rect);
  } else if (kind === "restore") {
    const back = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    back.setAttribute("d", "M4 3.5V2.25h5.75V8H8.5");
    const front = doc.createElementNS("http://www.w3.org/2000/svg", "rect");
    front.setAttribute("x", "2.25");
    front.setAttribute("y", "4");
    front.setAttribute("width", "5.75");
    front.setAttribute("height", "5.75");
    front.setAttribute("rx", "0.75");
    svg.append(back, front);
  } else {
    const line1 = doc.createElementNS("http://www.w3.org/2000/svg", "line");
    line1.setAttribute("x1", "2.5");
    line1.setAttribute("y1", "2.5");
    line1.setAttribute("x2", "9.5");
    line1.setAttribute("y2", "9.5");
    const line2 = doc.createElementNS("http://www.w3.org/2000/svg", "line");
    line2.setAttribute("x1", "9.5");
    line2.setAttribute("y1", "2.5");
    line2.setAttribute("x2", "2.5");
    line2.setAttribute("y2", "9.5");
    svg.append(line1, line2);
  }

  return svg;
}

export function mountStageShell(options: StageShellOptions): MountedStageShell {
  const doc = options.hostContainer.ownerDocument;
  let currentFullscreen = Boolean(options.fullscreen);
  let currentStageLocked = Boolean(options.stageLocked);
  let currentSettingsOpen = Boolean(options.settingsOpen);
  let currentPlatform = options.platform ?? resolveDefaultPlatform();
  let currentMaximized = Boolean(options.windowControls?.maximized);
  let minimizeBtn: HTMLButtonElement | null = null;
  let maximizeBtn: HTMLButtonElement | null = null;
  let closeBtn: HTMLButtonElement | null = null;

  const shellEl = doc.createElement("div");
  shellEl.className = "presentor-shell";
  shellEl.setAttribute("data-presentor-shell", "");

  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-presentor-shell-styles", "");
  styleEl.textContent = STAGE_SHELL_CSS;
  shellEl.appendChild(styleEl);

  const headerBarEl = doc.createElement("header");
  headerBarEl.className = "presentor-header-bar";
  headerBarEl.setAttribute("data-presentor-header-bar", "");

  const headerLeftEl = doc.createElement("div");
  headerLeftEl.className = "presentor-header-left";
  headerLeftEl.setAttribute("data-presentor-header-left", "");

  const headerTitleEl = doc.createElement("div");
  headerTitleEl.className = "presentor-header-title";
  headerTitleEl.setAttribute("data-presentor-header-title", "");

  const headerRightEl = doc.createElement("div");
  headerRightEl.className = "presentor-header-right";
  headerRightEl.setAttribute("data-presentor-header-right", "");

  const settingsSlotEl = doc.createElement("div");
  settingsSlotEl.className = "presentor-header-slot";
  settingsSlotEl.setAttribute("data-presentor-header-settings-slot", "");

  const settingsBtnEl = doc.createElement("button");
  settingsBtnEl.type = "button";
  settingsBtnEl.className = "presentor-header-settings-btn";
  settingsBtnEl.setAttribute("data-presentor-header-settings", "");
  settingsBtnEl.setAttribute("aria-label", "Keybinding Settings");
  settingsBtnEl.setAttribute("aria-haspopup", "dialog");
  settingsBtnEl.title = "Keybinding Settings";
  settingsBtnEl.innerHTML =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';
  settingsBtnEl.addEventListener("click", () => {
    if (currentStageLocked) {
      return;
    }
    options.onToggleSettings?.();
  });
  settingsSlotEl.appendChild(settingsBtnEl);

  const windowControlsSlotEl = doc.createElement("div");
  windowControlsSlotEl.className = "presentor-header-slot";
  windowControlsSlotEl.setAttribute("data-presentor-header-window-controls-slot", "");

  headerRightEl.append(settingsSlotEl, windowControlsSlotEl);
  headerBarEl.append(headerLeftEl, headerTitleEl, headerRightEl);

  const contentEl = doc.createElement("div");
  contentEl.className = "presentor-shell-content";
  contentEl.setAttribute("data-presentor-shell-content", "");

  shellEl.append(headerBarEl, contentEl);
  options.hostContainer.appendChild(shellEl);

  function syncMaximizedControl(): void {
    if (!maximizeBtn) {
      return;
    }
    const maxVal = currentMaximized ? "true" : "false";
    maximizeBtn.setAttribute("data-maximized", maxVal);
    maximizeBtn.setAttribute(
      "aria-label",
      currentMaximized ? "Restore window" : "Maximize window",
    );
    maximizeBtn.setAttribute("title", currentMaximized ? "Restore" : "Maximize");
    maximizeBtn.replaceChildren(
      createWindowControlSvg(doc, currentMaximized ? "restore" : "maximize"),
    );
  }

  function syncWindowControls(): void {
    if (currentPlatform === "darwin") {
      windowControlsSlotEl.replaceChildren();
      windowControlsSlotEl.hidden = true;
      minimizeBtn = null;
      maximizeBtn = null;
      closeBtn = null;
      return;
    }

    windowControlsSlotEl.hidden = false;
    if (!minimizeBtn || !maximizeBtn || !closeBtn) {
      minimizeBtn = doc.createElement("button");
      minimizeBtn.type = "button";
      minimizeBtn.className = "presentor-window-control";
      minimizeBtn.setAttribute("data-presentor-window-control", "minimize");
      minimizeBtn.setAttribute("aria-label", "Minimize window");
      minimizeBtn.setAttribute("title", "Minimize");
      minimizeBtn.appendChild(createWindowControlSvg(doc, "minimize"));
      minimizeBtn.addEventListener("click", () => {
        void options.windowControls?.onMinimize?.();
      });

      maximizeBtn = doc.createElement("button");
      maximizeBtn.type = "button";
      maximizeBtn.className = "presentor-window-control";
      maximizeBtn.setAttribute("data-presentor-window-control", "maximize");
      maximizeBtn.addEventListener("click", () => {
        void Promise.resolve(options.windowControls?.onToggleMaximize?.()).then((result) => {
          if (typeof result === "boolean") {
            setMaximized(result);
          }
        });
      });

      closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "presentor-window-control";
      closeBtn.setAttribute("data-presentor-window-control", "close");
      closeBtn.setAttribute("aria-label", "Close window");
      closeBtn.setAttribute("title", "Close");
      closeBtn.appendChild(createWindowControlSvg(doc, "close"));
      closeBtn.addEventListener("click", () => {
        void options.windowControls?.onClose?.();
      });

      windowControlsSlotEl.replaceChildren(minimizeBtn, maximizeBtn, closeBtn);
    }

    syncMaximizedControl();
  }

  function syncAttributes(): void {
    const fsVal = currentFullscreen ? "true" : "false";
    const lockedVal = currentStageLocked ? "true" : "false";
    const maxVal = currentMaximized ? "true" : "false";
    const settingsActiveVal = !currentStageLocked && currentSettingsOpen ? "true" : "false";
    shellEl.setAttribute("data-fullscreen", fsVal);
    shellEl.setAttribute("data-stage-locked", lockedVal);
    shellEl.setAttribute("data-platform", currentPlatform);
    shellEl.setAttribute("data-maximized", maxVal);
    headerBarEl.setAttribute("data-fullscreen", fsVal);
    headerBarEl.hidden = currentFullscreen;
    syncWindowControls();
    settingsBtnEl.disabled = currentStageLocked;
    settingsBtnEl.setAttribute("aria-disabled", lockedVal);
    settingsBtnEl.setAttribute("data-active", settingsActiveVal);
    settingsBtnEl.setAttribute("aria-expanded", settingsActiveVal);
  }

  function setTitle(title?: string): void {
    headerTitleEl.textContent = formatDeckHeaderTitle(title);
  }

  function setFullscreen(fullscreen: boolean): void {
    currentFullscreen = Boolean(fullscreen);
    syncAttributes();
  }

  function setStageLocked(locked: boolean): void {
    currentStageLocked = Boolean(locked);
    if (currentStageLocked) {
      currentSettingsOpen = false;
    }
    syncAttributes();
  }

  function setSettingsOpen(open: boolean): void {
    currentSettingsOpen = Boolean(open);
    syncAttributes();
  }

  function setPlatform(platform: string): void {
    currentPlatform = platform;
    syncAttributes();
  }

  function setMaximized(maximized: boolean): void {
    currentMaximized = Boolean(maximized);
    syncAttributes();
  }

  function computeContentViewport(windowWidth: number, windowHeight: number): StageDimensions {
    const width = Math.max(0, windowWidth);
    const height = currentFullscreen
      ? Math.max(0, windowHeight)
      : Math.max(0, windowHeight - STAGE_HEADER_HEIGHT);
    return { width, height };
  }

  setTitle(options.title);
  syncAttributes();

  return {
    get shellElement() {
      return shellEl;
    },
    get headerBarElement() {
      return headerBarEl;
    },
    get headerTitleElement() {
      return headerTitleEl;
    },
    get headerLeftElement() {
      return headerLeftEl;
    },
    get headerRightElement() {
      return headerRightEl;
    },
    get settingsSlotElement() {
      return settingsSlotEl;
    },
    get settingsButtonElement() {
      return settingsBtnEl;
    },
    get windowControlsSlotElement() {
      return windowControlsSlotEl;
    },
    get contentElement() {
      return contentEl;
    },
    get headerHeight() {
      return STAGE_HEADER_HEIGHT;
    },
    get fullscreen() {
      return currentFullscreen;
    },
    get stageLocked() {
      return currentStageLocked;
    },
    get settingsOpen() {
      return currentSettingsOpen;
    },
    get platform() {
      return currentPlatform;
    },
    get maximized() {
      return currentMaximized;
    },
    setTitle,
    setFullscreen,
    setStageLocked,
    setSettingsOpen,
    setPlatform,
    setMaximized,
    computeContentViewport,
    destroy() {
      shellEl.remove();
    },
  };
}

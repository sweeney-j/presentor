import {
  GLOBAL_KEY_ACTIONS,
  STAGE_KEY_ACTIONS,
  matchGlobalKeybinding,
  normalizeKeyChord,
  normalizeKeyboardEventChord,
  type GlobalKeyAction,
  type KeybindingAction,
  type KeybindingUpdate,
  type ResolvedKeybindings,
  type StageKeyAction,
} from "../keybindings/keybindings.js";
import type {
  BookmarkSummary,
  FocusState,
  MountedSceneSummary,
  MountedSessionSummary,
} from "../stage/types.js";

const COMMAND_PALETTE_CSS = `
.presentor-palette-backdrop {
  position: absolute;
  inset: 0;
  z-index: 2147483647;
  background: rgba(2, 6, 23, 0.68);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 64px 24px 24px;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #f8fafc;
  user-select: none;
}

.presentor-palette-dialog {
  width: min(680px, 100%);
  max-height: min(560px, calc(100% - 40px));
  display: flex;
  flex-direction: column;
  background: #0f172a;
  border: 1px solid #334155;
  border-radius: 12px;
  box-shadow: 0 24px 48px rgba(0, 0, 0, 0.65);
  overflow: hidden;
}

.presentor-palette-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid #1e293b;
}

.presentor-palette-search {
  flex: 1;
  background: transparent;
  border: 0;
  outline: none;
  color: #f8fafc;
  font-size: 15px;
  font-family: inherit;
}

.presentor-palette-search::placeholder {
  color: #64748b;
}

.presentor-palette-list {
  margin: 0;
  padding: 8px;
  list-style: none;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.presentor-palette-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: #e2e8f0;
  font-family: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
}

.presentor-palette-item[data-selected="true"] {
  background: #1e293b;
  border-color: #38bdf8;
  color: #ffffff;
}

.presentor-palette-item[data-session-drifted="true"] {
  background: rgba(127, 29, 29, 0.32);
  border-color: rgba(248, 113, 113, 0.55);
}

.presentor-palette-item[data-session-drifted="true"][data-selected="true"] {
  background: rgba(153, 27, 27, 0.55);
  border-color: #f87171;
}

.presentor-palette-item-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.presentor-palette-item-label {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.presentor-palette-item-sub {
  font-size: 12px;
  color: #94a3b8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.presentor-palette-badge {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  background: #1e293b;
  color: #93c5fd;
  white-space: nowrap;
}

.presentor-palette-badge[data-drift-badge="true"] {
  background: #7f1d1d;
  color: #fecaca;
}

.presentor-palette-empty {
  padding: 20px 12px;
  text-align: center;
  color: #64748b;
  font-size: 13px;
}

.presentor-settings-body {
  padding: 14px 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.presentor-settings-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.presentor-settings-heading {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #94a3b8;
}

.presentor-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #020617;
  border: 1px solid #1e293b;
}

.presentor-settings-row[data-recording="true"] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.2);
}

.presentor-settings-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 150px;
}

.presentor-settings-label strong {
  font-size: 13px;
  color: #f1f5f9;
}

.presentor-settings-label span {
  font-size: 11px;
  color: #64748b;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.presentor-settings-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  justify-content: flex-end;
}

.presentor-settings-input {
  width: 170px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid #334155;
  background: #0f172a;
  color: #f8fafc;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.presentor-settings-btn {
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid #334155;
  background: #1e293b;
  color: #e2e8f0;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.presentor-settings-btn[data-active="true"] {
  border-color: #38bdf8;
  background: #0369a1;
  color: #ffffff;
}

.presentor-settings-close {
  font-size: 16px;
  line-height: 1;
  padding: 4px 9px;
}
`;

export type PaletteViewMode = "commands" | "settings";

export interface MountCommandPaletteOptions {
  readonly initialMode?: PaletteViewMode;
  readonly standaloneSettings?: boolean;
}

export type PaletteCommandKind =
  | "scene"
  | "bookmark"
  | "reset-session"
  | "disengage-session"
  | "run-preflight"
  | "presenter-view"
  | "fullscreen"
  | "settings";

export interface PaletteCommandDescriptor {
  readonly id: string;
  readonly kind: PaletteCommandKind;
  readonly label: string;
  readonly subtitle: string;
  readonly badge: string;
  readonly searchText: string;
  readonly sceneId?: string;
  readonly sceneIndex?: number;
  readonly bookmarkName?: string;
  readonly sessionName?: string;
  readonly drifted?: boolean;
  execute(): void;
}

const ACTION_LABELS: Record<KeybindingAction, string> = {
  disengageSession: "Disengage Session Focus",
  forceStepForward: "Force Step Forward",
  forceStepBack: "Force Step Back",
  openPalette: "Toggle Command Palette",
  stepForward: "Step Forward",
  stepBack: "Step Back",
  undo: "Navigation Undo",
  nextBookmark: "Next Bookmark",
  prevBookmark: "Previous Bookmark",
  toggleFullscreen: "Toggle Full Screen",
};

export interface CommandPaletteContextSnapshot {
  readonly scenes: ReadonlyArray<MountedSceneSummary>;
  readonly bookmarks: ReadonlyArray<BookmarkSummary>;
  readonly sessions: ReadonlyArray<MountedSessionSummary>;
  readonly focus: FocusState;
  readonly keybindings: ResolvedKeybindings;
  readonly presenterViewOpen: boolean;
  readonly fullscreen?: boolean;
  readonly devMode?: boolean;
}

export interface CommandPaletteCallbacks {
  getSnapshot(): CommandPaletteContextSnapshot;
  onJumpToScene(sceneIndex: number): void;
  onJumpToBookmark(bookmarkName: string): void;
  onResetSession(sessionName: string): void;
  onDisengageSession(): void;
  onRunPreflight?(): void | Promise<unknown>;
  onTogglePresenterView(): void;
  onToggleFullscreen?(): void;
  onUpdateKeybinding(update: KeybindingUpdate): void | Promise<void>;
  onResetKeybindings?(): void | Promise<void>;
  onClose(): void;
}

export interface MountedCommandPalette {
  readonly element: HTMLElement;
  readonly viewMode: PaletteViewMode;
  readonly standaloneSettings: boolean;
  openSettingsView(): void;
  openCommandsView(): void;
  refresh(): void;
  handleKeyDown(event: KeyboardEvent): boolean;
  destroy(): void;
}

function parseChordsListFromInput(raw: string): string[] {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const normalized: string[] = [];
  for (const part of parts) {
    const chord = normalizeKeyChord(part);
    if (chord && !normalized.includes(chord)) {
      normalized.push(chord);
    }
  }
  return normalized;
}

type KeybindingTarget =
  | { readonly tier: "global"; readonly action: GlobalKeyAction }
  | { readonly tier: "stage"; readonly action: StageKeyAction };

function buildKeybindingUpdate(
  target: KeybindingTarget,
  chords: readonly string[],
): KeybindingUpdate {
  return target.tier === "global"
    ? { tier: "global", action: target.action, chords }
    : { tier: "stage", action: target.action, chords };
}

export function mountCommandPalette(
  hostViewport: HTMLElement,
  callbacks: CommandPaletteCallbacks,
  initialModeOrOptions: PaletteViewMode | MountCommandPaletteOptions = "commands",
): MountedCommandPalette {
  const doc = hostViewport.ownerDocument;
  const standaloneSettings =
    typeof initialModeOrOptions === "object"
      ? Boolean(initialModeOrOptions.standaloneSettings)
      : false;
  let viewMode: PaletteViewMode = standaloneSettings
    ? "settings"
    : typeof initialModeOrOptions === "string"
      ? initialModeOrOptions
      : (initialModeOrOptions.initialMode ?? "commands");
  let query = "";
  let selectedIndex = 0;
  let recordingTarget: KeybindingTarget | null = null;
  let currentCommands: PaletteCommandDescriptor[] = [];

  const backdropEl = doc.createElement("div");
  backdropEl.className = "presentor-palette-backdrop";
  if (standaloneSettings) {
    backdropEl.setAttribute("data-presentor-settings-modal", "");
  } else {
    backdropEl.setAttribute("data-presentor-palette", "");
  }
  backdropEl.setAttribute("data-standalone-settings", standaloneSettings ? "true" : "false");
  backdropEl.setAttribute("data-palette-view", viewMode);

  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-presentor-palette-styles", "");
  styleEl.textContent = COMMAND_PALETTE_CSS;
  backdropEl.appendChild(styleEl);

  const dialogEl = doc.createElement("div");
  dialogEl.className = "presentor-palette-dialog";
  dialogEl.tabIndex = -1;
  dialogEl.setAttribute("data-presentor-palette-dialog", "");
  dialogEl.setAttribute("role", "dialog");
  dialogEl.setAttribute(
    "aria-label",
    standaloneSettings ? "Keybinding Settings" : "Presenter Command Palette",
  );
  backdropEl.appendChild(dialogEl);

  backdropEl.addEventListener("click", (event) => {
    if (event.target === backdropEl) {
      callbacks.onClose();
    }
  });

  const headerEl = doc.createElement("div");
  headerEl.className = "presentor-palette-header";
  dialogEl.appendChild(headerEl);

  const searchInput = doc.createElement("input");
  searchInput.type = "text";
  searchInput.className = "presentor-palette-search";
  searchInput.setAttribute("data-palette-search", "");
  searchInput.placeholder = "Jump to Scene or Bookmark, Reset Session, Presenter View, Settings…";

  const backBtn = doc.createElement("button");
  backBtn.type = "button";
  backBtn.className = "presentor-settings-btn";
  backBtn.setAttribute("data-palette-back", "");
  backBtn.textContent = "← Commands";
  backBtn.addEventListener("click", () => {
    recordingTarget = null;
    viewMode = "commands";
    render();
    searchInput.focus({ preventScroll: true });
  });

  const settingsTitleEl = doc.createElement("span");
  settingsTitleEl.style.fontWeight = "700";
  settingsTitleEl.style.fontSize = "14px";
  settingsTitleEl.style.flex = "1";
  settingsTitleEl.textContent = "Keybinding Settings (keybindings.json)";

  const resetDefaultsBtn = doc.createElement("button");
  resetDefaultsBtn.type = "button";
  resetDefaultsBtn.className = "presentor-settings-btn";
  resetDefaultsBtn.setAttribute("data-settings-reset-defaults", "");
  resetDefaultsBtn.textContent = "Reset Defaults";
  resetDefaultsBtn.addEventListener("click", () => {
    recordingTarget = null;
    void Promise.resolve(callbacks.onResetKeybindings?.()).then(() => {
      if (backdropEl.isConnected) {
        render();
      }
    });
  });

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "presentor-settings-btn presentor-settings-close";
  closeBtn.setAttribute("data-settings-close", "");
  closeBtn.setAttribute("aria-label", "Close Settings");
  closeBtn.title = "Close Settings";
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => {
    callbacks.onClose();
  });

  const listEl = doc.createElement("div");
  listEl.className = "presentor-palette-list";
  listEl.setAttribute("data-palette-list", "");
  listEl.setAttribute("role", "listbox");

  const settingsBodyEl = doc.createElement("div");
  settingsBodyEl.className = "presentor-settings-body";
  settingsBodyEl.setAttribute("data-palette-settings", "");

  searchInput.addEventListener("input", () => {
    query = searchInput.value;
    selectedIndex = 0;
    renderCommandList();
  });

  function buildCommands(snap: CommandPaletteContextSnapshot): PaletteCommandDescriptor[] {
    const items: PaletteCommandDescriptor[] = [];

    // 1. Drifted Sessions surfaced prominently at top
    for (const session of snap.sessions) {
      if (session.drifted) {
        items.push({
          id: `reset-session:${session.name}`,
          kind: "reset-session",
          label: `Reset Session: ${session.name}`,
          subtitle: `Drifted off-script (${session.url} → ${session.scriptedUrl})`,
          badge: "DRIFTED",
          searchText: `reset session ${session.name} drifted off-script recover`,
          sessionName: session.name,
          drifted: true,
          execute: () => {
            callbacks.onResetSession(session.name);
            callbacks.onClose();
          },
        });
      }
    }

    // 2. Disengage Session when Session Focus holds
    if (snap.focus.owner === "session") {
      const focusedName = snap.focus.sessionName;
      items.push({
        id: "session:disengage",
        kind: "disengage-session",
        label: `Disengage Session (${focusedName})`,
        subtitle: "Return keyboard control to Stage Focus",
        badge: "Focus",
        searchText: `disengage session ${focusedName} unfocus return stage focus`,
        sessionName: focusedName,
        execute: () => {
          callbacks.onDisengageSession();
          callbacks.onClose();
        },
      });
    }

    // 3. Jump to any Scene
    for (const scene of snap.scenes) {
      const displayTitle = scene.title ? `${scene.title} (${scene.id})` : scene.id;
      items.push({
        id: `scene:${scene.id}`,
        kind: "scene",
        label: `Jump to Scene ${scene.index + 1}: ${scene.title ?? scene.id}`,
        subtitle: scene.active ? `Active · ${displayTitle}` : displayTitle,
        badge: `Scene ${scene.index + 1}`,
        searchText: `jump to scene ${scene.index + 1} ${scene.id} ${scene.title ?? ""}`,
        sceneId: scene.id,
        sceneIndex: scene.index,
        execute: () => {
          callbacks.onJumpToScene(scene.index);
          callbacks.onClose();
        },
      });
    }

    // 4. Jump to any named Bookmark
    for (const bm of snap.bookmarks) {
      items.push({
        id: `bookmark:${bm.name}`,
        kind: "bookmark",
        label: `Jump to Bookmark: ${bm.name}`,
        subtitle: `${bm.sceneId} · Step ${bm.sceneStepIndex}`,
        badge: "Bookmark",
        searchText: `jump to bookmark ${bm.name} ${bm.sceneId}`,
        bookmarkName: bm.name,
        execute: () => {
          callbacks.onJumpToBookmark(bm.name);
          callbacks.onClose();
        },
      });
    }

    // 5. Non-drifted Sessions Reset Session
    for (const session of snap.sessions) {
      if (!session.drifted) {
        items.push({
          id: `reset-session:${session.name}`,
          kind: "reset-session",
          label: `Reset Session: ${session.name}`,
          subtitle: `On-script (${session.scriptedUrl})`,
          badge: "Session",
          searchText: `reset session ${session.name} reload`,
          sessionName: session.name,
          drifted: false,
          execute: () => {
            callbacks.onResetSession(session.name);
            callbacks.onClose();
          },
        });
      }
    }

    // 6. Manual Preflight trigger in authoring dev mode
    if (snap.devMode && callbacks.onRunPreflight) {
      items.push({
        id: "preflight:run",
        kind: "run-preflight",
        label: "Run Preflight",
        subtitle: "Execute Preflight checks, managed services & Session readiness",
        badge: "Preflight",
        searchText: "run preflight re-run retry verify services readiness check",
        execute: () => {
          void callbacks.onRunPreflight?.();
          callbacks.onClose();
        },
      });
    }

    // 7. Open / Close Secondary Presenter View Window
    items.push({
      id: "presenter-view:toggle",
      kind: "presenter-view",
      label: snap.presenterViewOpen ? "Close Presenter View" : "Open Presenter View",
      subtitle: "Secondary speaker notes, timer, Bookmarks & Session status window",
      badge: snap.presenterViewOpen ? "Open" : "Window",
      searchText: `${snap.presenterViewOpen ? "close" : "open"} toggle presenter view speaker notes timer secondary window`,
      execute: () => {
        callbacks.onTogglePresenterView();
        callbacks.onClose();
      },
    });

    // 8. Enter / Exit Full Screen
    const isFullscreen = Boolean(snap.fullscreen);
    items.push({
      id: "stage:fullscreen",
      kind: "fullscreen",
      label: isFullscreen ? "Exit Full Screen" : "Enter Full Screen",
      subtitle: isFullscreen
        ? "Return Stage from full screen to windowed mode"
        : "Expand Stage to full screen",
      badge: isFullscreen ? "Full Screen" : "Window",
      searchText: `${isFullscreen ? "exit leave" : "enter"} toggle full screen fullscreen windowed stage`,
      execute: () => {
        callbacks.onToggleFullscreen?.();
        callbacks.onClose();
      },
    });

    // 9. Interactive Keybinding Settings
    items.push({
      id: "settings:keybindings",
      kind: "settings",
      label: "Keybinding Settings",
      subtitle: "View and edit global & stage shortcuts in keybindings.json",
      badge: "Settings",
      searchText: "keybinding settings shortcuts keys preferences keybindings.json customize",
      execute: () => {
        viewMode = "settings";
        recordingTarget = null;
        render();
      },
    });

    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 0);

    if (tokens.length === 0) {
      return items;
    }

    return items.filter((item) => {
      const hay = item.searchText.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }

  function renderCommandList(): void {
    const snap = callbacks.getSnapshot();
    currentCommands = buildCommands(snap);
    if (selectedIndex >= currentCommands.length) {
      selectedIndex = 0;
    }

    listEl.innerHTML = "";
    if (currentCommands.length === 0) {
      const emptyEl = doc.createElement("div");
      emptyEl.className = "presentor-palette-empty";
      emptyEl.setAttribute("data-palette-empty", "");
      emptyEl.textContent = "No matching commands";
      listEl.appendChild(emptyEl);
      return;
    }

    currentCommands.forEach((cmd, idx) => {
      const itemBtn = doc.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "presentor-palette-item";
      itemBtn.setAttribute("role", "option");
      itemBtn.setAttribute("data-palette-item", "");
      itemBtn.setAttribute("data-command-id", cmd.id);
      itemBtn.setAttribute("data-command-kind", cmd.kind);
      itemBtn.setAttribute("data-selected", idx === selectedIndex ? "true" : "false");
      itemBtn.setAttribute("aria-selected", idx === selectedIndex ? "true" : "false");

      if (cmd.sceneId !== undefined) {
        itemBtn.setAttribute("data-scene-id", cmd.sceneId);
      }
      if (cmd.sceneIndex !== undefined) {
        itemBtn.setAttribute("data-scene-index", String(cmd.sceneIndex));
      }
      if (cmd.bookmarkName !== undefined) {
        itemBtn.setAttribute("data-bookmark-name", cmd.bookmarkName);
      }
      if (cmd.sessionName !== undefined) {
        itemBtn.setAttribute("data-session-name", cmd.sessionName);
      }
      if (cmd.drifted !== undefined) {
        itemBtn.setAttribute("data-session-drifted", cmd.drifted ? "true" : "false");
      }

      const mainEl = doc.createElement("div");
      mainEl.className = "presentor-palette-item-main";

      const labelEl = doc.createElement("span");
      labelEl.className = "presentor-palette-item-label";
      labelEl.textContent = cmd.label;
      mainEl.appendChild(labelEl);

      const subEl = doc.createElement("span");
      subEl.className = "presentor-palette-item-sub";
      subEl.textContent = cmd.subtitle;
      mainEl.appendChild(subEl);

      const badgeEl = doc.createElement("span");
      badgeEl.className = "presentor-palette-badge";
      if (cmd.drifted) {
        badgeEl.setAttribute("data-drift-badge", "true");
      }
      badgeEl.textContent = cmd.badge;

      itemBtn.appendChild(mainEl);
      itemBtn.appendChild(badgeEl);

      itemBtn.addEventListener("mouseenter", () => {
        if (selectedIndex !== idx) {
          selectedIndex = idx;
          updateSelectedAttributes();
        }
      });

      itemBtn.addEventListener("click", () => {
        cmd.execute();
      });

      listEl.appendChild(itemBtn);
    });
  }

  function updateSelectedAttributes(): void {
    const itemEls = listEl.querySelectorAll<HTMLElement>("[data-palette-item]");
    itemEls.forEach((el, idx) => {
      const sel = idx === selectedIndex ? "true" : "false";
      el.setAttribute("data-selected", sel);
      el.setAttribute("aria-selected", sel);
    });
  }

  type SettingsSectionSpec =
    | {
        readonly tier: "global";
        readonly headingText: string;
        readonly actions: ReadonlyArray<GlobalKeyAction>;
      }
    | {
        readonly tier: "stage";
        readonly headingText: string;
        readonly actions: ReadonlyArray<StageKeyAction>;
      };

  function renderSettingsSection(
    section: SettingsSectionSpec,
    snap: CommandPaletteContextSnapshot,
  ): HTMLElement {
    const { tier, headingText } = section;
    const secEl = doc.createElement("section");
    secEl.className = "presentor-settings-section";
    secEl.setAttribute("data-settings-tier", tier);

    const hEl = doc.createElement("h2");
    hEl.className = "presentor-settings-heading";
    hEl.textContent = headingText;
    secEl.appendChild(hEl);

    const targets: KeybindingTarget[] =
      section.tier === "global"
        ? section.actions.map((action) => ({ tier: "global", action }))
        : section.actions.map((action) => ({ tier: "stage", action }));

    for (const target of targets) {
      const { action } = target;
      const boundChords =
        target.tier === "global"
          ? snap.keybindings.global[target.action]
          : snap.keybindings.stage[target.action];
      const isRecording =
        recordingTarget?.tier === target.tier && recordingTarget?.action === action;

      const rowEl = doc.createElement("div");
      rowEl.className = "presentor-settings-row";
      rowEl.setAttribute("data-keybinding-row", action);
      rowEl.setAttribute("data-keybinding-tier", target.tier);
      rowEl.setAttribute("data-recording", isRecording ? "true" : "false");

      const labelWrap = doc.createElement("div");
      labelWrap.className = "presentor-settings-label";
      const strongEl = doc.createElement("strong");
      strongEl.textContent = ACTION_LABELS[action];
      const codeEl = doc.createElement("span");
      codeEl.setAttribute("data-keybinding-chords", action);
      codeEl.textContent = `${target.tier}.${action} · ${boundChords.join(", ") || "Unbound"}`;
      labelWrap.appendChild(strongEl);
      labelWrap.appendChild(codeEl);

      const controlsWrap = doc.createElement("div");
      controlsWrap.className = "presentor-settings-controls";

      const chordInput = doc.createElement("input");
      chordInput.type = "text";
      chordInput.className = "presentor-settings-input";
      chordInput.setAttribute("data-keybinding-input", action);
      chordInput.value = boundChords.join(", ");
      chordInput.placeholder = "e.g. Cmd+K";

      const saveRow = (): void => {
        const parsed = parseChordsListFromInput(chordInput.value);
        recordingTarget = null;
        void Promise.resolve(
          callbacks.onUpdateKeybinding(buildKeybindingUpdate(target, parsed)),
        ).then(() => {
          if (backdropEl.isConnected) {
            render();
          }
        });
      };

      chordInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          saveRow();
        } else if (
          !e.isTrusted &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          recordingTarget === null
        ) {
          if (e.key.length === 1) {
            e.preventDefault();
            e.stopPropagation();
            chordInput.value += e.key;
          } else if (e.key === "Backspace") {
            e.preventDefault();
            e.stopPropagation();
            chordInput.value = chordInput.value.slice(0, -1);
          }
        }
      });

      const saveBtn = doc.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "presentor-settings-btn";
      saveBtn.setAttribute("data-keybinding-save", action);
      saveBtn.textContent = "Save";
      saveBtn.addEventListener("click", () => {
        saveRow();
      });

      const recordBtn = doc.createElement("button");
      recordBtn.type = "button";
      recordBtn.className = "presentor-settings-btn";
      recordBtn.setAttribute("data-keybinding-record", action);
      recordBtn.setAttribute("data-active", isRecording ? "true" : "false");
      recordBtn.textContent = isRecording ? "Press keys…" : "Record";
      recordBtn.addEventListener("click", () => {
        if (isRecording) {
          recordingTarget = null;
        } else {
          recordingTarget = target;
        }
        render();
        if (recordingTarget !== null) {
          dialogEl.focus({ preventScroll: true });
        }
      });

      controlsWrap.appendChild(chordInput);
      controlsWrap.appendChild(saveBtn);
      controlsWrap.appendChild(recordBtn);

      rowEl.appendChild(labelWrap);
      rowEl.appendChild(controlsWrap);
      secEl.appendChild(rowEl);
    }

    return secEl;
  }

  function renderSettingsView(): void {
    const snap = callbacks.getSnapshot();
    settingsBodyEl.innerHTML = "";
    settingsBodyEl.appendChild(
      renderSettingsSection(
        {
          tier: "global",
          headingText: "Global Shortcuts (Active even during Session Focus)",
          actions: GLOBAL_KEY_ACTIONS,
        },
        snap,
      ),
    );
    settingsBodyEl.appendChild(
      renderSettingsSection(
        {
          tier: "stage",
          headingText: "Stage Shortcuts (Active during Stage Focus)",
          actions: STAGE_KEY_ACTIONS,
        },
        snap,
      ),
    );
  }

  function render(): void {
    backdropEl.setAttribute("data-palette-view", viewMode);
    headerEl.innerHTML = "";

    if (viewMode === "commands") {
      if (settingsBodyEl.isConnected) {
        settingsBodyEl.remove();
      }
      headerEl.appendChild(searchInput);
      if (!listEl.isConnected) {
        dialogEl.appendChild(listEl);
      }
      renderCommandList();
    } else {
      if (listEl.isConnected) {
        listEl.remove();
      }
      if (!standaloneSettings) {
        headerEl.appendChild(backBtn);
      }
      headerEl.appendChild(settingsTitleEl);
      headerEl.appendChild(resetDefaultsBtn);
      if (standaloneSettings) {
        headerEl.appendChild(closeBtn);
      }
      if (!settingsBodyEl.isConnected) {
        dialogEl.appendChild(settingsBodyEl);
      }
      renderSettingsView();
    }
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    const snap = callbacks.getSnapshot();

    // 1. If actively recording a new shortcut in Settings, capture any chord first!
    if (viewMode === "settings" && recordingTarget !== null) {
      if (
        event.key === "Escape" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        recordingTarget = null;
        renderSettingsView();
        return true;
      }

      const recordedChord = normalizeKeyboardEventChord(event);
      if (recordedChord) {
        event.preventDefault();
        event.stopPropagation();
        const target = recordingTarget;
        recordingTarget = null;
        void Promise.resolve(
          callbacks.onUpdateKeybinding(buildKeybindingUpdate(target, [recordedChord])),
        ).then(() => {
          if (backdropEl.isConnected) {
            renderSettingsView();
          }
        });
        return true;
      }
      return true;
    }

    // 2. Global presenter chords: openPalette closes; other global overrides close palette & execute
    const globalMatch = matchGlobalKeybinding(event, snap.keybindings);
    if (globalMatch) {
      if (globalMatch.action === "openPalette") {
        event.preventDefault();
        event.stopPropagation();
        callbacks.onClose();
        return true;
      }
      callbacks.onClose();
      return false;
    }

    // 3. Escape closes the palette
    if (
      event.key === "Escape" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      callbacks.onClose();
      return true;
    }

    if (viewMode === "settings") {
      // Let inputs inside Settings handle typing; block underlying Stage shortcuts
      return true;
    }

    // 4. Commands view navigation & filtering
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      if (currentCommands.length > 0) {
        selectedIndex = (selectedIndex + 1) % currentCommands.length;
        updateSelectedAttributes();
      }
      return true;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (currentCommands.length > 0) {
        selectedIndex = (selectedIndex - 1 + currentCommands.length) % currentCommands.length;
        updateSelectedAttributes();
      }
      return true;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const selected = currentCommands[selectedIndex];
      if (selected) {
        selected.execute();
      }
      return true;
    }

    // Support synthetic pressKey() character typing & Backspace in headless DOM environments
    if (!event.isTrusted && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (event.key.length === 1) {
        event.preventDefault();
        searchInput.value += event.key;
        query = searchInput.value;
        selectedIndex = 0;
        renderCommandList();
        return true;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        searchInput.value = searchInput.value.slice(0, -1);
        query = searchInput.value;
        selectedIndex = 0;
        renderCommandList();
        return true;
      }
    }

    return true;
  }

  render();
  hostViewport.appendChild(backdropEl);
  if (viewMode === "commands") {
    searchInput.focus({ preventScroll: true });
  } else {
    dialogEl.focus({ preventScroll: true });
  }

  return {
    get element() {
      return backdropEl;
    },
    get viewMode() {
      return viewMode;
    },
    get standaloneSettings() {
      return standaloneSettings;
    },
    openSettingsView() {
      viewMode = "settings";
      recordingTarget = null;
      render();
      dialogEl.focus({ preventScroll: true });
    },
    openCommandsView() {
      if (standaloneSettings) {
        return;
      }
      viewMode = "commands";
      recordingTarget = null;
      render();
      searchInput.focus({ preventScroll: true });
    },
    refresh() {
      if (!backdropEl.isConnected) {
        return;
      }
      if (viewMode === "commands") {
        renderCommandList();
      } else if (recordingTarget === null) {
        renderSettingsView();
      }
    },
    handleKeyDown,
    destroy() {
      backdropEl.remove();
    },
  };
}

import {
  applyKeybindingUpdate,
  createDefaultKeybindingsConfig,
  resolveKeybindings,
} from "/dist/keybindings/keybindings.js";
import { mountPreflightGateView } from "/dist/preflight/preflight-gate-view.js";
import { mountStage } from "/dist/stage/mount-stage.js";
import { mountStageShell } from "/dist/stage/stage-shell.js";

const desktopEl = document.querySelector("[data-desktop]");
const workspaceEl = document.querySelector(".desktop-workspace");
const windowEl = document.querySelector("[data-app-window]");
const hostEl = document.querySelector("[data-window-host]");
const menubarStatusEl = document.querySelector("[data-menubar-status]");

const deckButtons = [...document.querySelectorAll("[data-deck-btn]")];
const platformButtons = [...document.querySelectorAll("[data-platform-btn]")];
const preflightToggleBtn = document.querySelector("[data-preflight-toggle]");
const openPaletteBtn = document.querySelector("[data-open-palette]");
const stepPrevBtn = document.querySelector("[data-step-prev]");
const stepNextBtn = document.querySelector("[data-step-next]");
const stepReadoutEl = document.querySelector("[data-step-readout]");
const restoreBtn = document.querySelector("[data-restore-window]");
const exitFsBtn = document.querySelector("[data-exit-fs]");
const tlButtons = [...document.querySelectorAll("[data-tl]")];

const decksResponse = await fetch("/api/decks");
const decks = await decksResponse.json();

const state = {
  deckKey: "skills",
  platform: "darwin",
  fullscreen: false,
  maximized: false,
  minimized: false,
  preflightLocked: false,
  userKeybindings: undefined,
  stepByDeck: { skills: 0, tracer: 0 },
};

let shell = null;
let stage = null;
let gateView = null;

function getCurrentDeck() {
  return decks[state.deckKey] ?? decks.skills;
}

function getResolvedBindings() {
  return resolveKeybindings(state.userKeybindings, getCurrentDeck().keybindings);
}

function sizeAppWindowToWorkspace() {
  if (state.fullscreen || state.maximized) {
    windowEl.style.width = "";
    windowEl.style.height = "";
    return;
  }
  const rect = workspaceEl.getBoundingClientRect();
  const availW = Math.max(480, Math.floor(rect.width - 32));
  const availH = Math.max(300, Math.floor(rect.height - 20));
  const headerH = 38;
  // Exact 16:9 Stage below the 38px header bar, sized cleanly in integer CSS pixels
  let stageH = Math.max(200, availH - headerH);
  let stageW = Math.round((stageH * 16) / 9);
  if (stageW > availW) {
    stageW = availW;
    stageH = Math.round((stageW * 9) / 16);
  }
  windowEl.style.width = `${stageW}px`;
  windowEl.style.height = `${stageH + headerH}px`;
}

function getViewportSize() {
  sizeAppWindowToWorkspace();
  const rect = windowEl.getBoundingClientRect();
  const width = Math.max(320, Math.round(rect.width) || 960);
  const height = Math.max(200, Math.round(rect.height) || 578);
  return shell
    ? shell.computeContentViewport(width, height)
    : { width, height };
}

function syncChromeUi() {
  desktopEl.setAttribute("data-platform", state.platform);
  desktopEl.setAttribute("data-fullscreen", state.fullscreen ? "true" : "false");
  desktopEl.setAttribute("data-maximized", state.maximized ? "true" : "false");
  desktopEl.setAttribute("data-minimized", state.minimized ? "true" : "false");

  deckButtons.forEach((btn) => {
    btn.setAttribute(
      "data-active",
      btn.getAttribute("data-deck-btn") === state.deckKey ? "true" : "false",
    );
  });

  platformButtons.forEach((btn) => {
    btn.setAttribute(
      "data-active",
      btn.getAttribute("data-platform-btn") === state.platform ? "true" : "false",
    );
  });

  preflightToggleBtn.setAttribute("data-active", state.preflightLocked ? "true" : "false");
  preflightToggleBtn.textContent = state.preflightLocked
    ? "Unlock Stage"
    : "Simulate Preflight";

  if (state.fullscreen) {
    menubarStatusEl.textContent = "Full Screen · Header Collapsed";
  } else if (state.preflightLocked) {
    menubarStatusEl.textContent = "Preflight Active · Settings Gear Disabled";
  } else {
    menubarStatusEl.textContent = "Windowed Mode · 38px Header Active";
  }

  if (stage) {
    const total = stage.steps.length;
    const cur = stage.activeStepIndex;
    state.stepByDeck[state.deckKey] = cur;
    stepReadoutEl.textContent = `Step ${cur + 1} / ${total}`;
  } else {
    stepReadoutEl.textContent = "Preflight Gate";
  }
}

function syncViewportDimensions() {
  const vp = getViewportSize();
  gateView?.resizeViewport(vp.width, vp.height);
  stage?.resizeViewport(vp.width, vp.height);
}

function setFullscreen(nextFullscreen) {
  state.fullscreen = Boolean(nextFullscreen);
  shell?.setFullscreen(state.fullscreen);
  stage?.syncFullscreenState(state.fullscreen);
  syncChromeUi();
  sizeAppWindowToWorkspace();
  // Resize after CSS transition settles as well as immediately
  syncViewportDimensions();
  requestAnimationFrame(syncViewportDimensions);
  setTimeout(syncViewportDimensions, 260);
}

function destroyActiveView() {
  gateView?.destroy();
  gateView = null;
  stage?.destroy();
  stage = null;
  shell?.destroy();
  shell = null;
}

async function mountInnerApp() {
  destroyActiveView();
  const deck = getCurrentDeck();

  shell = mountStageShell({
    hostContainer: hostEl,
    title: deck.title,
    fullscreen: state.fullscreen,
    stageLocked: state.preflightLocked,
    platform: state.platform,
    windowControls: {
      maximized: state.maximized,
      onMinimize: () => {
        state.minimized = true;
        syncChromeUi();
      },
      onToggleMaximize: () => {
        state.maximized = !state.maximized;
        syncChromeUi();
        setTimeout(syncViewportDimensions, 280);
        return state.maximized;
      },
      onClose: () => {
        state.minimized = true;
        syncChromeUi();
      },
    },
    onToggleSettings: () => {
      stage?.toggleSettings();
    },
  });

  if (state.preflightLocked) {
    gateView = mountPreflightGateView({
      hostContainer: shell.contentElement,
      deckTitle: deck.title,
      viewport: getViewportSize(),
      initialState: {
        status: "running",
        phase: "readiness",
        logs: [
          {
            stream: "system",
            source: "preflight",
            text: `[preflight] Verifying Deck "${deck.title}"...\n`,
            timestamp: Date.now(),
          },
          {
            stream: "stdout",
            source: "service",
            text: `[preflight] Polling readiness — Settings icon stays disabled until Stage unlocks.\n`,
            timestamp: Date.now(),
          },
        ],
        stdout: "",
        stderr: "",
        output:
          `[preflight] Verifying Deck "${deck.title}"...\n` +
          `[preflight] Notice the top-right Settings gear icon is disabled while Preflight locks the Stage.\n` +
          `[preflight] Click "Skip Preflight" or "Unlock Stage" below to unlock.`,
        error: null,
        failureKind: null,
        scriptExitCode: null,
        services: [],
        readiness: {},
        runCount: 1,
      },
      onRetry: () => {},
      onSkip: () => {
        state.preflightLocked = false;
        void mountInnerApp();
      },
    });
    syncChromeUi();
    return;
  }

  stage = await mountStage(deck, {
    hostContainer: shell.contentElement,
    viewport: getViewportSize(),
    devMode: false,
    keybindings: getResolvedBindings(),
    fullscreen: state.fullscreen,
    onToggleFullscreen: () => {
      setFullscreen(!state.fullscreen);
      return state.fullscreen;
    },
    onSetFullscreen: (fs) => {
      setFullscreen(fs);
      return state.fullscreen;
    },
    onUpdateKeybinding: (update) => {
      state.userKeybindings = applyKeybindingUpdate(state.userKeybindings, update);
      stage?.setKeybindings(getResolvedBindings());
    },
    onResetKeybindings: () => {
      state.userKeybindings = createDefaultKeybindingsConfig();
      stage?.setKeybindings(getResolvedBindings());
    },
    onStateChange: () => {
      shell?.setSettingsOpen(Boolean(stage?.settingsOpen));
      syncChromeUi();
    },
  });

  const savedStep = state.stepByDeck[state.deckKey] ?? 0;
  for (let i = 0; i < savedStep && stage.activeStepIndex < savedStep; i++) {
    stage.stepForward();
  }

  shell.setStageLocked(false);
  syncChromeUi();
}

const resizeObserver = new ResizeObserver(() => {
  sizeAppWindowToWorkspace();
  syncViewportDimensions();
});
resizeObserver.observe(workspaceEl);
resizeObserver.observe(windowEl);

deckButtons.forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.currentTarget.blur();
    const nextKey = btn.getAttribute("data-deck-btn");
    if (nextKey && nextKey !== state.deckKey) {
      state.deckKey = nextKey;
      void mountInnerApp();
    }
  });
});

platformButtons.forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.currentTarget.blur();
    const nextPlatform = btn.getAttribute("data-platform-btn");
    if (nextPlatform && nextPlatform !== state.platform) {
      state.platform = nextPlatform;
      void mountInnerApp();
    }
  });
});

preflightToggleBtn.addEventListener("click", (e) => {
  e.currentTarget.blur();
  state.preflightLocked = !state.preflightLocked;
  void mountInnerApp();
});

openPaletteBtn.addEventListener("click", (e) => {
  e.currentTarget.blur();
  if (!state.preflightLocked) {
    stage?.togglePalette();
  }
});

stepPrevBtn.addEventListener("click", (e) => {
  e.currentTarget.blur();
  stage?.stepBack();
});

stepNextBtn.addEventListener("click", (e) => {
  e.currentTarget.blur();
  stage?.stepForward();
});

restoreBtn.addEventListener("click", () => {
  state.minimized = false;
  syncChromeUi();
});

exitFsBtn.addEventListener("click", () => {
  setFullscreen(false);
});

tlButtons.forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const kind = btn.getAttribute("data-tl");
    if (kind === "fullscreen") {
      setFullscreen(!state.fullscreen);
    } else if (kind === "minimize" || kind === "close") {
      state.minimized = true;
      syncChromeUi();
    }
  });
});

await mountInnerApp();

import type { PreflightStateSnapshot, StageDimensions } from "../stage/types.js";

const PREFLIGHT_GATE_CSS = `
.presentor-preflight-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  background: #090d16;
  color: #f8fafc;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
  box-sizing: border-box;
  overflow: hidden;
  user-select: text;
}

.presentor-preflight-panel {
  width: min(960px, 100%);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 16px;
  background: #0f172a;
  border: 1px solid #1e293b;
  border-radius: 12px;
  padding: 24px;
  box-sizing: border-box;
}

.presentor-preflight-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.presentor-preflight-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.presentor-preflight-badge {
  font-size: 12px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  text-transform: uppercase;
  background: #1e293b;
  color: #93c5fd;
}

.presentor-preflight-viewport[data-preflight-status="failed"] .presentor-preflight-badge {
  background: #450a0a;
  color: #fca5a5;
}

.presentor-preflight-error {
  margin: 0;
  padding: 12px 14px;
  border-radius: 8px;
  background: #450a0a;
  border: 1px solid #7f1d1d;
  color: #fecaca;
  font-size: 13px;
  line-height: 1.5;
}

.presentor-preflight-logs {
  margin: 0;
  padding: 14px;
  border-radius: 8px;
  background: #020617;
  border: 1px solid #1e293b;
  color: #e2e8f0;
  font-size: 12px;
  line-height: 1.5;
  min-height: 180px;
  max-height: 420px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.presentor-preflight-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}

.presentor-preflight-retry {
  appearance: none;
  border: 1px solid #3b82f6;
  background: #1d4ed8;
  color: #ffffff;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 16px;
  border-radius: 6px;
  cursor: pointer;
}

.presentor-preflight-retry:disabled {
  opacity: 0.5;
  cursor: default;
}

.presentor-preflight-skip {
  appearance: none;
  border: 1px solid #475569;
  background: #1e293b;
  color: #e2e8f0;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 16px;
  border-radius: 6px;
  cursor: pointer;
}
`;

export interface PreflightGateViewOptions {
  hostContainer: HTMLElement;
  deckTitle?: string;
  viewport: StageDimensions;
  initialState: PreflightStateSnapshot;
  onRetry: () => void;
  onSkip?: () => void;
}

export interface PreflightGateView {
  readonly viewportElement: HTMLElement;
  update(state: PreflightStateSnapshot): void;
  resizeViewport(width: number, height: number): void;
  destroy(): void;
}

function describePhase(state: PreflightStateSnapshot): string {
  if (state.status === "failed") {
    return "Preflight Failed — Stage Locked";
  }
  switch (state.phase) {
    case "script":
      return "Running Preflight verification script…";
    case "services":
      return "Starting managed Target App services…";
    case "readiness":
      return "Polling Session HTTP readiness…";
    default:
      return "Verifying Deck Preflight…";
  }
}

export function mountPreflightGateView(options: PreflightGateViewOptions): PreflightGateView {
  const doc = options.hostContainer.ownerDocument;

  const viewportEl = doc.createElement("div");
  viewportEl.className = "presentor-preflight-viewport";
  viewportEl.setAttribute("data-presentor-viewport", "");
  viewportEl.style.width = `${options.viewport.width}px`;
  viewportEl.style.height = `${options.viewport.height}px`;

  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-presentor-preflight-styles", "");
  styleEl.textContent = PREFLIGHT_GATE_CSS;
  viewportEl.appendChild(styleEl);

  const panelEl = doc.createElement("div");
  panelEl.className = "presentor-preflight-panel";
  panelEl.setAttribute("data-presentor-preflight-gate", "");

  const headerEl = doc.createElement("div");
  headerEl.className = "presentor-preflight-header";

  const titleEl = doc.createElement("h1");
  titleEl.className = "presentor-preflight-title";
  titleEl.setAttribute("data-presentor-preflight-status", "");
  headerEl.appendChild(titleEl);

  const badgeEl = doc.createElement("span");
  badgeEl.className = "presentor-preflight-badge";
  headerEl.appendChild(badgeEl);
  panelEl.appendChild(headerEl);

  const errorEl = doc.createElement("p");
  errorEl.className = "presentor-preflight-error";
  errorEl.setAttribute("data-presentor-preflight-error", "");
  panelEl.appendChild(errorEl);

  const logsEl = doc.createElement("pre");
  logsEl.className = "presentor-preflight-logs";
  logsEl.setAttribute("data-presentor-preflight-logs", "");
  panelEl.appendChild(logsEl);

  const actionsEl = doc.createElement("div");
  actionsEl.className = "presentor-preflight-actions";

  let skipBtn: HTMLButtonElement | null = null;
  if (options.onSkip) {
    skipBtn = doc.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "presentor-preflight-skip";
    skipBtn.setAttribute("data-presentor-preflight-skip", "");
    skipBtn.textContent = "Skip Preflight";
    skipBtn.addEventListener("click", () => {
      options.onSkip?.();
    });
    actionsEl.appendChild(skipBtn);
  }

  const retryBtn = doc.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "presentor-preflight-retry";
  retryBtn.setAttribute("data-presentor-preflight-retry", "");
  retryBtn.textContent = "Retry Preflight";
  retryBtn.addEventListener("click", () => {
    options.onRetry();
  });
  actionsEl.appendChild(retryBtn);
  panelEl.appendChild(actionsEl);

  viewportEl.appendChild(panelEl);
  options.hostContainer.appendChild(viewportEl);

  function update(state: PreflightStateSnapshot): void {
    viewportEl.setAttribute("data-preflight-status", state.status);
    viewportEl.setAttribute("data-preflight-phase", state.phase);
    panelEl.setAttribute("data-preflight-status", state.status);
    panelEl.setAttribute("data-preflight-phase", state.phase);
    const prefix = options.deckTitle ? `${options.deckTitle} — ` : "";
    titleEl.textContent = `${prefix}${describePhase(state)}`;
    badgeEl.textContent = state.status;

    if (state.error) {
      errorEl.hidden = false;
      errorEl.textContent = state.error;
    } else {
      errorEl.hidden = true;
      errorEl.textContent = "";
    }

    logsEl.textContent = state.output;
    retryBtn.hidden = state.status !== "failed";
    retryBtn.disabled = state.status === "running";
    if (skipBtn) {
      skipBtn.hidden = state.status !== "running" && state.status !== "failed";
    }
  }

  update(options.initialState);

  return {
    get viewportElement() {
      return viewportEl;
    },
    update,
    resizeViewport(width: number, height: number) {
      viewportEl.style.width = `${width}px`;
      viewportEl.style.height = `${height}px`;
    },
    destroy() {
      viewportEl.remove();
    },
  };
}

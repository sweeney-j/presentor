import type { RawKeybindingsConfig } from "../keybindings/keybindings.js";
import type { RawViewportSpec } from "./session-viewport.js";

export interface StageDimensions {
  width: number;
  height: number;
}

export interface SessionDefinition {
  name: string;
  url: string;
  viewport: StageDimensions;
}

export interface PreflightServiceDefinition {
  readonly name: string;
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface PreflightDefinition {
  readonly script?: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly services: ReadonlyArray<PreflightServiceDefinition>;
  readonly timeoutMs: number;
  readonly intervalMs: number;
}

export type PreflightStatus = "running" | "passed" | "failed" | "skipped";

export type PreflightPhase = "idle" | "script" | "services" | "readiness" | "complete";

export type PreflightFailureKind = "script-exit" | "service-crash" | "readiness-timeout";

export interface PreflightLogEntry {
  readonly stream: "stdout" | "stderr" | "system";
  readonly source: string;
  readonly text: string;
  readonly timestamp: number;
}

export interface PreflightServiceStatus {
  readonly name: string;
  readonly command: string;
  readonly pid: number | null;
  readonly running: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
}

export interface SessionReadinessStatus {
  readonly sessionName: string;
  readonly url: string;
  readonly ready: boolean;
  readonly statusCode: number | null;
  readonly lastError: string | null;
  readonly attempts: number;
}

export interface PreflightStateSnapshot {
  readonly status: PreflightStatus;
  readonly phase: PreflightPhase;
  readonly logs: ReadonlyArray<PreflightLogEntry>;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
  readonly error: string | null;
  readonly failureKind: PreflightFailureKind | null;
  readonly scriptExitCode: number | null;
  readonly services: ReadonlyArray<PreflightServiceStatus>;
  readonly readiness: Readonly<Record<string, SessionReadinessStatus>>;
  readonly runCount: number;
}

export interface SceneScriptDescriptor {
  code: string;
  sourceUrl: string;
}

export interface LoadedSceneDefinition {
  id: string;
  title?: string;
  notes?: string;
  bookmark?: string;
  sourcePath: string;
  html: string;
  styles: string[];
  scripts: SceneScriptDescriptor[];
}

export interface DevAuthoringError {
  readonly message: string;
  readonly sourcePath?: string;
  readonly stack?: string;
}

export interface LoadedDeckBundle {
  title?: string;
  directory: string;
  stage: StageDimensions;
  sessions: Record<string, SessionDefinition>;
  preflight?: PreflightDefinition;
  scenes: LoadedSceneDefinition[];
  keybindings?: RawKeybindingsConfig;
  watchedFiles?: string[];
}

export interface StageLayoutMetrics {
  logicalWidth: number;
  logicalHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  scale: number;
  scaledWidth: number;
  scaledHeight: number;
  offsetX: number;
  offsetY: number;
}

export interface StepTransitionContext {
  readonly instant: boolean;
}

export interface SceneStepDefinition {
  readonly bookmark?: string;
  readonly title?: string;
  readonly notes?: string;
  enter(context: StepTransitionContext): void;
  back?(context: StepTransitionContext): void;
}

export interface SceneSessionHandle {
  readonly name: string;
  navigate(url: string): SceneSessionHandle;
  setUrl(url: string): SceneSessionHandle;
  setViewport(viewport: RawViewportSpec): SceneSessionHandle;
  send(event: string, payload?: unknown): SceneSessionHandle;
}

export interface SessionBridgeMessage<TPayload = unknown> {
  readonly event: string;
  readonly payload: TPayload;
}

export interface PresentorBridgeEnvelope<TPayload = unknown> {
  readonly source: "presentor";
  readonly type: "presentor:message";
  readonly event: string;
  readonly payload: TPayload;
}

export interface SceneHandle {
  readonly id: string;
  readonly index: number;
  readonly root: HTMLElement;
  readonly element: HTMLElement;
  querySelector<E extends Element = Element>(selector: string): E | null;
  querySelectorAll<E extends Element = Element>(selector: string): NodeListOf<E>;
  step(definition: SceneStepDefinition): void;
  bookmark(name: string): void;
  session(name: string): SceneSessionHandle;
}

export interface StageStepSummary {
  readonly index: number;
  readonly sceneId: string;
  readonly sceneIndex: number;
  readonly sceneStepIndex: number;
  readonly bookmark?: string;
  readonly title?: string;
  readonly notes?: string;
}

export interface BookmarkSummary {
  readonly name: string;
  readonly stepIndex: number;
  readonly sceneId: string;
  readonly sceneIndex: number;
  readonly sceneStepIndex: number;
}

export interface MountedSceneSummary {
  readonly id: string;
  readonly index: number;
  readonly title?: string;
  readonly notes?: string;
  readonly element: HTMLElement;
  readonly active: boolean;
  readonly stepCount: number;
  readonly activeStepIndex: number;
}

export interface SessionSlotGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly borderRadius: string;
  readonly opacity: number;
  readonly zIndex: number;
  readonly rotationDeg: number;
}

export type FocusState =
  | { readonly owner: "stage"; readonly sessionName: null }
  | { readonly owner: "session"; readonly sessionName: string };

export interface MountedSessionSummary {
  readonly name: string;
  readonly initialUrl: string;
  readonly scriptedUrl: string;
  readonly url: string;
  readonly drifted: boolean;
  readonly healthy: boolean;
  readonly healthError?: string;
  readonly defaultViewport: StageDimensions;
  readonly viewport: StageDimensions;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly lastBridgeMessage: SessionBridgeMessage | null;
  readonly hostElement: HTMLElement;
  readonly frameElement: HTMLIFrameElement;
  readonly activeSlotElement: HTMLElement | null;
  readonly geometry: SessionSlotGeometry | null;
}

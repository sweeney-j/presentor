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

export interface LoadedDeckBundle {
  title?: string;
  directory: string;
  stage: StageDimensions;
  sessions: Record<string, SessionDefinition>;
  scenes: LoadedSceneDefinition[];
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

export interface MountedSessionSummary {
  readonly name: string;
  readonly initialUrl: string;
  readonly scriptedUrl: string;
  readonly url: string;
  readonly drifted: boolean;
  readonly defaultViewport: StageDimensions;
  readonly viewport: StageDimensions;
  readonly visible: boolean;
  readonly lastBridgeMessage: SessionBridgeMessage | null;
  readonly hostElement: HTMLElement;
  readonly frameElement: HTMLIFrameElement;
  readonly activeSlotElement: HTMLElement | null;
  readonly geometry: SessionSlotGeometry | null;
}

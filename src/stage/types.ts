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

export interface SceneHandle {
  readonly id: string;
  readonly index: number;
  readonly root: HTMLElement;
  readonly element: HTMLElement;
  querySelector<E extends Element = Element>(selector: string): E | null;
  querySelectorAll<E extends Element = Element>(selector: string): NodeListOf<E>;
}

export interface MountedSceneSummary {
  readonly id: string;
  readonly index: number;
  readonly title?: string;
  readonly element: HTMLElement;
  readonly active: boolean;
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
  readonly url: string;
  readonly defaultViewport: StageDimensions;
  readonly viewport: StageDimensions;
  readonly visible: boolean;
  readonly hostElement: HTMLElement;
  readonly frameElement: HTMLIFrameElement;
  readonly activeSlotElement: HTMLElement | null;
  readonly geometry: SessionSlotGeometry | null;
}

export interface StageDimensions {
  width: number;
  height: number;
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

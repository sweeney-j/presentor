export {
  PresentorRuntime,
  type DeckSummary,
  type PresentorRuntimeOptions,
} from "./runtime/presentor-runtime.js";
export {
  computeStageLayout,
  mountStage,
  type MountStageOptions,
  type MountedStageController,
} from "./stage/mount-stage.js";
export {
  DEFAULT_DESKTOP_SESSION_VIEWPORT,
  DEFAULT_MOBILE_SESSION_VIEWPORT,
  computeVirtualViewportFit,
  parseSessionViewport,
  type RawViewportSpec,
  type VirtualViewportFit,
} from "./stage/session-viewport.js";
export type {
  BookmarkSummary,
  LoadedDeckBundle,
  LoadedSceneDefinition,
  MountedSceneSummary,
  MountedSessionSummary,
  SceneHandle,
  SceneScriptDescriptor,
  SceneStepDefinition,
  SessionDefinition,
  SessionSlotGeometry,
  StageDimensions,
  StageLayoutMetrics,
  StageStepSummary,
  StepTransitionContext,
} from "./stage/types.js";
export {
  loadDeckFromDirectory,
  type RawDeckManifest,
  type RawSceneManifestEntry,
  type RawSessionManifestEntry,
} from "./manifest/load-deck.js";

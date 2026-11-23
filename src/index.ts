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
export type {
  BookmarkSummary,
  LoadedDeckBundle,
  LoadedSceneDefinition,
  MountedSceneSummary,
  SceneHandle,
  SceneScriptDescriptor,
  SceneStepDefinition,
  StageDimensions,
  StageLayoutMetrics,
  StageStepSummary,
  StepTransitionContext,
} from "./stage/types.js";
export {
  loadDeckFromDirectory,
  type RawDeckManifest,
  type RawSceneManifestEntry,
} from "./manifest/load-deck.js";

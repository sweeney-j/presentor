export {
  PresentorRuntime,
  type DeckSummary,
  type PresentorRuntimeOptions,
} from "./runtime/presentor-runtime.js";
export {
  DEFAULT_KEYBINDINGS,
  GLOBAL_KEY_ACTIONS,
  STAGE_KEY_ACTIONS,
  matchGlobalKeybinding,
  matchKeybinding,
  normalizeKeyChord,
  normalizeKeyToken,
  normalizeKeyboardEventChord,
  parseKeyChordInit,
  resolveKeybindings,
  type GlobalKeyAction,
  type KeyEventLike,
  type KeybindingAction,
  type MatchedKeybinding,
  type RawKeyChordSpec,
  type RawKeybindingsConfig,
  type ResolvedKeybindings,
  type StageKeyAction,
} from "./keybindings/keybindings.js";
export {
  loadKeybindingsFile,
  resolveDefaultKeybindingsPath,
} from "./keybindings/load-keybindings-file.js";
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
  FocusState,
  LoadedDeckBundle,
  LoadedSceneDefinition,
  MountedSceneSummary,
  MountedSessionSummary,
  PreflightDefinition,
  PreflightFailureKind,
  PreflightLogEntry,
  PreflightPhase,
  PreflightServiceDefinition,
  PreflightServiceStatus,
  PreflightStateSnapshot,
  PreflightStatus,
  SceneHandle,
  SceneScriptDescriptor,
  SceneStepDefinition,
  SessionDefinition,
  SessionReadinessStatus,
  SessionSlotGeometry,
  StageDimensions,
  StageLayoutMetrics,
  StageStepSummary,
  StepTransitionContext,
} from "./stage/types.js";
export {
  DEFAULT_PREFLIGHT_INTERVAL_MS,
  DEFAULT_PREFLIGHT_TIMEOUT_MS,
  loadDeckFromDirectory,
  type RawDeckManifest,
  type RawPreflightManifest,
  type RawPreflightServiceEntry,
  type RawSceneManifestEntry,
  type RawSessionManifestEntry,
} from "./manifest/load-deck.js";
export {
  createPreflightController,
  type PreflightController,
  type PreflightControllerOptions,
} from "./preflight/preflight-runner.js";

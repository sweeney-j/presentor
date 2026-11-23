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

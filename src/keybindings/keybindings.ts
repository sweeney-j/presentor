export type GlobalKeyAction =
  | "disengageSession"
  | "forceStepForward"
  | "forceStepBack"
  | "openPalette";

export type StageKeyAction =
  | "stepForward"
  | "stepBack"
  | "undo"
  | "nextBookmark"
  | "prevBookmark"
  | "toggleFullscreen";

export type KeybindingAction = GlobalKeyAction | StageKeyAction;

export type RawKeyChordSpec = string | readonly string[] | null;

export type KeybindingUpdate =
  | {
      readonly tier: "global";
      readonly action: GlobalKeyAction;
      readonly chords: RawKeyChordSpec;
    }
  | {
      readonly tier: "stage";
      readonly action: StageKeyAction;
      readonly chords: RawKeyChordSpec;
    };

export interface RawKeybindingsConfig {
  global?: Partial<Record<GlobalKeyAction, RawKeyChordSpec>>;
  stage?: Partial<Record<StageKeyAction, RawKeyChordSpec>>;
}

export interface ResolvedKeybindings {
  readonly global: Readonly<Record<GlobalKeyAction, readonly string[]>>;
  readonly stage: Readonly<Record<StageKeyAction, readonly string[]>>;
}

export type MatchedKeybinding =
  | { readonly tier: "global"; readonly action: GlobalKeyAction; readonly chord: string }
  | { readonly tier: "stage"; readonly action: StageKeyAction; readonly chord: string };

export const GLOBAL_KEY_ACTIONS: readonly GlobalKeyAction[] = [
  "disengageSession",
  "forceStepForward",
  "forceStepBack",
  "openPalette",
];

export const STAGE_KEY_ACTIONS: readonly StageKeyAction[] = [
  "stepForward",
  "stepBack",
  "undo",
  "nextBookmark",
  "prevBookmark",
  "toggleFullscreen",
];

export function isGlobalKeyAction(action: KeybindingAction): action is GlobalKeyAction {
  return (GLOBAL_KEY_ACTIONS as readonly string[]).includes(action);
}

const MODIFIER_ONLY_KEYS = new Set([
  "meta",
  "command",
  "cmd",
  "super",
  "control",
  "ctrl",
  "alt",
  "option",
  "opt",
  "shift",
]);

const SPECIAL_KEY_ALIASES: Record<string, string> = {
  " ": "Space",
  space: "Space",
  spacebar: "Space",
  esc: "Escape",
  escape: "Escape",
  arrowright: "ArrowRight",
  right: "ArrowRight",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  arrowup: "ArrowUp",
  up: "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  home: "Home",
  end: "End",
};

export function normalizeKeyToken(rawKey: string, code?: string): string | null {
  if (rawKey === " " || (rawKey === "" && code === "Space")) {
    return "Space";
  }

  const trimmed = rawKey.trim();
  if (!trimmed) {
    return code === "Space" ? "Space" : null;
  }

  const lower = trimmed.toLowerCase();
  if (MODIFIER_ONLY_KEYS.has(lower)) {
    return null;
  }

  const aliased = SPECIAL_KEY_ALIASES[lower];
  if (aliased) {
    return aliased;
  }

  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  if (trimmed.length === 1 && /^[a-zA-Z]$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  // Handle macOS Option/Alt dead-key characters when physical key code is KeyA..KeyZ
  if (
    code &&
    /^Key([A-Z])$/.test(code) &&
    (trimmed === "Unidentified" || trimmed.charCodeAt(0) > 127)
  ) {
    return code.slice(3);
  }

  return trimmed;
}

function formatCanonicalChord(parts: {
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}): string {
  const tokens: string[] = [];
  if (parts.meta) tokens.push("Cmd");
  if (parts.ctrl) tokens.push("Ctrl");
  if (parts.alt) tokens.push("Alt");
  if (parts.shift) tokens.push("Shift");
  tokens.push(parts.key);
  return tokens.join("+");
}

export function normalizeKeyChord(chord: string): string | null {
  if (chord === " ") {
    return "Space";
  }
  const trimmed = chord.trim();
  if (!trimmed) {
    return null;
  }

  const rawTokens = trimmed.split("+");
  const tokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const part = rawTokens[i]!;
    if (part === "" && i > 0 && rawTokens[i + 1] === "") {
      tokens.push("+");
      i++;
    } else if (part.length > 0) {
      tokens.push(part);
    }
  }

  if (tokens.length === 0) {
    return null;
  }

  let meta = false;
  let ctrl = false;
  let alt = false;
  let shift = false;

  const rawKey = tokens[tokens.length - 1]!;
  for (let i = 0; i < tokens.length - 1; i++) {
    const mod = tokens[i]!.trim().toLowerCase();
    if (mod === "cmd" || mod === "meta" || mod === "command" || mod === "super") {
      meta = true;
    } else if (mod === "ctrl" || mod === "control") {
      ctrl = true;
    } else if (mod === "alt" || mod === "option" || mod === "opt") {
      alt = true;
    } else if (mod === "shift") {
      shift = true;
    }
  }

  const key = normalizeKeyToken(rawKey);
  if (!key) {
    return null;
  }

  return formatCanonicalChord({ meta, ctrl, alt, shift, key });
}

export interface KeyEventLike {
  readonly key: string;
  readonly code?: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

export function normalizeKeyboardEventChord(event: KeyEventLike): string | null {
  const key = normalizeKeyToken(event.key, event.code);
  if (!key) {
    return null;
  }
  return formatCanonicalChord({
    meta: Boolean(event.metaKey),
    ctrl: Boolean(event.ctrlKey),
    alt: Boolean(event.altKey),
    shift: Boolean(event.shiftKey),
    key,
  });
}

export function parseKeyChordInit(chord: string): KeyboardEventInit {
  if (chord === " " || chord === "Space") {
    return { key: " ", code: "Space", bubbles: true, cancelable: true };
  }

  const tokens = chord.split("+").filter((part) => part.length > 0);
  let shiftKey = false;
  let ctrlKey = false;
  let altKey = false;
  let metaKey = false;
  let rawKey = chord;

  if (tokens.length > 1) {
    rawKey = tokens[tokens.length - 1]!;
    for (let i = 0; i < tokens.length - 1; i++) {
      const mod = tokens[i]!.toLowerCase();
      if (mod === "shift") shiftKey = true;
      else if (mod === "ctrl" || mod === "control") ctrlKey = true;
      else if (mod === "alt" || mod === "option" || mod === "opt") altKey = true;
      else if (mod === "cmd" || mod === "meta" || mod === "command" || mod === "super") {
        metaKey = true;
      }
    }
  }

  if (rawKey === "Space" || rawKey === " ") {
    return {
      key: " ",
      code: "Space",
      shiftKey,
      ctrlKey,
      altKey,
      metaKey,
      bubbles: true,
      cancelable: true,
    };
  }

  if (rawKey.length === 1 && /^[a-zA-Z]$/.test(rawKey)) {
    const key = shiftKey ? rawKey.toUpperCase() : rawKey.toLowerCase();
    return {
      key,
      code: `Key${rawKey.toUpperCase()}`,
      shiftKey,
      ctrlKey,
      altKey,
      metaKey,
      bubbles: true,
      cancelable: true,
    };
  }

  const normalizedSpecial = normalizeKeyToken(rawKey) ?? rawKey;
  return {
    key: normalizedSpecial,
    code: normalizedSpecial,
    shiftKey,
    ctrlKey,
    altKey,
    metaKey,
    bubbles: true,
    cancelable: true,
  };
}

export const DEFAULT_KEYBINDINGS: ResolvedKeybindings = {
  global: {
    disengageSession: ["Cmd+Escape"],
    forceStepForward: ["Ctrl+ArrowRight"],
    forceStepBack: ["Ctrl+ArrowLeft"],
    openPalette: ["Cmd+K"],
  },
  stage: {
    stepForward: ["ArrowRight", "Space"],
    stepBack: ["ArrowLeft"],
    undo: ["Z"],
    nextBookmark: ["Shift+ArrowRight"],
    prevBookmark: ["Shift+ArrowLeft"],
    toggleFullscreen: ["F"],
  },
};

function normalizeSpecList(spec: RawKeyChordSpec | undefined): string[] {
  if (spec === null || spec === undefined) {
    return [];
  }
  const items = typeof spec === "string" ? [spec] : Array.from(spec);
  const result: string[] = [];
  for (const item of items) {
    const normalized = normalizeKeyChord(item);
    if (normalized && !result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

export function resolveKeybindings(
  ...layers: ReadonlyArray<RawKeybindingsConfig | undefined>
): ResolvedKeybindings {
  const globalMap: Record<GlobalKeyAction, string[]> = {
    disengageSession: [...DEFAULT_KEYBINDINGS.global.disengageSession],
    forceStepForward: [...DEFAULT_KEYBINDINGS.global.forceStepForward],
    forceStepBack: [...DEFAULT_KEYBINDINGS.global.forceStepBack],
    openPalette: [...DEFAULT_KEYBINDINGS.global.openPalette],
  };

  const stageMap: Record<StageKeyAction, string[]> = {
    stepForward: [...DEFAULT_KEYBINDINGS.stage.stepForward],
    stepBack: [...DEFAULT_KEYBINDINGS.stage.stepBack],
    undo: [...DEFAULT_KEYBINDINGS.stage.undo],
    nextBookmark: [...DEFAULT_KEYBINDINGS.stage.nextBookmark],
    prevBookmark: [...DEFAULT_KEYBINDINGS.stage.prevBookmark],
    toggleFullscreen: [...DEFAULT_KEYBINDINGS.stage.toggleFullscreen],
  };

  const unbindChordEverywhere = (chord: string): void => {
    for (const action of GLOBAL_KEY_ACTIONS) {
      globalMap[action] = globalMap[action].filter((c) => c !== chord);
    }
    for (const action of STAGE_KEY_ACTIONS) {
      stageMap[action] = stageMap[action].filter((c) => c !== chord);
    }
  };

  for (const layer of layers) {
    if (!layer) {
      continue;
    }

    if (layer.global) {
      for (const action of GLOBAL_KEY_ACTIONS) {
        if (Object.prototype.hasOwnProperty.call(layer.global, action)) {
          const nextChords = normalizeSpecList(layer.global[action]);
          for (const chord of nextChords) {
            unbindChordEverywhere(chord);
          }
          globalMap[action] = nextChords;
        }
      }
    }

    if (layer.stage) {
      for (const action of STAGE_KEY_ACTIONS) {
        if (Object.prototype.hasOwnProperty.call(layer.stage, action)) {
          const nextChords = normalizeSpecList(layer.stage[action]);
          for (const chord of nextChords) {
            unbindChordEverywhere(chord);
          }
          stageMap[action] = nextChords;
        }
      }
    }
  }

  return {
    global: {
      disengageSession: [...globalMap.disengageSession],
      forceStepForward: [...globalMap.forceStepForward],
      forceStepBack: [...globalMap.forceStepBack],
      openPalette: [...globalMap.openPalette],
    },
    stage: {
      stepForward: [...stageMap.stepForward],
      stepBack: [...stageMap.stepBack],
      undo: [...stageMap.undo],
      nextBookmark: [...stageMap.nextBookmark],
      prevBookmark: [...stageMap.prevBookmark],
      toggleFullscreen: [...stageMap.toggleFullscreen],
    },
  };
}

export function matchKeybinding(
  chordOrEvent: string | KeyEventLike,
  bindings: ResolvedKeybindings = DEFAULT_KEYBINDINGS,
): MatchedKeybinding | null {
  const chord =
    typeof chordOrEvent === "string"
      ? normalizeKeyChord(chordOrEvent)
      : normalizeKeyboardEventChord(chordOrEvent);
  if (!chord) {
    return null;
  }

  for (const action of GLOBAL_KEY_ACTIONS) {
    if (bindings.global[action].includes(chord)) {
      return { tier: "global", action, chord };
    }
  }

  for (const action of STAGE_KEY_ACTIONS) {
    if (bindings.stage[action].includes(chord)) {
      return { tier: "stage", action, chord };
    }
  }

  return null;
}

export function matchGlobalKeybinding(
  chordOrEvent: string | KeyEventLike,
  bindings: ResolvedKeybindings = DEFAULT_KEYBINDINGS,
): { readonly action: GlobalKeyAction; readonly chord: string } | null {
  const matched = matchKeybinding(chordOrEvent, bindings);
  if (matched && matched.tier === "global") {
    return { action: matched.action, chord: matched.chord };
  }
  return null;
}

export function keybindingUpdateToPatch(update: KeybindingUpdate): RawKeybindingsConfig {
  return update.tier === "global"
    ? { global: { [update.action]: update.chords } }
    : { stage: { [update.action]: update.chords } };
}

export function applyKeybindingUpdate(
  currentUserConfig: RawKeybindingsConfig | undefined,
  update: KeybindingUpdate,
): RawKeybindingsConfig {
  const nextUserResolved = resolveKeybindings(
    currentUserConfig,
    keybindingUpdateToPatch(update),
  );
  return {
    global: { ...nextUserResolved.global },
    stage: { ...nextUserResolved.stage },
  };
}

export function createDefaultKeybindingsConfig(): RawKeybindingsConfig {
  const defaults = resolveKeybindings();
  return {
    global: { ...defaults.global },
    stage: { ...defaults.stage },
  };
}

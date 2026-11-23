import path from "node:path";

export type LaunchMode = "present" | "dev";

export interface ParseCliOptions {
  allowMissingDeckDir?: boolean;
}

export interface ParsedCliInvocation {
  mode: LaunchMode;
  deckDir: string;
  keybindingsPath?: string;
  runPreflight?: boolean;
  windowed?: boolean;
}

export interface OptionalDeckCliInvocation {
  mode: LaunchMode;
  deckDir?: string;
  keybindingsPath?: string;
  runPreflight?: boolean;
  windowed?: boolean;
}

export function parseCliArgs(
  argv: readonly string[],
  cwd?: string,
  options?: { allowMissingDeckDir?: false },
): ParsedCliInvocation;
export function parseCliArgs(
  argv: readonly string[],
  cwd: string | undefined,
  options: { allowMissingDeckDir: true },
): OptionalDeckCliInvocation;
export function parseCliArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
  options: ParseCliOptions = {},
): ParsedCliInvocation | OptionalDeckCliInvocation {
  let mode: LaunchMode = "present";
  let deckArg: string | undefined;
  let keybindingsArg: string | undefined;
  let runPreflight = false;
  let windowed = false;
  let allowEmptyFlag = Boolean(options.allowMissingDeckDir);

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--deck" && argv[i + 1]) {
      deckArg = argv[i + 1]!;
      i++;
      continue;
    }
    if (token.startsWith("--deck=")) {
      deckArg = token.slice("--deck=".length);
      continue;
    }
    if (token === "--keybindings" && argv[i + 1]) {
      keybindingsArg = argv[i + 1]!;
      i++;
      continue;
    }
    if (token.startsWith("--keybindings=")) {
      keybindingsArg = token.slice("--keybindings=".length);
      continue;
    }
    if (token === "--mode" && argv[i + 1]) {
      const m = argv[i + 1]!;
      if (m === "present" || m === "dev") {
        mode = m;
      }
      i++;
      continue;
    }
    if (token.startsWith("--mode=")) {
      const m = token.slice("--mode=".length);
      if (m === "present" || m === "dev") {
        mode = m;
      }
      continue;
    }
    if (token === "--preflight" || token === "--run-preflight") {
      runPreflight = true;
      continue;
    }
    if (token === "--windowed" || token === "--no-fullscreen") {
      windowed = true;
      continue;
    }
    if (token === "--allow-empty") {
      allowEmptyFlag = true;
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    if (
      token === "." ||
      token.endsWith("electron/main.js") ||
      token.endsWith("electron\\main.js")
    ) {
      continue;
    }
    if ((token === "dev" || token === "present") && !deckArg && (i + 1 < argv.length || allowEmptyFlag)) {
      mode = token;
      continue;
    }
    if (!deckArg) {
      deckArg = token;
    }
  }

  if (!deckArg) {
    if (allowEmptyFlag) {
      return {
        mode,
        ...(keybindingsArg ? { keybindingsPath: path.resolve(cwd, keybindingsArg) } : {}),
        ...(runPreflight ? { runPreflight: true } : {}),
        ...(windowed ? { windowed: true } : {}),
      };
    }
    throw new Error("Usage: presentor [dev] <deck-dir>");
  }

  return {
    mode,
    deckDir: path.resolve(cwd, deckArg),
    ...(keybindingsArg ? { keybindingsPath: path.resolve(cwd, keybindingsArg) } : {}),
    ...(runPreflight ? { runPreflight: true } : {}),
    ...(windowed ? { windowed: true } : {}),
  };
}

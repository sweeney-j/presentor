import path from "node:path";

export type LaunchMode = "present" | "dev";

export interface ParsedCliInvocation {
  mode: LaunchMode;
  deckDir: string;
  keybindingsPath?: string;
}

export function parseCliArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
): ParsedCliInvocation {
  let mode: LaunchMode = "present";
  let deckArg: string | undefined;
  let keybindingsArg: string | undefined;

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
    if (token.startsWith("-")) {
      continue;
    }
    if (token.endsWith("electron/main.js") || token.endsWith("electron\\main.js")) {
      continue;
    }
    if ((token === "dev" || token === "present") && !deckArg && i + 1 < argv.length) {
      mode = token;
      continue;
    }
    if (!deckArg) {
      deckArg = token;
    }
  }

  if (!deckArg) {
    throw new Error("Usage: presentor [dev] <deck-dir>");
  }

  return {
    mode,
    deckDir: path.resolve(cwd, deckArg),
    ...(keybindingsArg ? { keybindingsPath: path.resolve(cwd, keybindingsArg) } : {}),
  };
}

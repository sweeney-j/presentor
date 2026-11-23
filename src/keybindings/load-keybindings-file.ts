import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RawKeybindingsConfig } from "./keybindings.js";

export function resolveDefaultKeybindingsPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homedir: string = os.homedir(),
): string {
  const envOverride = env.PRESENTOR_KEYBINDINGS_PATH?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome) {
    return path.join(path.resolve(xdgConfigHome), "presentor", "keybindings.json");
  }
  if (platform === "darwin") {
    return path.join(homedir, "Library", "Application Support", "presentor", "keybindings.json");
  }
  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.join(homedir, "AppData", "Roaming");
    return path.join(appData, "presentor", "keybindings.json");
  }
  return path.join(homedir, ".config", "presentor", "keybindings.json");
}

export async function loadKeybindingsFile(
  filePath: string = resolveDefaultKeybindingsPath(),
): Promise<RawKeybindingsConfig | undefined> {
  try {
    const rawText = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Invalid keybindings.json at ${filePath}: expected a JSON object.`);
    }
    return parsed as RawKeybindingsConfig;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return undefined;
    }
    throw err;
  }
}

export async function saveKeybindingsFile(
  config: RawKeybindingsConfig,
  filePath: string = resolveDefaultKeybindingsPath(),
): Promise<void> {
  const resolvedPath = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
  const serialized = `${JSON.stringify(config, null, 2)}\n`;
  await fs.writeFile(resolvedPath, serialized, "utf8");
}

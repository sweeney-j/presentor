#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronBinary from "electron";
import { parseCliArgs } from "./cli-args.js";

async function main(): Promise<void> {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2), process.cwd());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
    return;
  }

  const manifestPath = path.join(parsed.deckDir, "deck.json");
  try {
    await fs.access(manifestPath);
  } catch {
    process.stderr.write(`Deck manifest not found at ${manifestPath}\n`);
    process.exitCode = 1;
    return;
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const electronMainPath = path.join(currentDir, "electron", "main.js");
  const electronExec = electronBinary as unknown as string;

  const spawnArgs = [electronMainPath, "--mode", parsed.mode, "--deck", parsed.deckDir];
  if (parsed.keybindingsPath) {
    spawnArgs.push("--keybindings", parsed.keybindingsPath);
  }
  if (parsed.runPreflight) {
    spawnArgs.push("--preflight");
  }
  if (parsed.windowed) {
    spawnArgs.push("--windowed");
  }

  const child = spawn(electronExec, spawnArgs, { stdio: "inherit" });

  child.on("exit", (code) => {
    process.exitCode = code ?? 0;
  });
}

void main();

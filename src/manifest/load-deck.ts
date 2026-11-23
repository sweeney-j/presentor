import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { RawKeybindingsConfig } from "../keybindings/keybindings.js";
import {
  DEFAULT_DESKTOP_SESSION_VIEWPORT,
  parseSessionViewport,
  type RawViewportSpec,
} from "../stage/session-viewport.js";
import type {
  LoadedDeckBundle,
  LoadedSceneDefinition,
  PreflightDefinition,
  PreflightServiceDefinition,
  SceneScriptDescriptor,
  SessionDefinition,
  StageDimensions,
} from "../stage/types.js";
import {
  extractInlineSessionSlots,
  extractSceneAssetsFromHtml,
  splitHtmlIntoSceneBlocks,
} from "./parse-scene-html.js";

const DEFAULT_STAGE_DIMENSIONS: StageDimensions = {
  width: 1920,
  height: 1080,
};

export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 15_000;
export const DEFAULT_PREFLIGHT_INTERVAL_MS = 100;

export interface RawSceneManifestEntry {
  id?: string;
  title?: string;
  notes?: string;
  bookmark?: string;
  src: string;
}

export interface RawSessionManifestEntry {
  name?: string;
  url?: string;
  src?: string;
  initialUrl?: string;
  viewport?: RawViewportSpec;
}

export interface RawPreflightServiceEntry {
  name?: string;
  command?: string;
  script?: string;
  cwd?: string;
  env?: Record<string, string>;
}

export interface RawPreflightManifest {
  script?: string;
  check?: string;
  setup?: string;
  command?: string;
  cwd?: string;
  env?: Record<string, string>;
  services?:
    | Array<string | RawPreflightServiceEntry>
    | Record<string, string | RawPreflightServiceEntry>;
  timeoutMs?: number;
  readinessTimeoutMs?: number;
  timeout?: number;
  intervalMs?: number;
  pollIntervalMs?: number;
  interval?: number;
}

export interface RawDeckManifest {
  title?: string;
  stage?: Partial<StageDimensions>;
  resolution?: Partial<StageDimensions>;
  sessions?: Record<string, string | RawSessionManifestEntry> | RawSessionManifestEntry[];
  preflight?: string | RawPreflightManifest;
  scenes?: Array<string | RawSceneManifestEntry>;
  keybindings?: RawKeybindingsConfig;
}

function resolveStageDimensions(manifest: RawDeckManifest): StageDimensions {
  const raw = manifest.stage ?? manifest.resolution;
  const width =
    typeof raw?.width === "number" && raw.width > 0 ? raw.width : DEFAULT_STAGE_DIMENSIONS.width;
  const height =
    typeof raw?.height === "number" && raw.height > 0
      ? raw.height
      : DEFAULT_STAGE_DIMENSIONS.height;
  return { width, height };
}

function resolveSessionDefinitions(manifest: RawDeckManifest): Record<string, SessionDefinition> {
  const rawSessions = manifest.sessions;
  const resolved: Record<string, SessionDefinition> = {};
  if (!rawSessions) {
    return resolved;
  }

  if (Array.isArray(rawSessions)) {
    for (const entry of rawSessions) {
      const name = entry.name?.trim();
      if (!name) {
        throw new Error("Each Session entry in deck.json `sessions` array must include a `name`.");
      }
      const url = (entry.url ?? entry.src ?? entry.initialUrl ?? "").trim();
      if (!url) {
        throw new Error(`Session "${name}" in deck.json must declare an initial \`url\`.`);
      }
      resolved[name] = {
        name,
        url,
        viewport: parseSessionViewport(entry.viewport, DEFAULT_DESKTOP_SESSION_VIEWPORT),
      };
    }
    return resolved;
  }

  for (const [rawName, entry] of Object.entries(rawSessions)) {
    const name = rawName.trim();
    if (!name) {
      continue;
    }
    if (typeof entry === "string") {
      const url = entry.trim();
      if (!url) {
        throw new Error(`Session "${name}" in deck.json must declare a non-empty URL.`);
      }
      resolved[name] = {
        name,
        url,
        viewport: { ...DEFAULT_DESKTOP_SESSION_VIEWPORT },
      };
    } else {
      const url = (entry.url ?? entry.src ?? entry.initialUrl ?? "").trim();
      if (!url) {
        throw new Error(`Session "${name}" in deck.json must declare an initial \`url\`.`);
      }
      resolved[name] = {
        name,
        url,
        viewport: parseSessionViewport(entry.viewport, DEFAULT_DESKTOP_SESSION_VIEWPORT),
      };
    }
  }

  return resolved;
}

function resolvePreflightDefinition(manifest: RawDeckManifest): PreflightDefinition | undefined {
  const raw = manifest.preflight;
  if (raw === undefined || raw === null) {
    return undefined;
  }

  if (typeof raw === "string") {
    const script = raw.trim();
    return {
      script: script.length > 0 ? script : undefined,
      services: [],
      timeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS,
      intervalMs: DEFAULT_PREFLIGHT_INTERVAL_MS,
    };
  }

  const rawScript = (raw.script ?? raw.check ?? raw.setup ?? raw.command ?? "").trim();
  const script = rawScript.length > 0 ? rawScript : undefined;
  const cwd = raw.cwd?.trim() ? raw.cwd.trim() : undefined;
  const env = raw.env ? { ...raw.env } : undefined;

  const services: PreflightServiceDefinition[] = [];
  if (Array.isArray(raw.services)) {
    for (let i = 0; i < raw.services.length; i++) {
      const entry = raw.services[i]!;
      if (typeof entry === "string") {
        const command = entry.trim();
        if (!command) {
          throw new Error("Preflight service command in deck.json must be non-empty.");
        }
        services.push({
          name: `service-${i + 1}`,
          command,
        });
      } else {
        const name = entry.name?.trim() || `service-${i + 1}`;
        const command = (entry.command ?? entry.script ?? "").trim();
        if (!command) {
          throw new Error(`Preflight service "${name}" in deck.json must declare a \`command\`.`);
        }
        services.push({
          name,
          command,
          cwd: entry.cwd?.trim() ? entry.cwd.trim() : undefined,
          env: entry.env ? { ...entry.env } : undefined,
        });
      }
    }
  } else if (raw.services && typeof raw.services === "object") {
    for (const [rawName, entry] of Object.entries(raw.services)) {
      const name = rawName.trim();
      if (!name) {
        continue;
      }
      if (typeof entry === "string") {
        const command = entry.trim();
        if (!command) {
          throw new Error(`Preflight service "${name}" in deck.json must declare a non-empty command.`);
        }
        services.push({ name, command });
      } else {
        const command = (entry.command ?? entry.script ?? "").trim();
        if (!command) {
          throw new Error(`Preflight service "${name}" in deck.json must declare a \`command\`.`);
        }
        services.push({
          name: entry.name?.trim() || name,
          command,
          cwd: entry.cwd?.trim() ? entry.cwd.trim() : undefined,
          env: entry.env ? { ...entry.env } : undefined,
        });
      }
    }
  }

  const rawTimeout = raw.timeoutMs ?? raw.readinessTimeoutMs ?? raw.timeout;
  const timeoutMs =
    typeof rawTimeout === "number" && rawTimeout > 0 ? rawTimeout : DEFAULT_PREFLIGHT_TIMEOUT_MS;

  const rawInterval = raw.intervalMs ?? raw.pollIntervalMs ?? raw.interval;
  const intervalMs =
    typeof rawInterval === "number" && rawInterval > 0
      ? rawInterval
      : DEFAULT_PREFLIGHT_INTERVAL_MS;

  return {
    script,
    cwd,
    env,
    services,
    timeoutMs,
    intervalMs,
  };
}

function deriveSceneId(src: string, index: number, explicitId?: string): string {
  if (explicitId && explicitId.trim().length > 0) {
    return explicitId.trim();
  }
  const base = path.basename(src, path.extname(src));
  return base.length > 0 ? base : `scene-${index + 1}`;
}

async function inlineRelativeModuleImports(
  code: string,
  importerFilePath: string,
  cache: Map<string, string>,
  trackedFiles: Set<string>,
): Promise<string> {
  const importerDir = path.dirname(importerFilePath);
  const importRegex =
    /((?:import|export)\s+(?:[\s\S]*?\s+from\s+)?|import\s*\(\s*)(["'])(\.\.?\/[^"']+)\2/g;

  const matches = Array.from(code.matchAll(importRegex));
  if (matches.length === 0) {
    return code;
  }

  let rewritten = "";
  let lastIndex = 0;

  for (const match of matches) {
    const fullMatch = match[0]!;
    const prefix = match[1]!;
    const quote = match[2]!;
    const relSpecifier = match[3]!;
    const matchStart = match.index ?? 0;

    const resolvedDepPath = path.resolve(importerDir, relSpecifier);
    trackedFiles.add(resolvedDepPath);
    let dataUrl = cache.get(resolvedDepPath);
    if (!dataUrl) {
      const rawDepCode = await fs.readFile(resolvedDepPath, "utf8");
      const transformedDep = await inlineRelativeModuleImports(
        rawDepCode,
        resolvedDepPath,
        cache,
        trackedFiles,
      );
      const withSourceUrl = `${transformedDep}\n//# sourceURL=${pathToFileURL(resolvedDepPath).href}\n`;
      dataUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(withSourceUrl)}`;
      cache.set(resolvedDepPath, dataUrl);
    }

    rewritten += code.slice(lastIndex, matchStart);
    rewritten += `${prefix}${quote}${dataUrl}${quote}`;
    lastIndex = matchStart + fullMatch.length;
  }

  rewritten += code.slice(lastIndex);
  return rewritten;
}

export interface LoadDeckOptions {
  trackedFiles?: Set<string>;
}

export async function loadDeckFromDirectory(
  deckDir: string,
  options: LoadDeckOptions = {},
): Promise<LoadedDeckBundle> {
  const resolvedDir = path.resolve(deckDir);
  const trackedFiles = options.trackedFiles ?? new Set<string>();
  const manifestPath = path.join(resolvedDir, "deck.json");
  trackedFiles.add(manifestPath);
  const rawManifestText = await fs.readFile(manifestPath, "utf8");
  let manifest: RawDeckManifest;
  try {
    manifest = JSON.parse(rawManifestText) as RawDeckManifest;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${manifestPath}: ${detail}`);
  }

  const stage = resolveStageDimensions(manifest);
  const sessions = resolveSessionDefinitions(manifest);
  const declaredSessionNames = new Set(Object.keys(sessions));
  const inlineDiscovered = new Map<string, { src: string; viewport?: string }>();
  const preflight = resolvePreflightDefinition(manifest);
  const rawScenes = manifest.scenes ?? [];
  const scenes: LoadedSceneDefinition[] = [];

  for (let i = 0; i < rawScenes.length; i++) {
    const entry = rawScenes[i]!;
    const normalized: RawSceneManifestEntry =
      typeof entry === "string" ? { src: entry } : entry;
    const scenePath = path.resolve(resolvedDir, normalized.src);
    trackedFiles.add(scenePath);
    const rawHtml = await fs.readFile(scenePath, "utf8");
    const blocks = splitHtmlIntoSceneBlocks(rawHtml);

    for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
      const block = blocks[blockIdx]!;
      const fallbackSrc =
        blocks.length > 1
          ? `${path.basename(normalized.src, path.extname(normalized.src))}-${blockIdx + 1}`
          : normalized.src;
      const explicitId = blocks.length === 1 ? normalized.id ?? block.id : block.id;
      const extracted = extractSceneAssetsFromHtml(block.html);
      const sceneDir = path.dirname(scenePath);

      const resolvedStyles: string[] = [];
      for (const styleAsset of extracted.styles) {
        if (styleAsset.kind === "inline") {
          resolvedStyles.push(styleAsset.contentOrHref);
        } else if (!/^(https?:)?\/\//i.test(styleAsset.contentOrHref)) {
          const cssPath = path.resolve(sceneDir, styleAsset.contentOrHref);
          trackedFiles.add(cssPath);
          resolvedStyles.push(await fs.readFile(cssPath, "utf8"));
        }
      }

      const resolvedScripts: SceneScriptDescriptor[] = [];
      const moduleCache = new Map<string, string>();
      for (let sIdx = 0; sIdx < extracted.scripts.length; sIdx++) {
        const scriptAsset = extracted.scripts[sIdx]!;
        if (scriptAsset.kind === "inline") {
          const transformed = await inlineRelativeModuleImports(
            scriptAsset.contentOrSrc,
            scenePath,
            moduleCache,
            trackedFiles,
          );
          resolvedScripts.push({
            code: transformed,
            sourceUrl: pathToFileURL(scenePath).href,
          });
        } else if (!/^(https?:)?\/\//i.test(scriptAsset.contentOrSrc)) {
          const jsPath = path.resolve(sceneDir, scriptAsset.contentOrSrc);
          trackedFiles.add(jsPath);
          const rawCode = await fs.readFile(jsPath, "utf8");
          const transformed = await inlineRelativeModuleImports(
            rawCode,
            jsPath,
            moduleCache,
            trackedFiles,
          );
          resolvedScripts.push({
            code: transformed,
            sourceUrl: pathToFileURL(jsPath).href,
          });
        }
      }

      scenes.push({
        id: deriveSceneId(fallbackSrc, scenes.length, explicitId),
        title: normalized.title ?? block.title,
        notes: normalized.notes ?? block.notes ?? extracted.notes,
        bookmark:
          blocks.length === 1
            ? normalized.bookmark ?? block.bookmark
            : block.bookmark,
        sourcePath: scenePath,
        html: extracted.cleanHtml,
        styles: resolvedStyles,
        scripts: resolvedScripts,
      });

      for (const slot of extractInlineSessionSlots(extracted.cleanHtml)) {
        if (declaredSessionNames.has(slot.name)) {
          continue;
        }
        const existing = inlineDiscovered.get(slot.name);
        if (!existing) {
          inlineDiscovered.set(slot.name, { src: slot.src, viewport: slot.viewport });
        } else {
          if (!existing.src && slot.src) {
            existing.src = slot.src;
          }
          if (!existing.viewport && slot.viewport) {
            existing.viewport = slot.viewport;
          }
        }
      }
    }
  }

  for (const [name, info] of inlineDiscovered.entries()) {
    if (info.src) {
      sessions[name] = {
        name,
        url: info.src,
        viewport: parseSessionViewport(info.viewport, DEFAULT_DESKTOP_SESSION_VIEWPORT),
      };
    }
  }

  return {
    title: manifest.title,
    directory: resolvedDir,
    stage,
    sessions,
    preflight,
    scenes,
    keybindings: manifest.keybindings,
    watchedFiles: Array.from(trackedFiles),
  };
}

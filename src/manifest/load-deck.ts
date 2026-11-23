import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  LoadedDeckBundle,
  LoadedSceneDefinition,
  SceneScriptDescriptor,
  StageDimensions,
} from "../stage/types.js";
import { extractSceneAssetsFromHtml, splitHtmlIntoSceneBlocks } from "./parse-scene-html.js";

const DEFAULT_STAGE_DIMENSIONS: StageDimensions = {
  width: 1920,
  height: 1080,
};

export interface RawSceneManifestEntry {
  id?: string;
  title?: string;
  notes?: string;
  bookmark?: string;
  src: string;
}

export interface RawDeckManifest {
  title?: string;
  stage?: Partial<StageDimensions>;
  resolution?: Partial<StageDimensions>;
  scenes?: Array<string | RawSceneManifestEntry>;
}

function resolveStageDimensions(manifest: RawDeckManifest): StageDimensions {
  const raw = manifest.stage ?? manifest.resolution;
  const width = typeof raw?.width === "number" && raw.width > 0 ? raw.width : DEFAULT_STAGE_DIMENSIONS.width;
  const height = typeof raw?.height === "number" && raw.height > 0 ? raw.height : DEFAULT_STAGE_DIMENSIONS.height;
  return { width, height };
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
    let dataUrl = cache.get(resolvedDepPath);
    if (!dataUrl) {
      const rawDepCode = await fs.readFile(resolvedDepPath, "utf8");
      const transformedDep = await inlineRelativeModuleImports(rawDepCode, resolvedDepPath, cache);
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

export async function loadDeckFromDirectory(deckDir: string): Promise<LoadedDeckBundle> {
  const resolvedDir = path.resolve(deckDir);
  const manifestPath = path.join(resolvedDir, "deck.json");
  const rawManifestText = await fs.readFile(manifestPath, "utf8");
  const manifest = JSON.parse(rawManifestText) as RawDeckManifest;

  const stage = resolveStageDimensions(manifest);
  const rawScenes = manifest.scenes ?? [];
  const scenes: LoadedSceneDefinition[] = [];

  for (let i = 0; i < rawScenes.length; i++) {
    const entry = rawScenes[i]!;
    const normalized: RawSceneManifestEntry =
      typeof entry === "string" ? { src: entry } : entry;
    const scenePath = path.resolve(resolvedDir, normalized.src);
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
          );
          resolvedScripts.push({
            code: transformed,
            sourceUrl: pathToFileURL(scenePath).href,
          });
        } else if (!/^(https?:)?\/\//i.test(scriptAsset.contentOrSrc)) {
          const jsPath = path.resolve(sceneDir, scriptAsset.contentOrSrc);
          const rawCode = await fs.readFile(jsPath, "utf8");
          const transformed = await inlineRelativeModuleImports(rawCode, jsPath, moduleCache);
          resolvedScripts.push({
            code: transformed,
            sourceUrl: pathToFileURL(jsPath).href,
          });
        }
      }

      scenes.push({
        id: deriveSceneId(fallbackSrc, scenes.length, explicitId),
        title: normalized.title ?? block.title,
        notes: normalized.notes ?? block.notes,
        bookmark:
          blocks.length === 1
            ? normalized.bookmark ?? block.bookmark
            : block.bookmark,
        sourcePath: scenePath,
        html: extracted.cleanHtml,
        styles: resolvedStyles,
        scripts: resolvedScripts,
      });
    }
  }

  return {
    title: manifest.title,
    directory: resolvedDir,
    stage,
    scenes,
  };
}

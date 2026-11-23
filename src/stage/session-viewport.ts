import type { StageDimensions } from "./types.js";

export const DEFAULT_DESKTOP_SESSION_VIEWPORT: StageDimensions = {
  width: 1440,
  height: 900,
};

export const DEFAULT_MOBILE_SESSION_VIEWPORT: StageDimensions = {
  width: 390,
  height: 844,
};

export type RawViewportSpec = string | Partial<StageDimensions> | null | undefined;

export function parseSessionViewport(
  raw: RawViewportSpec,
  fallback: StageDimensions = DEFAULT_DESKTOP_SESSION_VIEWPORT,
): StageDimensions {
  if (raw === undefined || raw === null) {
    return { width: fallback.width, height: fallback.height };
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return { width: fallback.width, height: fallback.height };
    }
    const lower = trimmed.toLowerCase();
    if (lower === "desktop") {
      return { ...DEFAULT_DESKTOP_SESSION_VIEWPORT };
    }
    if (lower === "mobile") {
      return { ...DEFAULT_MOBILE_SESSION_VIEWPORT };
    }

    const match = /^(\d+(?:\.\d+)?)\s*[xX×]\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
    if (!match) {
      throw new Error(
        `Invalid Session viewport "${raw}". Expected "<width>x<height>" (e.g. "1440x900" or "390x844"), "desktop", or "mobile".`,
      );
    }
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error(`Invalid Session viewport dimensions in "${raw}".`);
    }
    return { width, height };
  }

  const width =
    typeof raw.width === "number" && Number.isFinite(raw.width) && raw.width > 0
      ? raw.width
      : fallback.width;
  const height =
    typeof raw.height === "number" && Number.isFinite(raw.height) && raw.height > 0
      ? raw.height
      : fallback.height;

  return { width, height };
}

export interface VirtualViewportFit {
  viewportWidth: number;
  viewportHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export function computeVirtualViewportFit(
  slotSize: StageDimensions,
  virtualViewport: StageDimensions,
): VirtualViewportFit {
  const viewportWidth = virtualViewport.width;
  const viewportHeight = virtualViewport.height;
  const slotWidth = Math.max(0, slotSize.width);
  const slotHeight = Math.max(0, slotSize.height);

  const scale =
    slotWidth > 0 && slotHeight > 0 && viewportWidth > 0 && viewportHeight > 0
      ? Math.min(slotWidth / viewportWidth, slotHeight / viewportHeight)
      : 1;

  const scaledWidth = viewportWidth * scale;
  const scaledHeight = viewportHeight * scale;
  const offsetX = (slotWidth - scaledWidth) / 2;
  const offsetY = (slotHeight - scaledHeight) / 2;

  return {
    viewportWidth,
    viewportHeight,
    scale,
    offsetX,
    offsetY,
  };
}

import { computeVirtualViewportFit } from "./session-viewport.js";
import type { SessionSlotGeometry, StageDimensions, StageLayoutMetrics } from "./types.js";

interface Affine2D {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

const IDENTITY_MATRIX: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

function multiplyAffine(m1: Affine2D, m2: Affine2D): Affine2D {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
    ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty,
  };
}

function applyAffineToPoint(m: Affine2D, x: number, y: number): { x: number; y: number } {
  return {
    x: m.a * x + m.c * y + m.tx,
    y: m.b * x + m.d * y + m.ty,
  };
}

function parseLengthOrPercent(raw: string | null | undefined, basis: number): number | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "auto" || trimmed === "none" || trimmed === "normal") {
    return null;
  }
  if (trimmed === "0") {
    return 0;
  }
  if (trimmed.endsWith("px")) {
    const val = Number.parseFloat(trimmed);
    return Number.isFinite(val) ? val : null;
  }
  if (trimmed.endsWith("%")) {
    const pct = Number.parseFloat(trimmed);
    return Number.isFinite(pct) ? (pct / 100) * basis : null;
  }
  const bare = Number(trimmed);
  return Number.isFinite(bare) ? bare : null;
}

function parseAngleToRad(raw: string): number {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.endsWith("rad")) {
    return Number.parseFloat(trimmed);
  }
  if (trimmed.endsWith("turn")) {
    return Number.parseFloat(trimmed) * Math.PI * 2;
  }
  if (trimmed.endsWith("grad")) {
    return (Number.parseFloat(trimmed) * Math.PI) / 200;
  }
  // deg or bare 0
  return (Number.parseFloat(trimmed) * Math.PI) / 180;
}

function parseCssTransformList(
  transformStr: string | undefined,
  boxWidth: number,
  boxHeight: number,
): Affine2D {
  if (!transformStr || transformStr === "none") {
    return IDENTITY_MATRIX;
  }

  let acc = IDENTITY_MATRIX;
  const fnRe = /([a-zA-Z0-9]+)\(([^)]*)\)/g;
  let match: RegExpExecArray | null;

  while ((match = fnRe.exec(transformStr)) !== null) {
    const fn = match[1]!.toLowerCase();
    const args = match[2]!
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    let step = IDENTITY_MATRIX;
    if (fn === "matrix" && args.length >= 6) {
      step = {
        a: Number.parseFloat(args[0]!) || 0,
        b: Number.parseFloat(args[1]!) || 0,
        c: Number.parseFloat(args[2]!) || 0,
        d: Number.parseFloat(args[3]!) || 0,
        tx: Number.parseFloat(args[4]!) || 0,
        ty: Number.parseFloat(args[5]!) || 0,
      };
    } else if (fn === "matrix3d" && args.length >= 16) {
      step = {
        a: Number.parseFloat(args[0]!) || 0,
        b: Number.parseFloat(args[1]!) || 0,
        c: Number.parseFloat(args[4]!) || 0,
        d: Number.parseFloat(args[5]!) || 0,
        tx: Number.parseFloat(args[12]!) || 0,
        ty: Number.parseFloat(args[13]!) || 0,
      };
    } else if (fn === "translate" || fn === "translate3d") {
      const tx = parseLengthOrPercent(args[0], boxWidth) ?? 0;
      const ty = parseLengthOrPercent(args[1], boxHeight) ?? 0;
      step = { a: 1, b: 0, c: 0, d: 1, tx, ty };
    } else if (fn === "translatex") {
      const tx = parseLengthOrPercent(args[0], boxWidth) ?? 0;
      step = { a: 1, b: 0, c: 0, d: 1, tx, ty: 0 };
    } else if (fn === "translatey") {
      const ty = parseLengthOrPercent(args[0], boxHeight) ?? 0;
      step = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty };
    } else if (fn === "scale" || fn === "scale3d") {
      const sx = args[0] !== undefined ? Number.parseFloat(args[0]) : 1;
      const sy = args[1] !== undefined ? Number.parseFloat(args[1]) : sx;
      step = {
        a: Number.isFinite(sx) ? sx : 1,
        b: 0,
        c: 0,
        d: Number.isFinite(sy) ? sy : 1,
        tx: 0,
        ty: 0,
      };
    } else if (fn === "scalex") {
      const sx = args[0] !== undefined ? Number.parseFloat(args[0]) : 1;
      step = { a: Number.isFinite(sx) ? sx : 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    } else if (fn === "scaley") {
      const sy = args[0] !== undefined ? Number.parseFloat(args[0]) : 1;
      step = { a: 1, b: 0, c: 0, d: Number.isFinite(sy) ? sy : 1, tx: 0, ty: 0 };
    } else if (fn === "rotate" || fn === "rotatez") {
      const rad = args[0] ? parseAngleToRad(args[0]) : 0;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      step = { a: cos, b: sin, c: -sin, d: cos, tx: 0, ty: 0 };
    }

    acc = multiplyAffine(acc, step);
  }

  return acc;
}

function parseTransformOrigin(
  originStr: string | undefined,
  boxWidth: number,
  boxHeight: number,
): { ox: number; oy: number } {
  if (!originStr) {
    return { ox: boxWidth * 0.5, oy: boxHeight * 0.5 };
  }
  const parts = originStr.trim().split(/\s+/);
  const resolveAxis = (token: string | undefined, size: number): number => {
    if (!token) {
      return size * 0.5;
    }
    const lower = token.toLowerCase();
    if (lower === "left" || lower === "top") {
      return 0;
    }
    if (lower === "center") {
      return size * 0.5;
    }
    if (lower === "right" || lower === "bottom") {
      return size;
    }
    return parseLengthOrPercent(lower, size) ?? size * 0.5;
  };

  return {
    ox: resolveAxis(parts[0], boxWidth),
    oy: resolveAxis(parts[1] ?? parts[0], boxHeight),
  };
}

function scaleBorderRadiusCss(rawRadius: string, scaleFactor: number): string {
  const trimmed = rawRadius.trim();
  if (!trimmed || trimmed === "0" || trimmed === "0px") {
    return "0px";
  }
  if (Math.abs(scaleFactor - 1) < 1e-6) {
    return trimmed;
  }
  return trimmed.replace(/(-?\d+(?:\.\d+)?)px/g, (_m, numStr: string) => {
    const scaled = Number.parseFloat(numStr) * scaleFactor;
    const rounded = Math.round(scaled * 1000) / 1000;
    return `${rounded}px`;
  });
}

function resolveBorderRadius(cs: CSSStyleDeclaration): string {
  if (cs.borderRadius && cs.borderRadius.trim().length > 0) {
    return cs.borderRadius.trim();
  }
  const tl = cs.borderTopLeftRadius?.trim() || "0px";
  const tr = cs.borderTopRightRadius?.trim() || "0px";
  const br = cs.borderBottomRightRadius?.trim() || "0px";
  const bl = cs.borderBottomLeftRadius?.trim() || "0px";
  if (tl === tr && tr === br && br === bl) {
    return tl;
  }
  return `${tl} ${tr} ${br} ${bl}`;
}

export interface MeasuredSessionSlotResult {
  geometry: SessionSlotGeometry;
  effectivelyHidden: boolean;
}

export function measureSessionSlot(
  slotEl: HTMLElement,
  sceneEl: HTMLElement,
  stageEl: HTMLElement,
  stageLayout: StageLayoutMetrics,
  virtualViewport: StageDimensions,
): MeasuredSessionSlotResult {
  const win = slotEl.ownerDocument.defaultView;
  const ancestors: HTMLElement[] = [];
  let cursor: HTMLElement | null = slotEl;
  while (cursor && cursor !== sceneEl) {
    ancestors.unshift(cursor);
    cursor = cursor.parentElement;
  }

  let effectiveOpacity = 1;
  let effectivelyHidden = false;
  let accumulatedTransform = IDENTITY_MATRIX;

  for (const el of ancestors) {
    const cs = win ? win.getComputedStyle(el) : el.style;
    if (cs.display === "none" || cs.visibility === "hidden") {
      effectivelyHidden = true;
    }
    const op = cs.opacity !== "" && cs.opacity !== undefined ? Number.parseFloat(cs.opacity) : 1;
    if (Number.isFinite(op)) {
      effectiveOpacity *= Math.max(0, Math.min(1, op));
    }
  }

  const slotCs = win ? win.getComputedStyle(slotEl) : slotEl.style;
  let resolvedZIndex = 0;
  const rawSlotZ = slotCs.zIndex?.trim();
  if (rawSlotZ && rawSlotZ !== "auto" && Number.isFinite(Number(rawSlotZ))) {
    resolvedZIndex = Number(rawSlotZ);
  } else {
    for (let i = ancestors.length - 2; i >= 0; i--) {
      const anc = ancestors[i]!;
      if (anc.children.length === 1) {
        const ancCs = win ? win.getComputedStyle(anc) : anc.style;
        const ancZ = ancCs.zIndex?.trim();
        if (ancZ && ancZ !== "auto" && Number.isFinite(Number(ancZ))) {
          resolvedZIndex = Number(ancZ);
          break;
        }
      }
    }
  }

  const slotRect = slotEl.getBoundingClientRect();
  let x = 0;
  let y = 0;
  let width = 0;
  let height = 0;
  let rotationDeg = 0;
  let slotTransformScale = 1;

  if (slotRect.width > 0 && slotRect.height > 0) {
    // Real browser layout engine (e.g., Chromium / Electron) or explicit rect
    const stageRect = stageEl.getBoundingClientRect();
    const stageLeft = stageRect.width > 0 ? stageRect.left : stageLayout.offsetX;
    const stageTop = stageRect.height > 0 ? stageRect.top : stageLayout.offsetY;
    const stageScaleX =
      stageRect.width > 0 && stageLayout.logicalWidth > 0
        ? stageRect.width / stageLayout.logicalWidth
        : stageLayout.scale || 1;
    const stageScaleY =
      stageRect.height > 0 && stageLayout.logicalHeight > 0
        ? stageRect.height / stageLayout.logicalHeight
        : stageLayout.scale || 1;

    // Compose ancestor transforms inside sceneEl to detect rotation or CSS scale
    for (const el of ancestors) {
      const cs = win ? win.getComputedStyle(el) : el.style;
      const m = parseCssTransformList(cs.transform, el.offsetWidth || 0, el.offsetHeight || 0);
      accumulatedTransform = multiplyAffine(accumulatedTransform, m);
    }

    const scaleXFromTransform = Math.hypot(accumulatedTransform.a, accumulatedTransform.b);
    const scaleYFromTransform = Math.hypot(accumulatedTransform.c, accumulatedTransform.d);
    const angleRad = Math.atan2(accumulatedTransform.b, accumulatedTransform.a);
    const rawDeg = (angleRad * 180) / Math.PI;
    rotationDeg = Math.abs(rawDeg) < 1e-4 ? 0 : Math.round(rawDeg * 1000) / 1000;
    slotTransformScale = scaleXFromTransform || 1;

    if (rotationDeg !== 0 && slotEl.offsetWidth > 0 && slotEl.offsetHeight > 0) {
      const centerX = (slotRect.left + slotRect.width / 2 - stageLeft) / stageScaleX;
      const centerY = (slotRect.top + slotRect.height / 2 - stageTop) / stageScaleY;
      width = slotEl.offsetWidth * scaleXFromTransform;
      height = slotEl.offsetHeight * scaleYFromTransform;
      x = centerX - width / 2;
      y = centerY - height / 2;
    } else {
      x = (slotRect.left - stageLeft) / stageScaleX;
      y = (slotRect.top - stageTop) / stageScaleY;
      width = slotRect.width / stageScaleX;
      height = slotRect.height / stageScaleY;
    }
  } else {
    // Headless DOM environment without layout engine (e.g., happy-dom in Vitest)
    let parentX = 0;
    let parentY = 0;
    let parentW = stageLayout.logicalWidth;
    let parentH = stageLayout.logicalHeight;
    let worldMatrix = IDENTITY_MATRIX;

    for (const el of ancestors) {
      const cs = win ? win.getComputedStyle(el) : el.style;
      const padLeft = parseLengthOrPercent(cs.paddingLeft, parentW) ?? 0;
      const padRight = parseLengthOrPercent(cs.paddingRight, parentW) ?? 0;
      const padTop = parseLengthOrPercent(cs.paddingTop, parentH) ?? 0;
      const padBottom = parseLengthOrPercent(cs.paddingBottom, parentH) ?? 0;

      const marginLeft = parseLengthOrPercent(cs.marginLeft, parentW) ?? 0;
      const marginTop = parseLengthOrPercent(cs.marginTop, parentH) ?? 0;

      const leftVal = parseLengthOrPercent(cs.left, parentW);
      const rightVal = parseLengthOrPercent(cs.right, parentW);
      const topVal = parseLengthOrPercent(cs.top, parentH);
      const bottomVal = parseLengthOrPercent(cs.bottom, parentH);

      const attrW = parseLengthOrPercent(el.getAttribute("width"), parentW);
      const attrH = parseLengthOrPercent(el.getAttribute("height"), parentH);
      const cssW = parseLengthOrPercent(cs.width, parentW);
      const cssH = parseLengthOrPercent(cs.height, parentH);

      let boxW: number;
      if (cssW !== null) {
        boxW = cssW;
      } else if (attrW !== null) {
        boxW = attrW;
      } else if (leftVal !== null && rightVal !== null) {
        boxW = Math.max(0, parentW - leftVal - rightVal);
      } else {
        boxW = parentW;
      }

      let boxH: number;
      if (cssH !== null) {
        boxH = cssH;
      } else if (attrH !== null) {
        boxH = attrH;
      } else if (topVal !== null && bottomVal !== null) {
        boxH = Math.max(0, parentH - topVal - bottomVal);
      } else {
        boxH = parentH;
      }

      const localX =
        (leftVal !== null
          ? leftVal
          : rightVal !== null
            ? parentW - boxW - rightVal
            : 0) + marginLeft;
      const localY =
        (topVal !== null
          ? topVal
          : bottomVal !== null
            ? parentH - boxH - bottomVal
            : 0) + marginTop;

      const elX = parentX + localX;
      const elY = parentY + localY;

      if (cs.transform && cs.transform !== "none") {
        const { ox, oy } = parseTransformOrigin(cs.transformOrigin, boxW, boxH);
        const pivotX = elX + ox;
        const pivotY = elY + oy;
        const localTransform = parseCssTransformList(cs.transform, boxW, boxH);
        const toOrigin: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: pivotX, ty: pivotY };
        const fromOrigin: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: -pivotX, ty: -pivotY };
        const aroundPivot = multiplyAffine(toOrigin, multiplyAffine(localTransform, fromOrigin));
        worldMatrix = multiplyAffine(worldMatrix, aroundPivot);
      }

      if (el === slotEl) {
        const center = applyAffineToPoint(worldMatrix, elX + boxW / 2, elY + boxH / 2);
        const sx = Math.hypot(worldMatrix.a, worldMatrix.b);
        const sy = Math.hypot(worldMatrix.c, worldMatrix.d);
        const angleRad = Math.atan2(worldMatrix.b, worldMatrix.a);
        const rawDeg = (angleRad * 180) / Math.PI;
        rotationDeg = Math.abs(rawDeg) < 1e-4 ? 0 : Math.round(rawDeg * 1000) / 1000;
        slotTransformScale = sx || 1;
        width = boxW * sx;
        height = boxH * sy;
        x = center.x - width / 2;
        y = center.y - height / 2;
      } else {
        parentX = elX + padLeft;
        parentY = elY + padTop;
        parentW = Math.max(0, boxW - padLeft - padRight);
        parentH = Math.max(0, boxH - padTop - padBottom);
      }
    }
  }

  const roundCoord = (n: number): number => Math.round(n * 10000) / 10000;
  const roundedWidth = roundCoord(width);
  const roundedHeight = roundCoord(height);
  const fit = computeVirtualViewportFit(
    { width: roundedWidth, height: roundedHeight },
    virtualViewport,
  );
  const rawBorderRadius = resolveBorderRadius(slotCs);
  const borderRadius = scaleBorderRadiusCss(rawBorderRadius, slotTransformScale);

  return {
    effectivelyHidden: effectivelyHidden || effectiveOpacity <= 0,
    geometry: {
      x: roundCoord(x),
      y: roundCoord(y),
      width: roundedWidth,
      height: roundedHeight,
      viewportWidth: fit.viewportWidth,
      viewportHeight: fit.viewportHeight,
      scale: fit.scale,
      offsetX: roundCoord(fit.offsetX),
      offsetY: roundCoord(fit.offsetY),
      borderRadius,
      opacity: Math.round(effectiveOpacity * 10000) / 10000,
      zIndex: resolvedZIndex,
      rotationDeg,
    },
  };
}

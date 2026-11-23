function findMatchingBrace(css: string, openBraceIndex: number): number {
  let depth = 0;
  let i = openBraceIndex;
  const len = css.length;

  while (i < len) {
    const ch = css[i]!;
    if (ch === "/" && css[i + 1] === "*") {
      const endComment = css.indexOf("*/", i + 2);
      i = endComment === -1 ? len : endComment + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len) {
        if (css[i] === "\\") {
          i += 2;
          continue;
        }
        if (css[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return len - 1;
}

function splitTopLevelSelectors(selectorList: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i]!;
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      parts.push(selectorList.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selectorList.slice(start));
  return parts;
}

function scopeSingleSelector(rawSelector: string, scopeSelector: string): string {
  const trimmed = rawSelector.trim();
  if (!trimmed) {
    return trimmed;
  }

  // Replace :scope, :root, or :host pseudo-classes targeting the scene root element itself
  if (/^(:scope|:root|:host)(?![a-zA-Z0-9_-])/.test(trimmed)) {
    return trimmed.replace(/^(:scope|:root|:host)/, scopeSelector);
  }

  if (/(^|[\s>+~])(:scope|:root|:host)(?![a-zA-Z0-9_-])/.test(trimmed)) {
    return trimmed.replace(/(:scope|:root|:host)(?![a-zA-Z0-9_-])/g, scopeSelector);
  }

  // Replace `body` or `html` selectors at the start with the scene root
  if (/^(html|body)(?=$|[\s>+~.#[:])/i.test(trimmed)) {
    return trimmed.replace(/^(html|body)/i, scopeSelector);
  }

  return `${scopeSelector} ${trimmed}`;
}

function collectKeyframesNames(css: string): Set<string> {
  const names = new Set<string>();
  const re = /@(?:-[a-z]+-)?keyframes\s+([a-zA-Z_][a-zA-Z0-9_-]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    names.add(match[1]!);
  }
  return names;
}

function rewriteKeyframeDeclarations(
  declarations: string,
  keyframesMap: ReadonlyMap<string, string>,
): string {
  if (keyframesMap.size === 0) {
    return declarations;
  }
  return declarations.replace(
    /(animation(?:-name)?\s*:\s*)([^;{}]+)/gi,
    (_full, propPrefix: string, valuePart: string) => {
      let updated = valuePart;
      for (const [orig, scoped] of keyframesMap.entries()) {
        const wordRe = new RegExp(`(?<![a-zA-Z0-9_-])${orig}(?![a-zA-Z0-9_-])`, "g");
        updated = updated.replace(wordRe, scoped);
      }
      return `${propPrefix}${updated}`;
    },
  );
}

function scopeCssRulesInternal(
  css: string,
  scopeSelector: string,
  keyframesMap: ReadonlyMap<string, string>,
): string {
  let out = "";
  let i = 0;
  const len = css.length;

  while (i < len) {
    // Preserve whitespace
    const wsMatch = /^\s+/.exec(css.slice(i));
    if (wsMatch) {
      out += wsMatch[0];
      i += wsMatch[0].length;
      continue;
    }

    // Preserve comments
    if (css.startsWith("/*", i)) {
      const endComment = css.indexOf("*/", i + 2);
      if (endComment === -1) {
        out += css.slice(i);
        break;
      }
      out += css.slice(i, endComment + 2);
      i = endComment + 2;
      continue;
    }

    // Find next `{` or `;` at top level (ignoring strings & comments)
    let cursor = i;
    let nextToken: "{" | ";" | null = null;
    while (cursor < len) {
      const ch = css[cursor]!;
      if (ch === "/" && css[cursor + 1] === "*") {
        const endC = css.indexOf("*/", cursor + 2);
        cursor = endC === -1 ? len : endC + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        cursor++;
        while (cursor < len) {
          if (css[cursor] === "\\") {
            cursor += 2;
            continue;
          }
          if (css[cursor] === q) {
            cursor++;
            break;
          }
          cursor++;
        }
        continue;
      }
      if (ch === "{" || ch === ";") {
        nextToken = ch;
        break;
      }
      cursor++;
    }

    if (nextToken === null) {
      out += css.slice(i);
      break;
    }

    if (nextToken === ";") {
      // Statement at-rule such as @import or @charset
      out += css.slice(i, cursor + 1);
      i = cursor + 1;
      continue;
    }

    // Block rule `{ ... }`
    const prelude = css.slice(i, cursor).trim();
    const closeBrace = findMatchingBrace(css, cursor);
    const body = css.slice(cursor + 1, closeBrace);

    if (prelude.startsWith("@")) {
      const lowerPrelude = prelude.toLowerCase();
      if (/^@(?:-[a-z]+-)?keyframes\b/.test(lowerPrelude)) {
        const updatedPrelude = prelude.replace(
          /^(@(?:-[a-z]+-)?keyframes\s+)([a-zA-Z_][a-zA-Z0-9_-]*)/i,
          (_m, atPart: string, name: string) => `${atPart}${keyframesMap.get(name) ?? name}`,
        );
        out += `${updatedPrelude} {${body}}`;
      } else if (
        lowerPrelude.startsWith("@font-face") ||
        lowerPrelude.startsWith("@page") ||
        lowerPrelude.startsWith("@property")
      ) {
        out += `${prelude} {${body}}`;
      } else {
        // Conditional group rules (@media, @supports, @container, @layer)
        const scopedInner = scopeCssRulesInternal(body, scopeSelector, keyframesMap);
        out += `${prelude} {${scopedInner}}`;
      }
    } else {
      const scopedSelectors = splitTopLevelSelectors(prelude)
        .map((sel) => scopeSingleSelector(sel, scopeSelector))
        .filter((sel) => sel.length > 0)
        .join(", ");
      const rewrittenBody = rewriteKeyframeDeclarations(body, keyframesMap);
      out += `${scopedSelectors} {${rewrittenBody}}`;
    }

    i = closeBrace + 1;
  }

  return out;
}

export function scopeSceneCss(rawCss: string, scopeId: string): string {
  const scopeSelector = `[data-scene-scope="${scopeId}"]`;
  const keyframeNames = collectKeyframesNames(rawCss);
  const keyframesMap = new Map<string, string>();
  for (const name of keyframeNames) {
    keyframesMap.set(name, `${scopeId}-${name}`);
  }
  return scopeCssRulesInternal(rawCss, scopeSelector, keyframesMap);
}

export interface ParsedRawSceneBlock {
  id?: string;
  title?: string;
  notes?: string;
  bookmark?: string;
  html: string;
}

function parseAttributes(openTag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  // Strip `<tagName` and trailing `>` or `/>`
  const inner = openTag.replace(/^<[a-zA-Z0-9:-]+/, "").replace(/\/?>$/, "");
  const attrRegex = /([a-zA-Z0-9_:@.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(inner)) !== null) {
    const name = match[1]!.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = value;
  }
  return attrs;
}

interface TopLevelNode {
  kind: "element" | "text";
  tagName?: string;
  attrs?: Record<string, string>;
  outerHtml: string;
  innerHtml?: string;
}

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function findTagEnd(source: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return source.length - 1;
}

function scanTopLevelNodes(html: string): TopLevelNode[] {
  const nodes: TopLevelNode[] = [];
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      nodes.push({ kind: "text", outerHtml: html.slice(i) });
      break;
    }
    if (lt > i) {
      nodes.push({ kind: "text", outerHtml: html.slice(i, lt) });
    }

    // HTML comment
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      if (endComment === -1) {
        nodes.push({ kind: "text", outerHtml: html.slice(lt) });
        break;
      }
      nodes.push({ kind: "text", outerHtml: html.slice(lt, endComment + 3) });
      i = endComment + 3;
      continue;
    }

    // Doctype or closing tag at top level
    if (html.startsWith("<!", lt) || html.startsWith("</", lt)) {
      const gt = findTagEnd(html, lt);
      i = gt + 1;
      continue;
    }

    const openEnd = findTagEnd(html, lt);
    const openTag = html.slice(lt, openEnd + 1);
    const tagMatch = /^<([a-zA-Z0-9:-]+)/.exec(openTag);
    if (!tagMatch) {
      nodes.push({ kind: "text", outerHtml: html[lt]! });
      i = lt + 1;
      continue;
    }

    const tagName = tagMatch[1]!.toLowerCase();
    const attrs = parseAttributes(openTag);
    const selfClosing = openTag.endsWith("/>") || VOID_ELEMENTS.has(tagName);

    if (selfClosing) {
      nodes.push({
        kind: "element",
        tagName,
        attrs,
        outerHtml: openTag,
        innerHtml: "",
      });
      i = openEnd + 1;
      continue;
    }

    // Raw text elements: script and style
    if (tagName === "script" || tagName === "style") {
      const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
      const rest = html.slice(openEnd + 1);
      const closeMatch = closeRe.exec(rest);
      if (!closeMatch) {
        nodes.push({
          kind: "element",
          tagName,
          attrs,
          outerHtml: html.slice(lt),
          innerHtml: rest,
        });
        break;
      }
      const closeStart = openEnd + 1 + closeMatch.index;
      const closeEnd = closeStart + closeMatch[0].length;
      nodes.push({
        kind: "element",
        tagName,
        attrs,
        outerHtml: html.slice(lt, closeEnd),
        innerHtml: html.slice(openEnd + 1, closeStart),
      });
      i = closeEnd;
      continue;
    }

    // Normal element: track nesting depth of same tagName (skipping comments and raw tags)
    let depth = 1;
    let cursor = openEnd + 1;
    let innerEnd = len;
    let outerEnd = len;

    while (cursor < len && depth > 0) {
      const nextLt = html.indexOf("<", cursor);
      if (nextLt === -1) {
        cursor = len;
        break;
      }
      if (html.startsWith("<!--", nextLt)) {
        const cEnd = html.indexOf("-->", nextLt + 4);
        cursor = cEnd === -1 ? len : cEnd + 3;
        continue;
      }
      const nextGt = findTagEnd(html, nextLt);
      const tagStr = html.slice(nextLt, nextGt + 1);

      const closeTagMatch = /^<\/([a-zA-Z0-9:-]+)\s*>$/.exec(tagStr);
      if (closeTagMatch) {
        if (closeTagMatch[1]!.toLowerCase() === tagName) {
          depth--;
          if (depth === 0) {
            innerEnd = nextLt;
            outerEnd = nextGt + 1;
            break;
          }
        }
        cursor = nextGt + 1;
        continue;
      }

      const nestedOpenMatch = /^<([a-zA-Z0-9:-]+)/.exec(tagStr);
      if (nestedOpenMatch) {
        const nestedTag = nestedOpenMatch[1]!.toLowerCase();
        if (nestedTag === "script" || nestedTag === "style") {
          const rawCloseRe = new RegExp(`</${nestedTag}\\s*>`, "i");
          const rawMatch = rawCloseRe.exec(html.slice(nextGt + 1));
          cursor = rawMatch ? nextGt + 1 + rawMatch.index + rawMatch[0].length : len;
          continue;
        }
        if (nestedTag === tagName && !tagStr.endsWith("/>") && !VOID_ELEMENTS.has(nestedTag)) {
          depth++;
        }
      }
      cursor = nextGt + 1;
    }

    nodes.push({
      kind: "element",
      tagName,
      attrs,
      outerHtml: html.slice(lt, outerEnd),
      innerHtml: html.slice(openEnd + 1, innerEnd),
    });
    i = outerEnd;
  }

  return nodes;
}

function unwrapDocumentHtml(rawHtml: string): { headExtras: string; bodyHtml: string } {
  const top = scanTopLevelNodes(rawHtml);
  const htmlNode = top.find((n) => n.kind === "element" && n.tagName === "html");
  const rootChildren = htmlNode?.innerHtml !== undefined ? scanTopLevelNodes(htmlNode.innerHtml) : top;

  const headNode = rootChildren.find((n) => n.kind === "element" && n.tagName === "head");
  const bodyNode = rootChildren.find((n) => n.kind === "element" && n.tagName === "body");

  if (!bodyNode) {
    return { headExtras: headNode?.innerHtml ?? "", bodyHtml: rawHtml };
  }
  return {
    headExtras: headNode?.innerHtml ?? "",
    bodyHtml: bodyNode.innerHtml ?? "",
  };
}

export interface ExtractedInlineStyleOrLink {
  kind: "inline" | "link";
  contentOrHref: string;
}

export interface ExtractedSceneScript {
  kind: "inline" | "external";
  contentOrSrc: string;
}

export interface ExtractedSceneMarkup {
  cleanHtml: string;
  styles: ExtractedInlineStyleOrLink[];
  scripts: ExtractedSceneScript[];
  notes?: string;
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function htmlNotesToPlainText(html: string): string {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  const withBreaks = withoutComments
    .replace(/<br\s*\/?>\s*\r?\n?/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|section|article)\s*>\s*\r?\n?/gi, "\n");
  const stripped = withBreaks.replace(/<[^>]+>/g, "");
  const decoded = decodeBasicHtmlEntities(stripped);
  const lines = decoded
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1] !== ""));
  return lines.join("\n").trim();
}

function findMatchingElementClose(
  source: string,
  tagName: string,
  afterOpenIndex: number,
): { innerEnd: number; outerEnd: number } {
  const len = source.length;
  let depth = 1;
  let cursor = afterOpenIndex;
  let innerEnd = len;
  let outerEnd = len;

  while (cursor < len && depth > 0) {
    const nextLt = source.indexOf("<", cursor);
    if (nextLt === -1) {
      break;
    }
    if (source.startsWith("<!--", nextLt)) {
      const cEnd = source.indexOf("-->", nextLt + 4);
      cursor = cEnd === -1 ? len : cEnd + 3;
      continue;
    }
    const nextGt = findTagEnd(source, nextLt);
    const tagStr = source.slice(nextLt, nextGt + 1);

    const closeTagMatch = /^<\/([a-zA-Z0-9:-]+)\s*>$/.exec(tagStr);
    if (closeTagMatch) {
      if (closeTagMatch[1]!.toLowerCase() === tagName) {
        depth--;
        if (depth === 0) {
          innerEnd = nextLt;
          outerEnd = nextGt + 1;
          break;
        }
      }
      cursor = nextGt + 1;
      continue;
    }

    const nestedOpenMatch = /^<([a-zA-Z0-9:-]+)/.exec(tagStr);
    if (nestedOpenMatch) {
      const nestedTag = nestedOpenMatch[1]!.toLowerCase();
      if (nestedTag === "script" || nestedTag === "style") {
        const rawCloseRe = new RegExp(`</${nestedTag}\\s*>`, "i");
        const rawMatch = rawCloseRe.exec(source.slice(nextGt + 1));
        cursor = rawMatch ? nextGt + 1 + rawMatch.index + rawMatch[0].length : len;
        continue;
      }
      if (nestedTag === tagName && !tagStr.endsWith("/>") && !VOID_ELEMENTS.has(nestedTag)) {
        depth++;
      }
    }
    cursor = nextGt + 1;
  }

  return { innerEnd, outerEnd };
}

export function extractSceneAssetsFromHtml(sceneHtml: string): ExtractedSceneMarkup {
  const styles: ExtractedInlineStyleOrLink[] = [];
  const scripts: ExtractedSceneScript[] = [];
  const extractedNotes: string[] = [];

  // Strip and collect <style>...</style>, <link rel="stylesheet" ...>, <script ...>...</script>,
  // and speaker notes (<aside data-notes>...</aside>, <template data-notes>...</template>)
  // while ignoring HTML comments
  let result = "";
  let i = 0;
  const len = sceneHtml.length;

  while (i < len) {
    const lt = sceneHtml.indexOf("<", i);
    if (lt === -1) {
      result += sceneHtml.slice(i);
      break;
    }
    result += sceneHtml.slice(i, lt);

    if (sceneHtml.startsWith("<!--", lt)) {
      const endC = sceneHtml.indexOf("-->", lt + 4);
      if (endC === -1) {
        result += sceneHtml.slice(lt);
        break;
      }
      result += sceneHtml.slice(lt, endC + 3);
      i = endC + 3;
      continue;
    }

    const openEnd = findTagEnd(sceneHtml, lt);
    const openTag = sceneHtml.slice(lt, openEnd + 1);
    const tagMatch = /^<([a-zA-Z0-9:-]+)/.exec(openTag);
    if (!tagMatch) {
      result += sceneHtml[lt]!;
      i = lt + 1;
      continue;
    }

    const tagName = tagMatch[1]!.toLowerCase();
    if (tagName === "aside" || tagName === "template") {
      const attrs = parseAttributes(openTag);
      if ("data-notes" in attrs) {
        const selfClosing = openTag.endsWith("/>");
        let inner = "";
        let nextIdx = openEnd + 1;
        if (!selfClosing) {
          const { innerEnd, outerEnd } = findMatchingElementClose(
            sceneHtml,
            tagName,
            openEnd + 1,
          );
          inner = sceneHtml.slice(openEnd + 1, innerEnd);
          nextIdx = outerEnd;
        }
        const attrNote = (attrs["data-notes"] ?? "").trim();
        const resolvedNote = attrNote.length > 0 ? attrNote : htmlNotesToPlainText(inner);
        if (resolvedNote.length > 0) {
          extractedNotes.push(resolvedNote);
        }
        i = nextIdx;
        continue;
      }
    }

    if (tagName === "style") {
      const attrs = parseAttributes(openTag);
      const closeMatch = /<\/style\s*>/i.exec(sceneHtml.slice(openEnd + 1));
      const inner = closeMatch
        ? sceneHtml.slice(openEnd + 1, openEnd + 1 + closeMatch.index)
        : sceneHtml.slice(openEnd + 1);
      if (!attrs["type"] || attrs["type"].toLowerCase() === "text/css") {
        styles.push({ kind: "inline", contentOrHref: inner });
      }
      i = closeMatch ? openEnd + 1 + closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    if (tagName === "link") {
      const attrs = parseAttributes(openTag);
      if ((attrs["rel"] ?? "").toLowerCase() === "stylesheet" && attrs["href"]) {
        styles.push({ kind: "link", contentOrHref: attrs["href"] });
        i = openEnd + 1;
        continue;
      }
    }

    if (tagName === "script") {
      const attrs = parseAttributes(openTag);
      const selfClosing = openTag.endsWith("/>");
      let inner = "";
      let nextIdx = openEnd + 1;
      if (!selfClosing) {
        const closeMatch = /<\/script\s*>/i.exec(sceneHtml.slice(openEnd + 1));
        inner = closeMatch
          ? sceneHtml.slice(openEnd + 1, openEnd + 1 + closeMatch.index)
          : sceneHtml.slice(openEnd + 1);
        nextIdx = closeMatch ? openEnd + 1 + closeMatch.index + closeMatch[0].length : len;
      }
      const typeAttr = (attrs["type"] ?? "module").toLowerCase();
      if (typeAttr === "module" || typeAttr === "text/javascript" || typeAttr === "") {
        if (attrs["src"]) {
          scripts.push({ kind: "external", contentOrSrc: attrs["src"] });
        } else if (inner.trim().length > 0) {
          scripts.push({ kind: "inline", contentOrSrc: inner });
        }
      }
      i = nextIdx;
      continue;
    }

    result += openTag;
    i = openEnd + 1;
  }

  return {
    cleanHtml: result,
    styles,
    scripts,
    notes: extractedNotes.length > 0 ? extractedNotes.join("\n\n") : undefined,
  };
}

export function splitHtmlIntoSceneBlocks(rawHtml: string): ParsedRawSceneBlock[] {
  const { headExtras, bodyHtml } = unwrapDocumentHtml(rawHtml);
  const nodes = scanTopLevelNodes(bodyHtml);

  const contentElements = nodes.filter(
    (n) =>
      n.kind === "element" &&
      n.tagName !== "style" &&
      n.tagName !== "link" &&
      n.tagName !== "script",
  );
  const hasNonWhitespaceText = nodes.some(
    (n) => n.kind === "text" && n.outerHtml.replace(/<!--[\s\S]*?-->/g, "").trim().length > 0,
  );

  const allContentAreSections =
    !hasNonWhitespaceText &&
    contentElements.length > 0 &&
    contentElements.every((el) => el.tagName === "section");

  const shouldSplitSections =
    allContentAreSections &&
    (contentElements.length >= 2 ||
      contentElements.some((el) => el.attrs && "data-scene" in el.attrs));

  if (!shouldSplitSections) {
    const singleSectionAttrs =
      allContentAreSections && contentElements.length === 1
        ? contentElements[0]!.attrs ?? {}
        : undefined;
    return [
      {
        title: singleSectionAttrs?.["data-title"] || singleSectionAttrs?.["title"] || undefined,
        notes: singleSectionAttrs?.["data-notes"] || undefined,
        bookmark: singleSectionAttrs?.["data-bookmark"] || undefined,
        html: headExtras ? `${headExtras}\n${bodyHtml}` : bodyHtml,
      },
    ];
  }

  const sharedTopAssets = [
    headExtras,
    ...nodes
      .filter(
        (n) => n.kind === "element" && (n.tagName === "style" || n.tagName === "link"),
      )
      .map((n) => n.outerHtml),
  ]
    .filter((s) => s.trim().length > 0)
    .join("\n");

  return contentElements.map((sec) => {
    const attrs = sec.attrs ?? {};
    const id = attrs["data-scene"] || attrs["id"] || undefined;
    const title = attrs["data-title"] || attrs["title"] || undefined;
    const notes = attrs["data-notes"] || undefined;
    const bookmark = attrs["data-bookmark"] || undefined;
    const combinedHtml = sharedTopAssets ? `${sharedTopAssets}\n${sec.outerHtml}` : sec.outerHtml;
    return {
      id,
      title,
      notes,
      bookmark,
      html: combinedHtml,
    };
  });
}

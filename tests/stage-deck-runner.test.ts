import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PresentorRuntime } from "../src/index.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const tracerDeckDir = path.join(currentDir, "fixtures", "tracer-deck");

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-deck-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return dir;
}

afterEach(async () => {
  while (openRuntimes.length > 0) {
    const runtime = openRuntimes.pop();
    if (runtime) {
      await runtime.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("PresentorRuntime — Stage & continuous Deck mounting", () => {
  it("loads a Deck directory, mounts all modular HTML Scenes into one continuous Stage DOM at default 1920x1080 logical resolution, and uniformly letterboxes on resize", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Architecture Demo",
        scenes: ["scenes/01-intro.html", "scenes/02-architecture.html", "scenes/03-wrapup.html"],
      }),
      "scenes/01-intro.html": `<div class="intro"><h1>Opening Scene</h1></div>`,
      "scenes/02-architecture.html": `<div class="arch"><h1>System Diagram</h1></div>`,
      "scenes/03-wrapup.html": `<div class="wrap"><h1>Closing Notes</h1></div>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 960, height: 600 },
    });
    openRuntimes.push(runtime);

    // Default logical resolution is 1920x1080
    expect(runtime.deck.title).toBe("Architecture Demo");
    expect(runtime.deck.stage).toEqual({ width: 1920, height: 1080 });
    expect(runtime.deck.sceneCount).toBe(3);

    // All three Scenes are mounted simultaneously into one continuous Stage DOM
    const mountedSceneEls = runtime.stageElement.querySelectorAll("[data-presentor-scene]");
    expect(mountedSceneEls).toHaveLength(3);
    expect(mountedSceneEls[0]?.querySelector("h1")?.textContent).toBe("Opening Scene");
    expect(mountedSceneEls[1]?.querySelector("h1")?.textContent).toBe("System Diagram");
    expect(mountedSceneEls[2]?.querySelector("h1")?.textContent).toBe("Closing Notes");

    // First Scene is active; others are inactive in the continuous DOM
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.element).toBe(mountedSceneEls[0]);
    expect(mountedSceneEls[0]?.getAttribute("data-active")).toBe("true");
    expect(mountedSceneEls[1]?.getAttribute("data-active")).toBe("false");
    expect(mountedSceneEls[2]?.getAttribute("data-active")).toBe("false");

    // 960x600 viewport fitting 1920x1080: uniform scale = 0.5, scaled = 960x540, letterboxed 30px top/bottom
    expect(runtime.getStageLayout()).toEqual({
      logicalWidth: 1920,
      logicalHeight: 1080,
      viewportWidth: 960,
      viewportHeight: 600,
      scale: 0.5,
      scaledWidth: 960,
      scaledHeight: 540,
      offsetX: 0,
      offsetY: 30,
    });
    expect(runtime.stageElement.style.width).toBe("1920px");
    expect(runtime.stageElement.style.height).toBe("1080px");
    expect(runtime.stageElement.style.transform).toBe("scale(0.5)");
    expect(runtime.stageElement.style.left).toBe("0px");
    expect(runtime.stageElement.style.top).toBe("30px");

    // Resizing to wider 2000x1080 viewport pillarboxes horizontally (scale = 1, offsetX = 40, offsetY = 0)
    runtime.resizeViewport(2000, 1080);
    expect(runtime.getStageLayout()).toEqual({
      logicalWidth: 1920,
      logicalHeight: 1080,
      viewportWidth: 2000,
      viewportHeight: 1080,
      scale: 1,
      scaledWidth: 1920,
      scaledHeight: 1080,
      offsetX: 40,
      offsetY: 0,
    });
    expect(runtime.stageElement.style.transform).toBe("scale(1)");
    expect(runtime.stageElement.style.left).toBe("40px");
    expect(runtime.stageElement.style.top).toBe("0px");
  });

  it("supports custom logical Stage resolution and Scenes authored as <section> blocks", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Section Block Deck",
        stage: { width: 1280, height: 720 },
        scenes: ["deck.html"],
      }),
      "deck.html": `
        <section id="welcome" data-title="Welcome">
          <h1>Section One</h1>
        </section>
        <section id="demo" data-title="Live Demo">
          <h1>Section Two</h1>
        </section>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 640, height: 360 },
    });
    openRuntimes.push(runtime);

    expect(runtime.deck.stage).toEqual({ width: 1280, height: 720 });
    expect(runtime.deck.sceneCount).toBe(2);
    expect(runtime.getStageLayout()).toMatchObject({
      logicalWidth: 1280,
      logicalHeight: 720,
      scale: 0.5,
      offsetX: 0,
      offsetY: 0,
    });

    expect(runtime.scenes.map((s) => s.id)).toEqual(["welcome", "demo"]);
    expect(runtime.scenes[0]?.element.querySelector("h1")?.textContent).toBe("Section One");
    expect(runtime.scenes[1]?.element.querySelector("h1")?.textContent).toBe("Section Two");
  });

  it("isolates each Scene's inline and linked CSS rules so styles never bleed into other Scenes", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-red.html", "02-blue.html", "03-plain.html"],
      }),
      "01-red.css": `.callout { font-weight: 700; color: rgb(220, 38, 38); }`,
      "01-red.html": `
        <link rel="stylesheet" href="./01-red.css" />
        <style>
          :scope { background-color: rgb(15, 23, 42); }
          h1 { color: rgb(255, 0, 0); }
        </style>
        <h1>Red Heading</h1>
        <p class="callout">Red Callout</p>
      `,
      "02-blue.html": `
        <style>
          h1 { color: rgb(0, 128, 255); }
        </style>
        <h1>Blue Heading</h1>
        <p class="callout">Unstyled Callout in Scene 2</p>
      `,
      "03-plain.html": `
        <h1>Plain Heading</h1>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    const scene1 = runtime.scenes[0]!.element;
    const scene2 = runtime.scenes[1]!.element;
    const scene3 = runtime.scenes[2]!.element;

    expect(window.getComputedStyle(scene1).backgroundColor).toBe("rgb(15, 23, 42)");
    expect(window.getComputedStyle(scene2).backgroundColor).not.toBe("rgb(15, 23, 42)");

    expect(window.getComputedStyle(scene1.querySelector("h1")!).color).toBe("rgb(255, 0, 0)");
    expect(window.getComputedStyle(scene2.querySelector("h1")!).color).toBe("rgb(0, 128, 255)");
    expect(window.getComputedStyle(scene3.querySelector("h1")!).color).not.toBe("rgb(255, 0, 0)");
    expect(window.getComputedStyle(scene3.querySelector("h1")!).color).not.toBe("rgb(0, 128, 255)");

    expect(window.getComputedStyle(scene1.querySelector(".callout")!).color).toBe("rgb(220, 38, 38)");
    expect(window.getComputedStyle(scene2.querySelector(".callout")!).color).not.toBe("rgb(220, 38, 38)");
  });

  it("executes each Scene's ES module in an isolated lexical scope with a scene handle scoped to that Scene's root element", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-alpha.html", "02-beta.html"],
      }),
      "helper.js": `export function tag(label) { return "[" + label + "]"; }`,
      "01-alpha.html": `
        <div class="target">placeholder-1</div>
        <script type="module">
          import { tag } from "./helper.js";
          const collidingIdentifier = "Alpha";
          export default function (scene) {
            const el = scene.querySelector(".target");
            if (el) {
              el.textContent = tag(collidingIdentifier + ":" + scene.id);
            }
            scene.root.setAttribute("data-root-verified", String(scene.root.querySelectorAll(".target").length));
          }
        </script>
      `,
      "02-beta.js": `
        const collidingIdentifier = "Beta";
        export default function (scene) {
          const el = scene.querySelector(".target");
          if (el) {
            el.textContent = collidingIdentifier + ":" + scene.id;
          }
          scene.root.setAttribute("data-root-verified", String(scene.querySelectorAll(".target").length));
        }
      `,
      "02-beta.html": `
        <div class="target">placeholder-2</div>
        <script type="module" src="./02-beta.js"></script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    const scene1 = runtime.scenes[0]!.element;
    const scene2 = runtime.scenes[1]!.element;

    expect(scene1.querySelector(".target")?.textContent).toBe("[Alpha:01-alpha]");
    expect(scene1.getAttribute("data-root-verified")).toBe("1");

    expect(scene2.querySelector(".target")?.textContent).toBe("Beta:02-beta");
    expect(scene2.getAttribute("data-root-verified")).toBe("1");
  });

  it("navigates forward with ArrowRight and Space, backward with ArrowLeft, clamps cleanly at Deck bounds, and preserves continuous DOM state without reloads", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-intro.html", "02-middle.html", "03-final.html"],
      }),
      "01-intro.html": `
        <h1>Intro</h1>
        <span class="mount-count">0</span>
        <script type="module">
          let mounts = 0;
          export default function (scene) {
            mounts += 1;
            const counter = scene.querySelector(".mount-count");
            if (counter) counter.textContent = String(mounts);
          }
        </script>
      `,
      "02-middle.html": `<h1>Middle</h1>`,
      "03-final.html": `<h1>Final</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    const initialStageNode = runtime.stageElement;
    const initialSceneNodes = runtime.scenes.map((s) => s.element);

    // Starts at Scene 0; ArrowLeft at start stops cleanly at Scene 0
    expect(runtime.activeSceneIndex).toBe(0);
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.id).toBe("01-intro");

    // Mutate live DOM state on Scene 0 to verify continuous DOM preservation across transitions
    initialSceneNodes[0]!.setAttribute("data-ephemeral-marker", "alive");

    // ArrowRight advances 0 -> 1
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.id).toBe("02-middle");
    expect(initialSceneNodes[0]!.getAttribute("data-active")).toBe("false");
    expect(initialSceneNodes[0]!.getAttribute("data-scene-position")).toBe("past");
    expect(initialSceneNodes[1]!.getAttribute("data-active")).toBe("true");
    expect(initialSceneNodes[1]!.getAttribute("data-scene-position")).toBe("active");
    expect(initialSceneNodes[2]!.getAttribute("data-scene-position")).toBe("future");

    // Space advances 1 -> 2
    runtime.pressKey(" ");
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeScene.id).toBe("03-final");
    expect(initialSceneNodes[2]!.getAttribute("data-active")).toBe("true");

    // ArrowRight and Space at the final Scene stop cleanly at index 2
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(2);
    runtime.pressKey("Space");
    expect(runtime.activeSceneIndex).toBe(2);

    // ArrowLeft returns 2 -> 1 -> 0 and clamps at 0
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(1);
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);

    // Continuous Stage DOM nodes were never reloaded or recreated, and Scene 0 module ran only once
    expect(runtime.stageElement).toBe(initialStageNode);
    expect(runtime.scenes.map((s) => s.element)).toEqual(initialSceneNodes);
    expect(initialSceneNodes[0]!.getAttribute("data-ephemeral-marker")).toBe("alive");
    expect(initialSceneNodes[0]!.querySelector(".mount-count")?.textContent).toBe("1");
  });

  it("runs the checked-in tracer-deck fixture and isolates identically named @keyframes across Scenes", async () => {
    const runtime = await PresentorRuntime.open(tracerDeckDir, {
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);

    expect(runtime.deck.title).toBe("Presentor Tracer Deck");
    expect(runtime.deck.sceneCount).toBe(3);

    const s1 = runtime.scenes[0]!.element;
    const s2 = runtime.scenes[1]!.element;
    const s3 = runtime.scenes[2]!.element;

    expect(s1.dataset.initializedBy).toBe("scene-one");
    expect(s2.dataset.initializedBy).toBe("scene-two");

    const s1Computed = window.getComputedStyle(s1.querySelector(".headline")!);
    const s2Computed = window.getComputedStyle(s2.querySelector(".headline")!);
    const anim1 = s1Computed.animationName || s1Computed.getPropertyValue("animation").split(/\s+/)[0]!;
    const anim2 = s2Computed.animationName || s2Computed.getPropertyValue("animation").split(/\s+/)[0]!;
    expect(anim1).toContain("reveal");
    expect(anim2).toContain("reveal");
    expect(anim1).not.toBe(anim2);

    // Scene 3's .headline has no scene style and does not inherit Scene 1 or Scene 2's color
    expect(window.getComputedStyle(s3.querySelector(".headline")!).color).not.toBe("rgb(248, 250, 252)");
    expect(window.getComputedStyle(s3.querySelector(".headline")!).color).not.toBe("rgb(56, 189, 248)");
  });
});

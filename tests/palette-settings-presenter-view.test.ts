import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PresentorRuntime } from "../src/index.js";

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];
const openServers: http.Server[] = [];

async function startDemoServer(): Promise<{
  readonly origin: string;
  readonly pageLoads: string[];
}> {
  const pageLoads: string[] = [];
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.headers["x-presentor-preflight"] === "1") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    const route = reqUrl.pathname + reqUrl.search;
    pageLoads.push(route);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body>
    <main data-route="${route}">
      <input id="app-input" type="text" value="" />
      <a id="drift-link" href="/account/qna-drift">Q&A Drift</a>
      <div id="app-key-log"></div>
    </main>
    <script>
      const keyLog = document.getElementById("app-key-log");
      window.addEventListener("keydown", (e) => {
        keyLog.textContent = (keyLog.textContent ? keyLog.textContent + "|" : "") + e.key;
      });
      window.addEventListener("message", (e) => {
        if (e.data === "drift-now") {
          history.pushState({}, "", "/account/qna-drift");
        }
      });
    </script>
  </body>
</html>`);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  openServers.push(server);
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    pageLoads,
  };
}

async function flushRuntimeTasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20));
  const maybeHappyDom = (
    window as unknown as { happyDOM?: { waitUntilComplete(): Promise<void> } }
  ).happyDOM;
  if (maybeHappyDom) {
    await maybeHappyDom.waitUntilComplete();
  }
}

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-palette-pv-"));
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
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("PresentorRuntime — Cmd+K Palette, Keybinding Settings & Presenter View", () => {
  it("extracts speaker notes from <aside data-notes>, <template data-notes>, deck.json notes, and scene.step({ notes }) without rendering notes on the audience Stage", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Speaker Notes Deck",
        scenes: [
          "01-aside-notes.html",
          "02-template-notes.html",
          {
            src: "03-manifest-notes.html",
            title: "Manifest Scene",
            notes: "Manifest-level speaker cue for Scene 3.",
          },
        ],
      }),
      "01-aside-notes.html": `
        <h1>Opening Narrative</h1>
        <aside data-notes>
          <p>Welcome the audience.</p>
          <p>Highlight zero-touch framing.</p>
        </aside>
        <script type="module">
          export default function (scene) {
            scene.step({
              title: "Reveal Diagram",
              notes: "Step-specific cue: walk through the persistent host layer.",
              enter() {
                scene.root.setAttribute("data-diagram", "shown");
              },
            });
            scene.step({
              title: "Fallback To Scene Notes",
              enter() {
                scene.root.setAttribute("data-diagram", "zoomed");
              },
            });
          }
        </script>
      `,
      "02-template-notes.html": `
        <h1>Live Demo Setup</h1>
        <template data-notes>Template speaker cue: mention ephemeral storage isolation.</template>
      `,
      "03-manifest-notes.html": `
        <h1>Closing Takeaways</h1>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    // Audience Stage DOM never renders <aside data-notes> or <template data-notes>
    expect(runtime.stageElement.querySelector("[data-notes]")).toBeNull();
    expect(runtime.scenes[0]!.element.textContent).not.toContain("Welcome the audience");
    expect(runtime.scenes[1]!.element.textContent).not.toContain("Template speaker cue");

    // Scene 0 base step uses <aside data-notes>
    expect(runtime.activeStep.notes).toBe(
      "Welcome the audience.\nHighlight zero-touch framing.",
    );

    // Scene 0 Step 1 overrides notes via scene.step({ notes })
    runtime.stepForward();
    expect(runtime.activeStep.title).toBe("Reveal Diagram");
    expect(runtime.activeStep.notes).toBe(
      "Step-specific cue: walk through the persistent host layer.",
    );

    // Scene 0 Step 2 omits notes and inherits Scene 0's <aside data-notes>
    runtime.stepForward();
    expect(runtime.activeStep.title).toBe("Fallback To Scene Notes");
    expect(runtime.activeStep.notes).toBe(
      "Welcome the audience.\nHighlight zero-touch framing.",
    );

    // Scene 1 uses <template data-notes>
    runtime.stepForward();
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStep.notes).toBe(
      "Template speaker cue: mention ephemeral storage isolation.",
    );

    // Scene 2 uses deck.json manifest notes
    runtime.stepForward();
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeStep.notes).toBe("Manifest-level speaker cue for Scene 3.");
  });

  it("opens the Cmd+K Presenter Command Palette from both Stage Focus and Session Focus, keeps the Stage chromeless when closed, and filters/executes Scene jumps, Bookmark jumps, drifted Reset Session, Disengage Session, and Presenter View toggling", async () => {
    const server = await startDemoServer();
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL(
      `${server.origin}/stage-host`,
    );

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Palette Operations Deck",
        sessions: {
          storefront: {
            url: `${server.origin}/products`,
            viewport: "1440x900",
          },
          admin: {
            url: `${server.origin}/admin`,
            viewport: "1440x900",
          },
        },
        scenes: [
          { src: "01-intro.html", title: "Opening Keynote", bookmark: "Opening" },
          { src: "02-live-checkout.html", title: "Live Storefront" },
          { src: "03-architecture.html", title: "Database Architecture" },
        ],
      }),
      "01-intro.html": `
        <h1>Opening Keynote</h1>
        <script type="module">
          export default function (scene) {
            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-intro-beat", "enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-intro-beat");
              },
            });
          }
        </script>
      `,
      "02-live-checkout.html": `
        <style>
          .card { opacity: 0.4; transition: opacity 300ms ease; }
          .card.mobile { opacity: 1; }
        </style>
        <div class="card">Checkout</div>
        <presentor-session name="storefront"></presentor-session>
        <script type="module">
          export default function (scene) {
            const card = scene.querySelector(".card");
            scene.step({
              enter({ instant }) {
                scene.session("storefront").navigate("${server.origin}/cart");
                scene.root.setAttribute("data-step1-instant", String(instant));
              },
              back() {
                scene.session("storefront").navigate("${server.origin}/products");
              },
            });
            scene.step({
              bookmark: "Mobile Checkout",
              enter({ instant }) {
                card.classList.add("mobile");
                scene.session("storefront").setViewport("390x844");
                scene.root.setAttribute("data-step2-instant", String(instant));
              },
              back() {
                card.classList.remove("mobile");
                scene.session("storefront").setViewport("1440x900");
              },
            });
          }
        </script>
      `,
      "03-architecture.html": `<h1>Database Architecture</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    // 1. Chromeless Stage when palette is closed
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.paletteElement).toBeNull();
    expect(runtime.viewportElement.querySelector("[data-presentor-palette]")).toBeNull();
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);

    // 2. Open via Cmd+K from Stage Focus, close via Escape, keeping Stage chromeless
    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(true);
    expect(runtime.paletteElement).not.toBeNull();
    expect(runtime.viewportElement.querySelector("[data-presentor-palette]")).toBe(
      runtime.paletteElement,
    );
    // stageElement itself remains completely free of toolbar/button chrome even while overlay is open
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);

    runtime.pressKey("Escape");
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.paletteElement).toBeNull();
    expect(runtime.viewportElement.querySelector("[data-presentor-palette]")).toBeNull();

    // 3. Filter via keyboard and execute Bookmark jump ("Mobile Checkout") with { instant: true } & transition suppression
    runtime.pressKey("Cmd+K");
    for (const ch of "mobile check") {
      runtime.pressKey(ch);
    }
    const filteredItems = runtime.paletteElement!.querySelectorAll("[data-palette-item]");
    expect(filteredItems.length).toBe(1);
    expect(filteredItems[0]!.textContent).toContain("Mobile Checkout");

    runtime.pressKey("Enter");
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStep.bookmark).toBe("Mobile Checkout");
    expect(runtime.transitionsSuppressed).toBe(true);
    expect(runtime.scenes[0]!.element.getAttribute("data-intro-beat")).toBe("enter:true");
    expect(runtime.scenes[1]!.element.getAttribute("data-step1-instant")).toBe("true");
    expect(runtime.scenes[1]!.element.getAttribute("data-step2-instant")).toBe("true");

    await flushRuntimeTasks();
    await new Promise<void>((r) => window.requestAnimationFrame(() => r()));

    // 4. Engage Session Focus on "storefront" and trigger off-script Q&A drift
    const sessionDoc = runtime.getSession("storefront")!.frameElement.contentDocument!;
    const appInput = sessionDoc.getElementById("app-input") as HTMLInputElement;
    const appKeyLog = sessionDoc.getElementById("app-key-log")!;
    appInput.focus();
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });

    runtime.getSession("storefront")!.frameElement.contentWindow!.postMessage("drift-now", "*");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.drifted).toBe(true);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/qna-drift`);

    // 5. Press Cmd+K while Session Focus holds: opens palette, highlights drifted Session, and does NOT leak typing to Target App!
    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(true);

    const storefrontResetItem = runtime.paletteElement!.querySelector<HTMLElement>(
      '[data-palette-item][data-command-kind="reset-session"][data-session-name="storefront"]',
    );
    const adminResetItem = runtime.paletteElement!.querySelector<HTMLElement>(
      '[data-palette-item][data-command-kind="reset-session"][data-session-name="admin"]',
    );
    expect(storefrontResetItem).not.toBeNull();
    expect(storefrontResetItem!.getAttribute("data-session-drifted")).toBe("true");
    expect(storefrontResetItem!.textContent?.toLowerCase()).toContain("drifted");
    expect(adminResetItem!.getAttribute("data-session-drifted")).toBe("false");

    // Filter for "reset storefront" via keyboard while Session Focus was active -> Target App receives ZERO keys!
    for (const ch of "reset storefront") {
      runtime.pressKey(ch);
    }
    expect(appKeyLog.textContent).toBe("");
    runtime.pressKey("Enter");
    await flushRuntimeTasks();

    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);

    // 6. Disengage Session via Palette while Session Focus is active
    expect(runtime.engageSession("storefront")).toBe(true);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });
    runtime.pressKey("Cmd+K");
    for (const ch of "disengage") {
      runtime.pressKey(ch);
    }
    runtime.pressKey("Enter");
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // 7. Re-engage Session Focus, open Palette, use ArrowDown/ArrowUp + click/Enter to jump to Scene "Database Architecture"
    expect(runtime.engageSession("storefront")).toBe(true);
    runtime.pressKey("Cmd+K");
    for (const ch of "scene") {
      runtime.pressKey(ch);
    }
    // ArrowDown x 2 selects the 3rd Scene ("Database Architecture")
    runtime.pressKey("ArrowDown");
    runtime.pressKey("ArrowDown");
    const selectedSceneItem = runtime.paletteElement!.querySelector<HTMLElement>(
      '[data-palette-item][data-selected="true"]',
    );
    expect(selectedSceneItem?.textContent).toContain("Database Architecture");
    runtime.pressKey("Enter");

    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.transitionsSuppressed).toBe(true);
    // Focus auto-reconciles to Stage because storefront is hidden on Scene 2
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // 8. Toggle Presenter View open and closed from the Palette
    expect(runtime.presenterViewOpen).toBe(false);
    runtime.pressKey("Cmd+K");
    for (const ch of "presenter view") {
      runtime.pressKey(ch);
    }
    runtime.pressKey("Enter");
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.presenterViewOpen).toBe(true);

    runtime.pressKey("Cmd+K");
    const closePvItem = runtime.paletteElement!.querySelector<HTMLElement>(
      '[data-palette-item][data-command-kind="presenter-view"]',
    )!;
    closePvItem.click();
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.presenterViewOpen).toBe(false);
  });

  it("edits global and stage shortcuts in the Cmd+K Settings panel, persists updates to keybindings.json, immediately updates active shortcut routing without restarting, and supports resetting defaults", async () => {
    const server = await startDemoServer();
    const configDir = await createDeckFixture({});
    const keybindingsPath = path.join(configDir, "user", "keybindings.json");

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Settings Live Update Deck",
        sessions: {
          demo: {
            url: `${server.origin}/app`,
            viewport: "1440x900",
          },
        },
        scenes: [
          { src: "01-live.html", bookmark: "Start" },
          { src: "02-middle.html", bookmark: "Middle" },
          { src: "03-end.html", bookmark: "End" },
        ],
      }),
      "01-live.html": `<presentor-session name="demo"></presentor-session>`,
      "02-middle.html": `<h1>Middle</h1>`,
      "03-end.html": `<h1>End</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, { keybindingsPath });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    // 1. Open Cmd+K -> filter "settings" -> Enter opens Settings view inside the palette
    runtime.pressKey("Cmd+K");
    for (const ch of "settings") {
      runtime.pressKey(ch);
    }
    runtime.pressKey("Enter");
    expect(runtime.paletteOpen).toBe(true);
    expect(runtime.paletteElement!.getAttribute("data-palette-view")).toBe("settings");

    // 2. Record a new global shortcut: change global.openPalette from Cmd+K -> Cmd+J via Record button
    const recordOpenPaletteBtn = runtime.paletteElement!.querySelector<HTMLButtonElement>(
      '[data-keybinding-record="openPalette"]',
    )!;
    recordOpenPaletteBtn.click();
    expect(
      runtime.paletteElement!
        .querySelector('[data-keybinding-row="openPalette"]')
        ?.getAttribute("data-recording"),
    ).toBe("true");

    runtime.pressKey("Cmd+J");
    await flushRuntimeTasks();

    // 3. Edit stage.stepForward via text input + Save button -> "PageDown, N"
    const stepForwardInput = runtime.paletteElement!.querySelector<HTMLInputElement>(
      '[data-keybinding-input="stepForward"]',
    )!;
    stepForwardInput.value = "PageDown, N";
    const saveStepForwardBtn = runtime.paletteElement!.querySelector<HTMLButtonElement>(
      '[data-keybinding-save="stepForward"]',
    )!;
    saveStepForwardBtn.click();
    await flushRuntimeTasks();

    // 4. Record global.forceStepForward -> Alt+ArrowRight
    runtime.paletteElement!
      .querySelector<HTMLButtonElement>('[data-keybinding-record="forceStepForward"]')!
      .click();
    runtime.pressKey("Alt+ArrowRight");
    await flushRuntimeTasks();

    // Close palette via Escape
    runtime.pressKey("Escape");
    expect(runtime.paletteOpen).toBe(false);

    // 5. Verify keybindings.json was persisted to disk with the updated global & stage mappings
    const savedRaw = JSON.parse(await fs.readFile(keybindingsPath, "utf8")) as {
      global: Record<string, string[]>;
      stage: Record<string, string[]>;
    };
    expect(savedRaw.global.openPalette).toEqual(["Cmd+J"]);
    expect(savedRaw.global.forceStepForward).toEqual(["Alt+ArrowRight"]);
    expect(savedRaw.stage.stepForward).toEqual(["PageDown", "N"]);

    // 6. Active shortcut routing updated IMMEDIATELY without restarting Presentor:
    // Old ArrowRight & Space no longer advance; PageDown and N DO advance!
    runtime.pressKey("ArrowRight");
    runtime.pressKey("Space");
    expect(runtime.activeSceneIndex).toBe(0);

    runtime.pressKey("PageDown");
    expect(runtime.activeSceneIndex).toBe(1);
    runtime.pressKey("N");
    expect(runtime.activeSceneIndex).toBe(2);

    // Step back to Scene 0, engage Session Focus, verify old Cmd+K & Ctrl+ArrowRight do nothing,
    // while newly bound Cmd+J toggles palette and Alt+ArrowRight force-steps!
    runtime.jumpToScene(0);
    expect(runtime.engageSession("demo")).toBe(true);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "demo" });

    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(false);
    runtime.pressKey("Ctrl+ArrowRight");
    expect(runtime.activeSceneIndex).toBe(0);

    runtime.pressKey("Cmd+J");
    expect(runtime.paletteOpen).toBe(true);
    runtime.pressKey("Cmd+J");
    expect(runtime.paletteOpen).toBe(false);

    runtime.pressKey("Alt+ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // 7. Launching a brand-new PresentorRuntime against the same keybindingsPath loads the persisted settings
    const reopened = await PresentorRuntime.open(deckDir, { keybindingsPath });
    openRuntimes.push(reopened);
    await flushRuntimeTasks();
    expect(reopened.keybindings.global.openPalette).toEqual(["Cmd+J"]);
    expect(reopened.keybindings.stage.stepForward).toEqual(["PageDown", "N"]);

    // 8. Clicking "Reset Defaults" inside Settings restores default shortcuts and persists to keybindings.json
    reopened.pressKey("Cmd+J");
    reopened.paletteElement!
      .querySelector<HTMLElement>('[data-palette-item][data-command-kind="settings"]')!
      .click();
    const resetDefaultsBtn = reopened.paletteElement!.querySelector<HTMLButtonElement>(
      "[data-settings-reset-defaults]",
    );
    expect(resetDefaultsBtn).not.toBeNull();
    resetDefaultsBtn!.click();
    await flushRuntimeTasks();

    reopened.pressKey("Escape");
    expect(reopened.keybindings.global.openPalette).toEqual(["Cmd+K"]);
    expect(reopened.keybindings.stage.stepForward).toEqual(["ArrowRight", "Space"]);
    reopened.pressKey("ArrowRight");
    expect(reopened.activeSceneIndex).toBe(1);
  });

  it("synchronizes speaker notes, current/next Step titles, elapsed timer, Bookmarks, and live Session focus/drift bidirectionally with Presenter View while keeping the audience Stage chromeless", async () => {
    const server = await startDemoServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Dual-Screen Keynote",
        sessions: {
          storefront: {
            url: `${server.origin}/products`,
            viewport: "1440x900",
          },
        },
        scenes: [
          {
            src: "01-opening.html",
            title: "Opening Thesis",
            bookmark: "Opening",
          },
          {
            src: "02-live-store.html",
            title: "Storefront Demo",
          },
          {
            src: "03-wrapup.html",
            title: "Closing Summary",
            bookmark: "Summary",
            notes: "Final call to action and Q&A prompt.",
          },
        ],
      }),
      "01-opening.html": `
        <h1>Opening Thesis</h1>
        <aside data-notes>Set the stage: why traditional slides fail live technical demos.</aside>
        <script type="module">
          export default function (scene) {
            scene.step({
              title: "Architecture Reveal",
              notes: "Explain the two-tier focus arbitration model.",
              enter() {
                scene.root.setAttribute("data-arch", "shown");
              },
              back() {
                scene.root.removeAttribute("data-arch");
              },
            });
          }
        </script>
      `,
      "02-live-store.html": `
        <presentor-session name="storefront"></presentor-session>
        <template data-notes>Click into Storefront to demonstrate live typing, then morph to mobile.</template>
        <script type="module">
          export default function (scene) {
            scene.step({
              bookmark: "Mobile Checkout",
              title: "Morph To 390x844 Mobile",
              notes: "Highlight zero-reload FLIP viewport scaling into mobile checkout.",
              enter() {
                scene.session("storefront").navigate("${server.origin}/cart");
                scene.session("storefront").setViewport("390x844");
              },
              back() {
                scene.session("storefront").navigate("${server.origin}/products");
                scene.session("storefront").setViewport("1440x900");
              },
            });
          }
        </script>
      `,
      "03-wrapup.html": `<h1>Closing Summary</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    expect(runtime.presenterViewOpen).toBe(false);
    expect(runtime.presenterView).toBeNull();

    // Open Presenter View via Cmd+K command palette
    runtime.pressKey("Cmd+K");
    for (const ch of "open presenter") {
      runtime.pressKey(ch);
    }
    runtime.pressKey("Enter");

    expect(runtime.presenterViewOpen).toBe(true);
    const pv = runtime.presenterView!;
    expect(pv).not.toBeNull();

    // Audience Stage & viewport remain 100% chromeless (Presenter View lives in its own secondary surface)
    expect(runtime.viewportElement.contains(pv.element)).toBe(false);
    expect(runtime.stageElement.contains(pv.element)).toBe(false);
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);

    // 1. Initial synchronized state: Scene 0 base step notes, current & upcoming Step titles, Bookmarks
    const notesEl = pv.element.querySelector<HTMLElement>("[data-presenter-notes]")!;
    const currentStepEl = pv.element.querySelector<HTMLElement>("[data-presenter-current-step]")!;
    const nextStepEl = pv.element.querySelector<HTMLElement>("[data-presenter-next-step]")!;
    expect(notesEl.textContent).toContain(
      "Set the stage: why traditional slides fail live technical demos.",
    );
    expect(currentStepEl.textContent).toContain("Opening Thesis");
    expect(nextStepEl.textContent).toContain("Architecture Reveal");

    const bookmarkButtons = pv.element.querySelectorAll<HTMLButtonElement>(
      "[data-presenter-bookmark]",
    );
    expect(Array.from(bookmarkButtons, (b) => b.getAttribute("data-presenter-bookmark"))).toEqual([
      "Opening",
      "Mobile Checkout",
      "Summary",
    ]);

    // 2. Presentation elapsed timer: Start -> tick -> Pause -> Reset
    vi.useFakeTimers();
    try {
      const timerDisplay = pv.element.querySelector<HTMLElement>("[data-presenter-timer-display]")!;
      const startBtn = pv.element.querySelector<HTMLButtonElement>('[data-presenter-timer="start"]')!;
      const pauseBtn = pv.element.querySelector<HTMLButtonElement>('[data-presenter-timer="pause"]')!;
      const resetBtn = pv.element.querySelector<HTMLButtonElement>('[data-presenter-timer="reset"]')!;

      expect(timerDisplay.textContent).toBe("00:00");
      startBtn.click();
      vi.advanceTimersByTime(65_000);
      expect(timerDisplay.textContent).toBe("01:05");

      pauseBtn.click();
      vi.advanceTimersByTime(30_000);
      expect(timerDisplay.textContent).toBe("01:05");

      startBtn.click();
      vi.advanceTimersByTime(10_000);
      expect(timerDisplay.textContent).toBe("01:15");

      resetBtn.click();
      expect(timerDisplay.textContent).toBe("00:00");
    } finally {
      vi.useRealTimers();
    }

    // 3. Step Forward & Step Back buttons inside Presenter View immediately drive the main Stage
    pv.element.querySelector<HTMLButtonElement>('[data-presenter-action="step-forward"]')!.click();
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeStepIndex).toBe(1);
    expect(runtime.scenes[0]!.element.getAttribute("data-arch")).toBe("shown");
    expect(notesEl.textContent).toContain("Explain the two-tier focus arbitration model.");
    expect(currentStepEl.textContent).toContain("Architecture Reveal");
    expect(nextStepEl.textContent).toContain("Storefront Demo");

    pv.element.querySelector<HTMLButtonElement>('[data-presenter-action="step-back"]')!.click();
    expect(runtime.activeStepIndex).toBe(0);
    expect(runtime.scenes[0]!.element.getAttribute("data-arch")).toBeNull();

    // 4. Clicking a Bookmark ("Mobile Checkout") in Presenter View instant-jumps the main Stage
    pv.element
      .querySelector<HTMLButtonElement>('[data-presenter-bookmark="Mobile Checkout"]')!
      .click();
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStep.bookmark).toBe("Mobile Checkout");
    expect(runtime.transitionsSuppressed).toBe(true);
    expect(notesEl.textContent).toContain(
      "Highlight zero-reload FLIP viewport scaling into mobile checkout.",
    );
    expect(currentStepEl.textContent).toContain("Morph To 390x844 Mobile");
    expect(nextStepEl.textContent).toContain("Closing Summary");

    await flushRuntimeTasks();

    // 5. Engaging Session Focus & Q&A drift on Stage reflects live in Presenter View;
    // Disengage Session & Reset Session buttons in Presenter View immediately update the main Stage!
    expect(runtime.engageSession("storefront")).toBe(true);
    const focusStatusEl = pv.element.querySelector<HTMLElement>("[data-presenter-focus-status]")!;
    let sessionCard = pv.element.querySelector<HTMLElement>(
      '[data-presenter-session="storefront"]',
    )!;
    expect(focusStatusEl.textContent).toContain("storefront");
    expect(sessionCard.getAttribute("data-focused")).toBe("true");
    expect(sessionCard.getAttribute("data-drifted")).toBe("false");

    // Click Disengage Session inside Presenter View -> restores Stage Focus on main Stage!
    pv.element
      .querySelector<HTMLButtonElement>('[data-presenter-action="disengage-session"]')!
      .click();
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    sessionCard = pv.element.querySelector<HTMLElement>('[data-presenter-session="storefront"]')!;
    expect(sessionCard.getAttribute("data-focused")).toBe("false");

    // Trigger off-script Q&A drift inside storefront -> Presenter View immediately highlights drift!
    runtime.getSession("storefront")!.frameElement.contentWindow!.postMessage("drift-now", "*");
    await flushRuntimeTasks();
    sessionCard = pv.element.querySelector<HTMLElement>('[data-presenter-session="storefront"]')!;
    expect(sessionCard.getAttribute("data-drifted")).toBe("true");
    expect(sessionCard.textContent?.toLowerCase()).toContain("drifted");

    // Click Reset Session inside Presenter View -> snaps storefront back to /cart and clears drift!
    pv.element
      .querySelector<HTMLButtonElement>('[data-presenter-reset-session="storefront"]')!
      .click();
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    sessionCard = pv.element.querySelector<HTMLElement>('[data-presenter-session="storefront"]')!;
    expect(sessionCard.getAttribute("data-drifted")).toBe("false");

    // Audience Stage remained chromeless throughout all Presenter View operations
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);
  });

  it("maintains identical keybinding precedence (DEFAULT_KEYBINDINGS -> user keybindings.json -> per-Deck deck.json) immediately after Cmd+K Settings edits and across restarts", async () => {
    const configDir = await createDeckFixture({});
    const keybindingsPath = path.join(configDir, "user", "keybindings.json");

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Precedence Consistency Deck",
        keybindings: {
          stage: {
            stepForward: "F8",
          },
        },
        scenes: ["01-one.html", "02-two.html", "03-three.html"],
      }),
      "01-one.html": `<h1>One</h1>`,
      "02-two.html": `<h1>Two</h1>`,
      "03-three.html": `<h1>Three</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, { keybindingsPath });
    openRuntimes.push(runtime);

    // Edit user keybindings.json via Cmd+K Settings:
    // 1) global.openPalette -> Cmd+J (not overridden by deck.json)
    // 2) stage.stepForward -> PageDown (IS overridden by deck.json's per-Deck F8)
    runtime.pressKey("Cmd+K");
    runtime.paletteElement!
      .querySelector<HTMLElement>('[data-palette-item][data-command-kind="settings"]')!
      .click();

    const openPaletteInput = runtime.paletteElement!.querySelector<HTMLInputElement>(
      '[data-keybinding-input="openPalette"]',
    )!;
    openPaletteInput.value = "Cmd+J";
    runtime.paletteElement!
      .querySelector<HTMLButtonElement>('[data-keybinding-save="openPalette"]')!
      .click();
    await flushRuntimeTasks();

    const stepForwardInput = runtime.paletteElement!.querySelector<HTMLInputElement>(
      '[data-keybinding-input="stepForward"]',
    )!;
    stepForwardInput.value = "PageDown";
    runtime.paletteElement!
      .querySelector<HTMLButtonElement>('[data-keybinding-save="stepForward"]')!
      .click();
    await flushRuntimeTasks();

    runtime.pressKey("Escape");

    // Persisted user keybindings.json contains both user preferences
    const persisted = JSON.parse(await fs.readFile(keybindingsPath, "utf8")) as {
      global: Record<string, string[]>;
      stage: Record<string, string[]>;
    };
    expect(persisted.global.openPalette).toEqual(["Cmd+J"]);
    expect(persisted.stage.stepForward).toEqual(["PageDown"]);

    // Live runtime precedence matches cold restart: Cmd+J works, and per-Deck F8 still overrides user PageDown!
    expect(runtime.keybindings.global.openPalette).toEqual(["Cmd+J"]);
    expect(runtime.keybindings.stage.stepForward).toEqual(["F8"]);
    runtime.pressKey("PageDown");
    expect(runtime.activeSceneIndex).toBe(0);
    runtime.pressKey("F8");
    expect(runtime.activeSceneIndex).toBe(1);

    const reopened = await PresentorRuntime.open(deckDir, { keybindingsPath });
    openRuntimes.push(reopened);
    expect(reopened.keybindings).toEqual(runtime.keybindings);
  });

  it("tracks Session health status (healthy & healthError) on MountedSessionSummary and Presenter View across frame load failures, Preflight failures, and Reset Session recovery", async () => {
    const healthyServer = await startDemoServer();

    // Create a server we can close first so initial dev load fails, then restart on the same port to recover
    const toggleHolder: { allowConnections: boolean } = { allowConnections: false };
    const recoverableServer = http.createServer((req, res) => {
      if (!toggleHolder.allowConnections) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body><h1>Recovered App</h1></body></html>");
    });
    await new Promise<void>((resolve) => recoverableServer.listen(0, "127.0.0.1", () => resolve()));
    openServers.push(recoverableServer);
    const recoverablePort = (recoverableServer.address() as AddressInfo).port;

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Session Health Deck",
        preflight: {
          timeoutMs: 250,
          intervalMs: 30,
        },
        sessions: {
          storefront: `${healthyServer.origin}/products`,
          flaky: `http://127.0.0.1:${recoverablePort}/dashboard`,
        },
        scenes: ["01-live.html"],
      }),
      "01-live.html": `
        <presentor-session name="storefront"></presentor-session>
        <presentor-session name="flaky"></presentor-session>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, { mode: "dev" });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    const pv = runtime.openPresenterView()!;
    expect(pv).not.toBeNull();

    // Storefront loaded cleanly -> healthy: true & "Healthy" badge in Presenter View
    expect(runtime.getSession("storefront")!.healthy).toBe(true);
    expect(runtime.getSession("storefront")!.healthError).toBeUndefined();
    const storefrontCard = pv.element.querySelector<HTMLElement>(
      '[data-presenter-session="storefront"]',
    )!;
    expect(storefrontCard.getAttribute("data-healthy")).toBe("true");
    expect(
      storefrontCard.querySelector('[data-presenter-session-health="storefront"]')?.textContent,
    ).toBe("Healthy");

    // Flaky failed initial frame load (socket destroyed) AND/OR manual Preflight failure -> healthy: false & "Unhealthy" badge
    await runtime.runPreflight();
    await flushRuntimeTasks();

    expect(runtime.getSession("flaky")!.healthy).toBe(false);
    expect(runtime.getSession("flaky")!.healthError).toBeTruthy();
    let flakyCard = pv.element.querySelector<HTMLElement>('[data-presenter-session="flaky"]')!;
    expect(flakyCard.getAttribute("data-healthy")).toBe("false");
    expect(
      flakyCard.querySelector('[data-presenter-session-health="flaky"]')?.textContent,
    ).toBe("Unhealthy");

    // Bring flaky server back online and click Reset Session in Presenter View -> clears healthError and restores Healthy!
    toggleHolder.allowConnections = true;
    pv.element.querySelector<HTMLButtonElement>('[data-presenter-reset-session="flaky"]')!.click();
    await flushRuntimeTasks();

    expect(runtime.getSession("flaky")!.healthy).toBe(true);
    expect(runtime.getSession("flaky")!.healthError).toBeUndefined();
    flakyCard = pv.element.querySelector<HTMLElement>('[data-presenter-session="flaky"]')!;
    expect(flakyCard.getAttribute("data-healthy")).toBe("true");
    expect(
      flakyCard.querySelector('[data-presenter-session-health="flaky"]')?.textContent,
    ).toBe("Healthy");
  });
});

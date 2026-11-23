import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PresentorRuntime } from "../src/index.js";

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];
const openServers: http.Server[] = [];

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-focus-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return dir;
}

async function startInteractiveTargetServer(): Promise<{
  readonly origin: string;
}> {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body>
    <main data-route="${reqUrl.pathname}">
      <input id="search-box" type="text" value="" />
      <div id="key-log"></div>
    </main>
    <script>
      const logEl = document.getElementById("key-log");
      window.addEventListener("keydown", (event) => {
        const mods = [];
        if (event.metaKey) mods.push("Cmd");
        if (event.ctrlKey) mods.push("Ctrl");
        if (event.altKey) mods.push("Alt");
        if (event.shiftKey) mods.push("Shift");
        const keyLabel = event.key === " " ? "Space" : event.key;
        const entry = [...mods, keyLabel].join("+");
        logEl.textContent = logEl.textContent ? logEl.textContent + "|" + entry : entry;
      });
    </script>
  </body>
</html>`);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  openServers.push(server);
  const address = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${address.port}`,
  };
}

async function waitForHappyDomTasks(): Promise<void> {
  const maybeHappyDom = (
    window as unknown as { happyDOM?: { waitUntilComplete(): Promise<void> } }
  ).happyDOM;
  if (maybeHappyDom) {
    await maybeHappyDom.waitUntilComplete();
  }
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

describe("PresentorRuntime — Two-tier keyboard focus arbitration & keybindings.json", () => {
  it("defaults to Stage Focus on launch and Scene entry, engages Session Focus with a subtle Stage edge cue when a visible Session is clicked/focused, rejects hidden background Sessions, and disengages when clicking outside onto the Stage", async () => {
    const server = await startInteractiveTargetServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Focus Arbitration Deck",
        sessions: {
          storefront: {
            url: `${server.origin}/store`,
            viewport: "1440x900",
          },
          admin: {
            url: `${server.origin}/admin`,
            viewport: "1440x900",
          },
        },
        scenes: [
          "01-opening.html",
          "02-storefront.html",
          "03-narrative.html",
        ],
      }),
      "01-opening.html": `<h1>Opening Narrative (Both Sessions Hidden)</h1>`,
      "02-storefront.html": `
        <style>
          .split {
            display: grid;
            grid-template-columns: 1fr 960px;
            width: 100%;
            height: 100%;
          }
          presentor-session {
            width: 960px;
            height: 600px;
          }
        </style>
        <div class="split">
          <div id="narrative-copy"><h2>Live Storefront</h2></div>
          <presentor-session name="storefront"></presentor-session>
        </div>
      `,
      "03-narrative.html": `<h1>Architecture Summary</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    // 1. Stage Focus is active by default on launch, with no toolbar chrome and focus cue inactive
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    expect(runtime.stageElement.getAttribute("data-session-focused")).toBe("false");
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);
    const focusCueEl = runtime.stageElement.querySelector<HTMLElement>("[data-presentor-focus-cue]");
    expect(focusCueEl).not.toBeNull();
    expect(window.getComputedStyle(focusCueEl!).opacity).toBe("0");

    // 2. Attempting to focus a hidden background Session on Scene 0 is rejected
    expect(runtime.engageSession("storefront")).toBe(false);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    runtime.getSession("storefront")!.hostElement.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true }),
    );
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // 3. Advancing to Scene 1 (where storefront is visible) keeps Stage Focus by default on Scene entry
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.getSession("storefront")!.visible).toBe(true);
    expect(runtime.getSession("admin")!.visible).toBe(false);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    expect(runtime.stageElement.getAttribute("data-session-focused")).toBe("false");

    // 4. Attempting to focus off-screen "admin" Session while on Scene 1 is still rejected
    expect(runtime.engageSession("admin")).toBe(false);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // 5. Clicking inside the visible "storefront" Session activates Session Focus and reveals the subtle Stage edge cue
    runtime.getSession("storefront")!.hostElement.dispatchEvent(
      new window.MouseEvent("pointerdown", { bubbles: true }),
    );
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });
    expect(runtime.stageElement.getAttribute("data-session-focused")).toBe("true");
    expect(runtime.stageElement.getAttribute("data-focused-session")).toBe("storefront");
    expect(window.getComputedStyle(focusCueEl!).opacity).toBe("1");
    expect(window.getComputedStyle(focusCueEl!).pointerEvents).toBe("none");
    expect(focusCueEl!.textContent).toBe("");

    // 6. Clicking outside the Session onto the Stage disengages Session Focus and restores Stage Focus
    const narrativeCopy = runtime.scenes[1]!.element.querySelector("#narrative-copy")!;
    narrativeCopy.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    expect(runtime.stageElement.getAttribute("data-session-focused")).toBe("false");
    expect(runtime.stageElement.getAttribute("data-focused-session")).toBeNull();
    expect(window.getComputedStyle(focusCueEl!).opacity).toBe("0");

    // 7. Focusing the visible Session frame (as happens when focusing an <input> inside the Session) engages Session Focus
    runtime.getSession("storefront")!.frameElement.focus();
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });
    expect(runtime.getSession("storefront")!.focused).toBe(true);

    // 8. Jumping to Scene 2 (where storefront is hidden) automatically reconciles back to Stage Focus
    expect(runtime.jumpToScene(2)).toBe(true);
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.getSession("storefront")!.visible).toBe(false);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    expect(runtime.stageElement.getAttribute("data-session-focused")).toBe("false");
  });

  it("yields typing, Space, Arrow keys, Undo, and Bookmark shortcuts strictly to the Target App during Session Focus while executing global overrides and auto-restoring Stage Focus on Scene exit", async () => {
    const server = await startInteractiveTargetServer();
    // Align test window origin so same-origin iframe key delivery can also be observed directly
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL(
      `${server.origin}/stage-host`,
    );

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Two-Tier Key Routing Deck",
        sessions: {
          storefront: {
            url: `${server.origin}/checkout`,
            viewport: "1440x900",
          },
        },
        scenes: [
          { src: "01-intro.html", bookmark: "Opening" },
          { src: "02-live-store.html", bookmark: "Store" },
          { src: "03-architecture.html", bookmark: "Architecture" },
        ],
      }),
      "01-intro.html": `<h1>Intro</h1>`,
      "02-live-store.html": `
        <presentor-session name="storefront"></presentor-session>
        <script type="module">
          export default function (scene) {
            scene.step({
              bookmark: "Cart Promo",
              enter() {
                scene.root.setAttribute("data-step", "promo");
              },
              back() {
                scene.root.removeAttribute("data-step");
              },
            });
          }
        </script>
      `,
      "03-architecture.html": `<h1>Pure HTML Architecture</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    // Advance from Scene 0 -> Scene 1 ("Store", beat 1) under Stage Focus
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStepIndex).toBe(1);
    expect(runtime.canUndo).toBe(true);

    // Engage Session Focus by focusing the <input> inside the visible Target App
    const sessionDoc = runtime.getSession("storefront")!.frameElement.contentDocument!;
    const searchInput = sessionDoc.getElementById("search-box") as HTMLInputElement;
    const keyLog = sessionDoc.getElementById("key-log")!;
    searchInput.focus();
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });

    // Send standard typing, macOS text-editing shortcuts, and all Stage-tier bindings:
    // NONE of these may advance, rewind, undo, or bookmark-jump the Deck!
    runtime.pressKey("h");
    runtime.pressKey("i");
    runtime.pressKey("Space");
    runtime.pressKey("ArrowLeft");
    runtime.pressKey("ArrowRight");
    runtime.pressKey("Cmd+ArrowLeft");
    runtime.pressKey("Z");
    runtime.pressKey("Shift+ArrowRight");
    runtime.pressKey("Shift+ArrowLeft");

    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStepIndex).toBe(1);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });
    expect(keyLog.textContent).toBe(
      "h|i|Space|ArrowLeft|ArrowRight|Cmd+ArrowLeft|z|Shift+ArrowRight|Shift+ArrowLeft",
    );

    // Global Cmd+K toggles paletteOpen even while Session Focus holds, without leaking to Target App
    expect(runtime.paletteOpen).toBe(false);
    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(true);
    expect(runtime.stageElement.getAttribute("data-palette-open")).toBe("true");
    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.stageElement.getAttribute("data-palette-open")).toBe("false");
    expect(keyLog.textContent).not.toContain("Cmd+k");
    expect(keyLog.textContent).not.toContain("Cmd+K");

    // Global Ctrl+ArrowRight force-steps to intra-Scene Step 1 ("Cart Promo", beat 2);
    // storefront is STILL visible on Scene 1, so Session Focus stays engaged!
    runtime.pressKey("Ctrl+ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStepIndex).toBe(2);
    expect(runtime.scenes[1]!.element.getAttribute("data-step")).toBe("promo");
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });
    expect(keyLog.textContent).not.toContain("Ctrl+ArrowRight");

    // Global Ctrl+ArrowLeft force-steps back to beat 1 while keeping Session Focus on visible storefront
    runtime.pressKey("Ctrl+ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStepIndex).toBe(1);
    expect(runtime.scenes[1]!.element.getAttribute("data-step")).toBeNull();
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "storefront" });

    // Force-step forward twice (beat 1 -> beat 2 -> beat 3 Scene 2 "Architecture" where storefront is hidden):
    // Focus automatically returns to Stage Focus!
    runtime.pressKey("Ctrl+ArrowRight");
    runtime.pressKey("Ctrl+ArrowRight");
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeStepIndex).toBe(3);
    expect(runtime.getSession("storefront")!.visible).toBe(false);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // Because Stage Focus was automatically restored, plain ArrowLeft now immediately steps back!
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStepIndex).toBe(2);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // Re-engage Session Focus, verify ArrowLeft is blocked again, then press Cmd+Escape to disengage!
    expect(runtime.engageSession("storefront")).toBe(true);
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeStepIndex).toBe(2);

    runtime.pressKey("Cmd+Escape");
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    expect(runtime.stageElement.getAttribute("data-session-focused")).toBe("false");

    // Stage-tier bindings drive the Deck again immediately after Cmd+Escape
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeStepIndex).toBe(1);
  });

  it("loads custom global and stage bindings from user keybindings.json and merges per-Deck overrides from deck.json", async () => {
    const server = await startInteractiveTargetServer();
    const configDir = await createDeckFixture({
      "keybindings.json": JSON.stringify({
        global: {
          disengageSession: "Ctrl+Escape",
          forceStepForward: "Alt+ArrowRight",
          forceStepBack: "Alt+ArrowLeft",
          openPalette: "Cmd+P",
        },
        stage: {
          stepForward: ["PageDown", "N"],
          stepBack: "PageUp",
          undo: "U",
          nextBookmark: "Alt+ArrowDown",
          prevBookmark: "Alt+ArrowUp",
        },
      }),
    });

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Custom Keybindings Deck",
        keybindings: {
          global: {
            forceStepForward: "Ctrl+PageDown",
          },
          stage: {
            stepForward: "F8",
          },
        },
        sessions: {
          app: {
            url: `${server.origin}/app`,
            viewport: "1440x900",
          },
        },
        scenes: [
          { src: "01-one.html", bookmark: "Start" },
          { src: "02-two.html", bookmark: "Live" },
          { src: "03-three.html", bookmark: "End" },
        ],
      }),
      "01-one.html": `<h1>One</h1>`,
      "02-two.html": `<presentor-session name="app"></presentor-session>`,
      "03-three.html": `<h1>Three</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      keybindingsPath: path.join(configDir, "keybindings.json"),
    });
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    // Replaced defaults (ArrowRight, Space) and overridden user binding (PageDown) do NOT advance
    runtime.pressKey("ArrowRight");
    runtime.pressKey("Space");
    runtime.pressKey("PageDown");
    expect(runtime.activeSceneIndex).toBe(0);

    // Per-Deck override (F8) advances 0 -> 1
    runtime.pressKey("F8");
    expect(runtime.activeSceneIndex).toBe(1);

    // User keybindings.json bindings not overridden by deck.json (PageUp, U, Alt+ArrowDown, Alt+ArrowUp) work
    runtime.pressKey("PageUp");
    expect(runtime.activeSceneIndex).toBe(0);

    runtime.pressKey("U");
    expect(runtime.activeSceneIndex).toBe(1);

    runtime.pressKey("Alt+ArrowDown");
    expect(runtime.activeSceneIndex).toBe(2);

    runtime.pressKey("Alt+ArrowUp");
    expect(runtime.activeSceneIndex).toBe(1);

    // Engage Session Focus on Scene 1
    expect(runtime.engageSession("app")).toBe(true);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "app" });

    // Per-Deck stage override F8 is yielded while Session Focus holds
    runtime.pressKey("F8");
    expect(runtime.activeSceneIndex).toBe(1);

    // Default Cmd+Escape is replaced by user's Ctrl+Escape; Cmd+K is replaced by user's Cmd+P
    runtime.pressKey("Cmd+Escape");
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "app" });

    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(false);
    runtime.pressKey("Cmd+P");
    expect(runtime.paletteOpen).toBe(true);

    // Default Ctrl+ArrowRight and overridden user Alt+ArrowRight do NOT force-step; per-Deck Ctrl+PageDown DOES!
    runtime.pressKey("Ctrl+ArrowRight");
    runtime.pressKey("Alt+ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);

    runtime.pressKey("Ctrl+PageDown");
    expect(runtime.activeSceneIndex).toBe(2);
    // Scene 2 hides "app", so focus auto-reconciles to Stage
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    // Step back via PageUp to Scene 1, engage Session, and disengage via user's Ctrl+Escape + Alt+ArrowLeft
    runtime.pressKey("PageUp");
    expect(runtime.engageSession("app")).toBe(true);
    runtime.pressKey("Alt+ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    runtime.pressKey("F8");
    expect(runtime.engageSession("app")).toBe(true);
    runtime.pressKey("Ctrl+Escape");
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
  });

  it("discovers user keybindings.json from default user config dir (XDG_CONFIG_HOME) and auto-restores Stage Focus when a Bookmark jump or intra-Scene Step hides the focused Session", async () => {
    const server = await startInteractiveTargetServer();
    const xdgDir = await createDeckFixture({
      "presentor/keybindings.json": JSON.stringify({
        stage: {
          stepForward: "Enter",
        },
      }),
    });

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        sessions: {
          live: { url: `${server.origin}/live`, viewport: "1440x900" },
        },
        scenes: [
          { src: "01-live.html", bookmark: "LiveScene" },
          { src: "02-outro.html", bookmark: "OutroScene" },
        ],
      }),
      "01-live.html": `
        <presentor-session id="slot" name="live"></presentor-session>
        <script type="module">
          export default function (scene) {
            const slot = scene.querySelector("#slot");
            scene.step({
              enter() {
                slot.style.display = "none";
              },
              back() {
                slot.style.display = "";
              },
            });
          }
        </script>
      `,
      "02-outro.html": `<h1>Outro</h1>`,
    });

    const prevXdg = process.env.XDG_CONFIG_HOME;
    const prevOverride = process.env.PRESENTOR_KEYBINDINGS_PATH;
    process.env.XDG_CONFIG_HOME = xdgDir;
    delete process.env.PRESENTOR_KEYBINDINGS_PATH;

    try {
      const runtime = await PresentorRuntime.open(deckDir);
      openRuntimes.push(runtime);
      await waitForHappyDomTasks();

      // Default XDG_CONFIG_HOME/presentor/keybindings.json bound stepForward to Enter
      expect(runtime.engageSession("live")).toBe(true);
      expect(runtime.focus).toEqual({ owner: "session", sessionName: "live" });

      // Jumping to Bookmark "OutroScene" (where "live" is hidden) auto-restores Stage Focus
      expect(runtime.jumpToBookmark("OutroScene")).toBe(true);
      expect(runtime.activeSceneIndex).toBe(1);
      expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

      // Jump back to "LiveScene", engage "live", then force-step into Step 1 which sets display:none on the slot
      expect(runtime.jumpToBookmark("LiveScene")).toBe(true);
      expect(runtime.engageSession("live")).toBe(true);
      runtime.pressKey("Ctrl+ArrowRight");
      expect(runtime.activeSceneIndex).toBe(0);
      expect(runtime.activeStepIndex).toBe(1);
      expect(runtime.getSession("live")!.visible).toBe(false);
      expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

      // Step back so slot is visible, then advance with XDG-configured Enter under Stage Focus
      runtime.pressKey("ArrowLeft");
      expect(runtime.activeStepIndex).toBe(0);
      runtime.pressKey("Enter");
      expect(runtime.activeStepIndex).toBe(1);
    } finally {
      if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = prevXdg;
      if (prevOverride === undefined) delete process.env.PRESENTOR_KEYBINDINGS_PATH;
      else process.env.PRESENTOR_KEYBINDINGS_PATH = prevOverride;
    }
  });
});

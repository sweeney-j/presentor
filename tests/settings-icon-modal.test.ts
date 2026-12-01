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

async function startDemoServer(): Promise<{ readonly origin: string }> {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.headers["x-presentor-preflight"] === "1") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body>
    <main data-route="${reqUrl.pathname}">
      <input id="app-input" type="text" value="" />
      <div id="app-key-log"></div>
    </main>
    <script>
      const keyLog = document.getElementById("app-key-log");
      window.addEventListener("keydown", (e) => {
        keyLog.textContent = (keyLog.textContent ? keyLog.textContent + "|" : "") + e.key;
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
  return { origin: `http://127.0.0.1:${port}` };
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-settings-modal-"));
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

describe("PresentorRuntime — Top-right Settings icon & standalone Keybinding Settings modal", () => {
  it("renders the Settings gear icon button in the right header slot, disabled during Preflight and enabled once Stage mounts", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Settings Gate Deck",
        preflight: {
          script: "node ./check.mjs",
        },
        scenes: ["01-intro.html"],
      }),
      "check.mjs": `
        import fs from "node:fs";
        if (!fs.existsSync("./ready.flag")) {
          process.stderr.write("Missing ready.flag\\n");
          process.exit(1);
        }
      `,
      "01-intro.html": `<h1>Welcome</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
    });
    openRuntimes.push(runtime);

    expect(runtime.stageLocked).toBe(true);
    const settingsSlot = runtime.headerBarElement.querySelector(
      "[data-presentor-header-settings-slot]",
    );
    const settingsBtn = runtime.headerBarElement.querySelector<HTMLButtonElement>(
      "[data-presentor-header-settings]",
    );
    expect(settingsSlot).not.toBeNull();
    expect(settingsBtn).not.toBeNull();
    expect(settingsSlot!.contains(settingsBtn)).toBe(true);
    expect(settingsBtn!.disabled).toBe(true);
    expect(settingsBtn!.getAttribute("aria-disabled")).toBe("true");

    // Clicking disabled Settings button while Preflight locks the Stage does nothing
    settingsBtn!.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.settingsElement).toBeNull();

    // Fix Preflight and retry -> Stage mounts and Settings button becomes enabled
    await fs.writeFile(path.join(deckDir, "ready.flag"), "ok", "utf8");
    await runtime.retryPreflight();

    expect(runtime.stageLocked).toBe(false);
    expect(settingsBtn!.disabled).toBe(false);
    expect(settingsBtn!.getAttribute("aria-disabled")).toBe("false");
  });

  it("opens standalone Keybinding Settings modal via the gear icon (with × close and without ← Commands), toggles on second click, closes via × / Escape / backdrop, and preserves Cmd+K → Keybinding Settings", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Standalone Settings Modal Deck",
        scenes: ["01-intro.html", "02-next.html"],
      }),
      "01-intro.html": `<h1>One</h1>`,
      "02-next.html": `<h1>Two</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
    });
    openRuntimes.push(runtime);

    const settingsBtn = runtime.settingsButtonElement;
    expect(settingsBtn.disabled).toBe(false);
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.paletteOpen).toBe(false);

    // 1. Click gear icon -> opens standalone Keybinding Settings modal (NOT Command Palette)
    settingsBtn.click();
    expect(runtime.settingsOpen).toBe(true);
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.paletteElement).toBeNull();
    expect(runtime.settingsElement).not.toBeNull();
    expect(settingsBtn.getAttribute("data-active")).toBe("true");
    expect(settingsBtn.getAttribute("aria-expanded")).toBe("true");

    // Standalone modal displays × close & Reset Defaults, without ← Commands
    expect(runtime.settingsElement!.querySelector("[data-palette-back]")).toBeNull();
    expect(runtime.settingsElement!.querySelector("[data-settings-close]")).not.toBeNull();
    expect(runtime.settingsElement!.querySelector("[data-settings-close]")!.textContent).toBe("×");
    expect(runtime.settingsElement!.querySelector("[data-settings-reset-defaults]")).not.toBeNull();
    // Stage itself stays chromeless
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);

    // 2. Second click on gear icon toggles standalone Settings closed
    settingsBtn.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.settingsElement).toBeNull();
    expect(settingsBtn.getAttribute("data-active")).toBe("false");
    expect(settingsBtn.getAttribute("aria-expanded")).toBe("false");

    // 3. Re-open and close via × button
    settingsBtn.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.settingsElement!.querySelector<HTMLButtonElement>("[data-settings-close]")!.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.settingsElement).toBeNull();

    // 4. Re-open and close via Escape
    settingsBtn.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.pressKey("Escape");
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.settingsElement).toBeNull();

    // 5. Re-open and close via backdrop click (clicking inside dialog does NOT close)
    settingsBtn.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.settingsElement!.querySelector<HTMLElement>("[data-presentor-palette-dialog]")!.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.settingsElement!.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.settingsElement).toBeNull();

    // 6. Cmd+K -> Keybinding Settings still works inside Command Palette with ← Commands (and no ×)
    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(true);
    expect(runtime.settingsOpen).toBe(false);
    runtime.paletteElement!
      .querySelector<HTMLElement>('[data-palette-item][data-command-kind="settings"]')!
      .click();
    expect(runtime.paletteOpen).toBe(true);
    expect(runtime.paletteElement!.getAttribute("data-palette-view")).toBe("settings");
    expect(runtime.paletteElement!.querySelector("[data-palette-back]")).not.toBeNull();
    expect(runtime.paletteElement!.querySelector("[data-settings-close]")).toBeNull();

    // ← Commands navigates back to commands list
    runtime.paletteElement!.querySelector<HTMLButtonElement>("[data-palette-back]")!.click();
    expect(runtime.paletteElement!.getAttribute("data-palette-view")).toBe("commands");

    // Clicking the gear icon while Command Palette is open switches to standalone Settings
    settingsBtn.click();
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.settingsOpen).toBe(true);
    expect(runtime.settingsElement!.querySelector("[data-settings-close]")).not.toBeNull();
    expect(runtime.settingsElement!.querySelector("[data-palette-back]")).toBeNull();

    // Pressing Cmd+K while standalone Settings is open closes it
    runtime.pressKey("Cmd+K");
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.paletteOpen).toBe(false);
  });

  it("edits bindings via Record and manual input in standalone Settings, persists to keybindings.json, updates live shortcut routing, and resets defaults", async () => {
    const server = await startDemoServer();
    const configDir = await createDeckFixture({});
    const keybindingsPath = path.join(configDir, "user", "keybindings.json");

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Standalone Settings Persistence Deck",
        sessions: {
          demo: { url: `${server.origin}/app`, viewport: "1440x900" },
        },
        scenes: ["01-one.html", "02-two.html", "03-three.html"],
      }),
      "01-one.html": `<presentor-session name="demo"></presentor-session>`,
      "02-two.html": `<h1>Two</h1>`,
      "03-three.html": `<h1>Three</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
      keybindingsPath,
    });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    // Open standalone Settings via gear icon
    runtime.settingsButtonElement.click();
    expect(runtime.settingsOpen).toBe(true);

    // Pressing Escape while Record is active cancels recording without closing the modal
    runtime.settingsElement!
      .querySelector<HTMLButtonElement>('[data-keybinding-record="forceStepForward"]')!
      .click();
    expect(
      runtime.settingsElement!
        .querySelector('[data-keybinding-row="forceStepForward"]')
        ?.getAttribute("data-recording"),
    ).toBe("true");

    runtime.pressKey("Escape");
    expect(runtime.settingsOpen).toBe(true);
    expect(
      runtime.settingsElement!
        .querySelector('[data-keybinding-row="forceStepForward"]')
        ?.getAttribute("data-recording"),
    ).toBe("false");

    // Record global.forceStepForward -> Alt+ArrowRight
    runtime.settingsElement!
      .querySelector<HTMLButtonElement>('[data-keybinding-record="forceStepForward"]')!
      .click();
    runtime.pressKey("Alt+ArrowRight");
    await vi.waitFor(() => {
      expect(runtime.keybindings.global.forceStepForward).toEqual(["Alt+ArrowRight"]);
    });

    // Edit stage.stepForward via manual input + Save -> "PageDown"
    const sfInput = runtime.settingsElement!.querySelector<HTMLInputElement>(
      '[data-keybinding-input="stepForward"]',
    )!;
    sfInput.value = "PageDown";
    runtime.settingsElement!
      .querySelector<HTMLButtonElement>('[data-keybinding-save="stepForward"]')!
      .click();
    await vi.waitFor(() => {
      expect(runtime.keybindings.stage.stepForward).toEqual(["PageDown"]);
    });

    // Close via × button
    runtime.settingsElement!.querySelector<HTMLButtonElement>("[data-settings-close]")!.click();
    expect(runtime.settingsOpen).toBe(false);

    // Verify keybindings.json persisted
    const persisted = JSON.parse(await fs.readFile(keybindingsPath, "utf8")) as {
      global: Record<string, string[]>;
      stage: Record<string, string[]>;
    };
    expect(persisted.global.forceStepForward).toEqual(["Alt+ArrowRight"]);
    expect(persisted.stage.stepForward).toEqual(["PageDown"]);

    // Verify live stage & global routing updated immediately without restart
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(0);
    runtime.pressKey("PageDown");
    expect(runtime.activeSceneIndex).toBe(1);

    runtime.jumpToScene(0);
    expect(runtime.engageSession("demo")).toBe(true);
    runtime.pressKey("Ctrl+ArrowRight");
    expect(runtime.activeSceneIndex).toBe(0);
    runtime.pressKey("Alt+ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);

    // Re-open standalone Settings via gear icon and click Reset Defaults
    runtime.settingsButtonElement.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.settingsElement!
      .querySelector<HTMLButtonElement>("[data-settings-reset-defaults]")!
      .click();
    await vi.waitFor(() => {
      expect(runtime.keybindings.global.forceStepForward).toEqual(["Ctrl+ArrowRight"]);
    });

    runtime.pressKey("Escape");
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.keybindings.global.forceStepForward).toEqual(["Ctrl+ArrowRight"]);
    expect(runtime.keybindings.stage.stepForward).toEqual(["ArrowRight", "Space"]);
    runtime.jumpToScene(0);
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
  });

  it("pauses Session Focus while standalone Settings is open and restores prior Session Focus or Stage Focus upon closing", async () => {
    const server = await startDemoServer();
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL(
      `${server.origin}/stage-host`,
    );
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Settings Focus Restoration Deck",
        sessions: {
          demo: { url: `${server.origin}/app`, viewport: "1440x900" },
        },
        scenes: ["01-live.html", "02-next.html"],
      }),
      "01-live.html": `<presentor-session name="demo"></presentor-session>`,
      "02-next.html": `<h1>Next Scene</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
    });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    const doc = runtime.viewportElement.ownerDocument;
    const sessionSummary = runtime.getSession("demo")!;
    const sessionDoc = sessionSummary.frameElement.contentDocument!;
    const appInput = sessionDoc.getElementById("app-input") as HTMLInputElement;
    const appKeyLog = sessionDoc.getElementById("app-key-log")!;

    // 1. Engage Session Focus
    appInput.focus();
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "demo" });

    // 2. Open standalone Settings via gear icon -> pauses Session Focus (moves activeElement to dialog, blocks keys from Target App & Stage)
    runtime.settingsButtonElement.click();
    expect(runtime.settingsOpen).toBe(true);
    expect(runtime.settingsElement!.contains(doc.activeElement)).toBe(true);
    runtime.pressKey("a");
    runtime.pressKey("ArrowRight");
    expect(appKeyLog.textContent).toBe("");
    expect(runtime.activeSceneIndex).toBe(0);

    // 3. Close via × -> restores Session Focus to demo!
    runtime.settingsElement!.querySelector<HTMLButtonElement>("[data-settings-close]")!.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "demo" });
    expect(doc.activeElement).toBe(sessionSummary.frameElement);
    // Stage-tier ArrowRight still yields to restored Session Focus
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(0);

    // 4. Open via gear icon and close via second gear click -> still restores Session Focus!
    runtime.settingsButtonElement.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.settingsButtonElement.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "demo" });
    expect(doc.activeElement).toBe(sessionSummary.frameElement);

    // 5. Open via gear icon and close via Escape / backdrop -> restores Session Focus!
    runtime.settingsButtonElement.click();
    runtime.pressKey("Escape");
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "demo" });
    expect(doc.activeElement).toBe(sessionSummary.frameElement);

    runtime.settingsButtonElement.click();
    runtime.settingsElement!.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "demo" });
    expect(doc.activeElement).toBe(sessionSummary.frameElement);

    // 6. Disengage to Stage Focus, open standalone Settings, close it -> restores Stage Focus!
    runtime.pressKey("Cmd+Escape");
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    runtime.settingsButtonElement.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(0);

    runtime.settingsElement!.querySelector<HTMLButtonElement>("[data-settings-close]")!.click();
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });
    expect(doc.activeElement).toBe(runtime.stageElement);
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);

    // 7. Pressing a non-palette global chord (Ctrl+ArrowLeft) while standalone Settings is open dismisses Settings and executes it
    runtime.settingsButtonElement.click();
    expect(runtime.settingsOpen).toBe(true);
    runtime.pressKey("Ctrl+ArrowLeft");
    expect(runtime.settingsOpen).toBe(false);
    expect(runtime.activeSceneIndex).toBe(0);
  });
});

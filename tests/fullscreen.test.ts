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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-fullscreen-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return dir;
}

async function startInteractiveTargetServer(): Promise<{ readonly origin: string }> {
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
      <input id="session-input" type="text" value="" />
      <div id="session-keys"></div>
    </main>
    <script>
      const log = document.getElementById("session-keys");
      window.addEventListener("keydown", (event) => {
        log.textContent = log.textContent ? log.textContent + "|" + event.key : event.key;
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

describe("PresentorRuntime — Presentation Mode Full Screen", () => {
  it("stays windowed during Preflight and after the Stage unlocks in present mode until fullscreen is explicitly toggled", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Preflight Gated Fullscreen Deck",
        preflight: {
          script: "node ./verify.mjs",
        },
        scenes: ["01-intro.html"],
      }),
      "verify.mjs": `
        import fs from "node:fs";
        if (!fs.existsSync("./ready.flag")) {
          process.stderr.write("Waiting for seed flag\\n");
          process.exit(1);
        }
      `,
      "01-intro.html": `<h1>Keynote Opening</h1>`,
    });

    const fullscreenEvents: boolean[] = [];
    const runtime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      onFullscreenChange: (fsState) => {
        fullscreenEvents.push(fsState);
      },
    });
    openRuntimes.push(runtime);

    // Preflight failed -> Stage stays locked AND windowed (fullscreen === false)
    expect(runtime.preflight.status).toBe("failed");
    expect(runtime.stageLocked).toBe(true);
    expect(runtime.fullscreen).toBe(false);
    expect(runtime.enterFullscreen()).toBe(false);
    expect(fullscreenEvents).toEqual([]);

    // Fix check and retry Preflight -> Stage unlocks in windowed mode (fullscreen stays false until requested)
    await fs.writeFile(path.join(deckDir, "ready.flag"), "ok", "utf8");
    const afterRetry = await runtime.retryPreflight();
    expect(afterRetry.status).toBe("passed");
    expect(runtime.stageLocked).toBe(false);
    expect(runtime.fullscreen).toBe(false);
    expect(runtime.stageElement.getAttribute("data-fullscreen")).toBe("false");
    expect(runtime.viewportElement.getAttribute("data-fullscreen")).toBe("false");
    expect(fullscreenEvents).toEqual([]);

    // Explicit fullscreen entry transitions Stage into fullscreen cleanly
    expect(runtime.enterFullscreen()).toBe(true);
    expect(runtime.fullscreen).toBe(true);
    expect(runtime.stageElement.getAttribute("data-fullscreen")).toBe("true");
    expect(runtime.viewportElement.getAttribute("data-fullscreen")).toBe("true");
    expect(fullscreenEvents).toEqual([true]);
  });

  it("respects `windowed: true` (--windowed) in present mode and starts windowed in authoring dev mode while allowing manual fullscreen toggling", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Windowed & Dev Fullscreen Deck",
        scenes: ["01-intro.html"],
      }),
      "01-intro.html": `<h1>Authoring & Windowed Preview</h1>`,
    });

    const windowedPresent = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
    });
    openRuntimes.push(windowedPresent);

    expect(windowedPresent.windowed).toBe(true);
    expect(windowedPresent.fullscreen).toBe(false);
    expect(windowedPresent.stageElement.getAttribute("data-fullscreen")).toBe("false");

    // Can still manually enter and exit fullscreen in windowed present mode
    expect(windowedPresent.toggleFullscreen()).toBe(true);
    expect(windowedPresent.fullscreen).toBe(true);
    expect(windowedPresent.stageElement.getAttribute("data-fullscreen")).toBe("true");
    expect(windowedPresent.exitFullscreen()).toBe(false);
    expect(windowedPresent.fullscreen).toBe(false);

    // Dev mode starts windowed and supports manual fullscreen previewing
    const devRuntime = await PresentorRuntime.open(deckDir, { mode: "dev" });
    openRuntimes.push(devRuntime);

    expect(devRuntime.fullscreen).toBe(false);
    expect(devRuntime.stageElement.getAttribute("data-fullscreen")).toBe("false");
    devRuntime.pressKey("F");
    expect(devRuntime.fullscreen).toBe(true);
    expect(devRuntime.stageElement.getAttribute("data-fullscreen")).toBe("true");
    devRuntime.pressKey("f");
    expect(devRuntime.fullscreen).toBe(false);
  });

  it("toggles fullscreen via default Stage-tier `F` shortcut under Stage Focus, yields `f`/`F` typing to Target Apps during Session Focus, and toggles from Cmd+K Command Palette & Settings", async () => {
    const server = await startInteractiveTargetServer();
    (window as unknown as { happyDOM?: { setURL(url: string): void } }).happyDOM?.setURL(
      `${server.origin}/stage-host`,
    );

    const configDir = await createDeckFixture({});
    const keybindingsPath = path.join(configDir, "keybindings.json");

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Interactive Fullscreen Deck",
        sessions: {
          demo: {
            url: `${server.origin}/app`,
            viewport: "1440x900",
          },
        },
        scenes: ["01-live.html"],
      }),
      "01-live.html": `<presentor-session name="demo"></presentor-session>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      keybindingsPath,
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    // 1. Present mode unlocks windowed by default; Stage itself stays free of chrome
    expect(runtime.fullscreen).toBe(false);
    expect(runtime.stageElement.getAttribute("data-fullscreen")).toBe("false");
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);

    // 2. Pressing default Stage-tier "F" under Stage Focus enters and exits fullscreen
    runtime.pressKey("F");
    expect(runtime.fullscreen).toBe(true);
    expect(runtime.stageElement.getAttribute("data-fullscreen")).toBe("true");

    runtime.pressKey("f");
    expect(runtime.fullscreen).toBe(false);
    expect(runtime.stageElement.getAttribute("data-fullscreen")).toBe("false");

    // Enter fullscreen before verifying Session Focus does not accidentally exit via "f"/"F"
    runtime.pressKey("F");
    expect(runtime.fullscreen).toBe(true);

    // 3. Engage Session Focus -> typing "f" and "F" goes strictly to the Target App without exiting fullscreen!
    const sessionDoc = runtime.getSession("demo")!.frameElement.contentDocument!;
    const inputEl = sessionDoc.getElementById("session-input") as HTMLInputElement;
    const keyLogEl = sessionDoc.getElementById("session-keys")!;
    inputEl.focus();
    expect(runtime.focus).toEqual({ owner: "session", sessionName: "demo" });

    runtime.pressKey("f");
    runtime.pressKey({ key: "F", code: "KeyF", shiftKey: true });
    expect(runtime.fullscreen).toBe(true);
    expect(keyLogEl.textContent).toBe("f|F");

    // 4. Open Cmd+K Command Palette even while Session Focus holds -> shows "Exit Full Screen", executes cleanly, then shows "Enter Full Screen"
    runtime.pressKey("Cmd+K");
    expect(runtime.paletteOpen).toBe(true);
    const exitItem = runtime.paletteElement!.querySelector<HTMLElement>(
      '[data-palette-item][data-command-kind="fullscreen"]',
    )!;
    expect(exitItem).not.toBeNull();
    expect(exitItem.textContent).toContain("Exit Full Screen");

    for (const ch of "exit full") {
      runtime.pressKey(ch);
    }
    runtime.pressKey("Enter");
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.fullscreen).toBe(false);

    runtime.pressKey("Cmd+K");
    const enterItem = runtime.paletteElement!.querySelector<HTMLElement>(
      '[data-palette-item][data-command-kind="fullscreen"]',
    )!;
    expect(enterItem.textContent).toContain("Enter Full Screen");
    enterItem.click();
    expect(runtime.paletteOpen).toBe(false);
    expect(runtime.fullscreen).toBe(true);

    // 5. Disengage Session Focus and customize `stage.toggleFullscreen` in Cmd+K Settings -> F11
    runtime.pressKey("Cmd+Escape");
    expect(runtime.focus).toEqual({ owner: "stage", sessionName: null });

    runtime.pressKey("Cmd+K");
    runtime.paletteElement!
      .querySelector<HTMLElement>('[data-palette-item][data-command-kind="settings"]')!
      .click();

    const fsInput = runtime.paletteElement!.querySelector<HTMLInputElement>(
      '[data-keybinding-input="toggleFullscreen"]',
    )!;
    expect(fsInput.value).toBe("F");
    fsInput.value = "F11";
    runtime.paletteElement!
      .querySelector<HTMLButtonElement>('[data-keybinding-save="toggleFullscreen"]')!
      .click();
    await flushRuntimeTasks();
    runtime.pressKey("Escape");

    const saved = JSON.parse(await fs.readFile(keybindingsPath, "utf8")) as {
      stage: { toggleFullscreen: string[] };
    };
    expect(saved.stage.toggleFullscreen).toEqual(["F11"]);

    // Old "F" no longer toggles; newly bound "F11" toggles immediately!
    runtime.pressKey("F");
    expect(runtime.fullscreen).toBe(true);
    runtime.pressKey("F11");
    expect(runtime.fullscreen).toBe(false);
    runtime.pressKey("F11");
    expect(runtime.fullscreen).toBe(true);
  });
});

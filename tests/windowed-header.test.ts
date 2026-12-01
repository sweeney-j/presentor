import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PresentorRuntime, STAGE_HEADER_HEIGHT } from "../src/index.js";

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-header-"));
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

describe("PresentorRuntime — Windowed Stage header bar & viewport clearance", () => {
  it("renders the 38px header bar during Preflight, collapses it on fullscreen entry in present mode, and restores it on exit", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Keynote Architecture",
        preflight: {
          script: "node ./verify.mjs",
        },
        scenes: ["01-intro.html"],
      }),
      "verify.mjs": `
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
      windowViewport: { width: 960, height: 600 },
      platform: "darwin",
    });
    openRuntimes.push(runtime);

    // 1. During failed Preflight: window is windowed, header bar is visible above the Preflight viewport
    expect(STAGE_HEADER_HEIGHT).toBe(38);
    expect(runtime.stageLocked).toBe(true);
    expect(runtime.fullscreen).toBe(false);
    expect(runtime.headerBarElement.hidden).toBe(false);
    expect(runtime.shellElement.getAttribute("data-fullscreen")).toBe("false");
    expect(runtime.shellElement.getAttribute("data-platform")).toBe("darwin");
    expect(
      runtime.headerBarElement.querySelector("[data-presentor-header-title]")?.textContent,
    ).toBe("Keynote Architecture");

    // Preflight viewport reserves 38px for the header bar -> 960x562
    expect(runtime.viewportElement.style.width).toBe("960px");
    expect(runtime.viewportElement.style.height).toBe("562px");

    // 2. Retry Preflight after fixing -> Stage unlocks in windowed mode, keeping 38px header bar visible (960x562 -> offsetY: 11)
    await fs.writeFile(path.join(deckDir, "ready.flag"), "ok", "utf8");
    await runtime.retryPreflight();

    expect(runtime.stageLocked).toBe(false);
    expect(runtime.fullscreen).toBe(false);
    expect(runtime.headerBarElement.hidden).toBe(false);
    expect(runtime.shellElement.getAttribute("data-fullscreen")).toBe("false");
    expect(runtime.getStageLayout()).toMatchObject({
      scale: 0.5,
      scaledWidth: 960,
      scaledHeight: 540,
      offsetX: 0,
      offsetY: 11,
      viewportWidth: 960,
      viewportHeight: 562,
    });

    // 3. Enter fullscreen via `F` -> header bar collapses and Stage expands to full 960x600
    runtime.pressKey("f");
    expect(runtime.fullscreen).toBe(true);
    expect(runtime.headerBarElement.hidden).toBe(true);
    expect(runtime.getStageLayout()).toMatchObject({
      scale: 0.5,
      scaledWidth: 960,
      scaledHeight: 540,
      offsetX: 0,
      offsetY: 30,
      viewportWidth: 960,
      viewportHeight: 600,
    });

    // 4. Exit and re-enter fullscreen via Cmd+K Command Palette -> header bar restores and collapses cleanly
    runtime.pressKey("Cmd+K");
    runtime.paletteElement!
      .querySelector<HTMLElement>('[data-palette-item][data-command-kind="fullscreen"]')!
      .click();
    expect(runtime.fullscreen).toBe(false);
    expect(runtime.headerBarElement.hidden).toBe(false);
    expect(runtime.getStageLayout()).toMatchObject({
      viewportWidth: 960,
      viewportHeight: 562,
      offsetY: 11,
    });

    runtime.pressKey("Cmd+K");
    runtime.paletteElement!
      .querySelector<HTMLElement>('[data-palette-item][data-command-kind="fullscreen"]')!
      .click();
    expect(runtime.fullscreen).toBe(true);
    expect(runtime.headerBarElement.hidden).toBe(true);

    // Stage itself stays free of header chrome
    expect(runtime.stageElement.querySelectorAll("header, nav, toolbar, button")).toHaveLength(0);
  });

  it("displays 'Presentor' fallback when untitled, keeps header visible in --windowed and dev modes, updates title live on hot-reload, and recomputes on resizeWindow", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-intro.html"],
      }),
      "01-intro.html": `<h1>Untitled Draft</h1>`,
    });

    // `--windowed` present mode keeps header visible immediately
    const windowedPresent = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
    });
    openRuntimes.push(windowedPresent);

    expect(windowedPresent.fullscreen).toBe(false);
    expect(windowedPresent.headerBarElement.hidden).toBe(false);
    expect(
      windowedPresent.headerBarElement.querySelector("[data-presentor-header-title]")?.textContent,
    ).toBe("Presentor");
    expect(windowedPresent.getStageLayout()).toMatchObject({
      viewportWidth: 1280,
      viewportHeight: 720,
      offsetX: 0,
      offsetY: 0,
    });
    await windowedPresent.close();

    // `dev` mode starts windowed, updates header title live when deck.json changes, and handles resizeWindow
    const devRuntime = await PresentorRuntime.open(deckDir, {
      mode: "dev",
      windowViewport: { width: 1280, height: 758 },
    });
    openRuntimes.push(devRuntime);

    expect(devRuntime.fullscreen).toBe(false);
    expect(devRuntime.headerBarElement.hidden).toBe(false);
    expect(
      devRuntime.headerBarElement.querySelector("[data-presentor-header-title]")?.textContent,
    ).toBe("Presentor");

    // Hot-reload deck.json with a new title
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Live Reloaded Title",
        scenes: ["01-intro.html"],
      }),
      "utf8",
    );

    const deadline = Date.now() + 2000;
    while (
      devRuntime.headerBarElement.querySelector("[data-presentor-header-title]")?.textContent !==
        "Live Reloaded Title" &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(
      devRuntime.headerBarElement.querySelector("[data-presentor-header-title]")?.textContent,
    ).toBe("Live Reloaded Title");

    // Resize windowed dimensions -> deducts 38px header height; toggling fullscreen expands to full height
    devRuntime.resizeWindow(960, 600);
    expect(devRuntime.getStageLayout()).toMatchObject({
      scale: 0.5,
      offsetX: 0,
      offsetY: 11,
      viewportWidth: 960,
      viewportHeight: 562,
    });

    devRuntime.pressKey("F");
    expect(devRuntime.fullscreen).toBe(true);
    expect(devRuntime.headerBarElement.hidden).toBe(true);
    expect(devRuntime.getStageLayout()).toMatchObject({
      scale: 0.5,
      offsetX: 0,
      offsetY: 30,
      viewportWidth: 960,
      viewportHeight: 600,
    });
  });

  it("renders minimize, maximize/restore, and close controls on non-macOS platforms, wires callbacks, hides on fullscreen, and omits them on macOS", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Window Controls Deck",
        scenes: ["01-intro.html"],
      }),
      "01-intro.html": `<h1>Controls Scene</h1>`,
    });

    const events: string[] = [];
    let maximized = false;

    const linuxRuntime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
      platform: "linux",
      windowControls: {
        onMinimize: () => {
          events.push("minimize");
        },
        onToggleMaximize: () => {
          maximized = !maximized;
          events.push(maximized ? "maximize" : "restore");
          return maximized;
        },
        onClose: () => {
          events.push("close");
        },
      },
    });
    openRuntimes.push(linuxRuntime);

    const headerRight = linuxRuntime.headerBarElement.querySelector(
      "[data-presentor-header-right]",
    )!;
    const settingsSlot = headerRight.querySelector("[data-presentor-header-settings-slot]")!;
    const windowControlsSlot = headerRight.querySelector(
      "[data-presentor-header-window-controls-slot]",
    )!;
    expect(
      settingsSlot.compareDocumentPosition(windowControlsSlot) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const controls = Array.from(
      windowControlsSlot.querySelectorAll<HTMLButtonElement>("[data-presentor-window-control]"),
    );
    expect(controls.map((b) => b.getAttribute("data-presentor-window-control"))).toEqual([
      "minimize",
      "maximize",
      "close",
    ]);

    const minBtn = controls[0]!;
    const maxBtn = controls[1]!;
    const closeBtn = controls[2]!;

    expect(maxBtn.getAttribute("data-maximized")).toBe("false");
    expect(maxBtn.getAttribute("aria-label")).toBe("Maximize window");

    minBtn.click();
    maxBtn.click();
    await Promise.resolve();
    expect(maxBtn.getAttribute("data-maximized")).toBe("true");
    expect(maxBtn.getAttribute("aria-label")).toBe("Restore window");

    maxBtn.click();
    await Promise.resolve();
    expect(maxBtn.getAttribute("data-maximized")).toBe("false");
    expect(maxBtn.getAttribute("aria-label")).toBe("Maximize window");

    closeBtn.click();
    expect(events).toEqual(["minimize", "maximize", "restore", "close"]);

    // Entering fullscreen collapses header bar and hides window controls; exiting restores them
    linuxRuntime.pressKey("f");
    expect(linuxRuntime.headerBarElement.hidden).toBe(true);
    expect(linuxRuntime.headerBarElement.contains(minBtn)).toBe(true);
    linuxRuntime.pressKey("f");
    expect(linuxRuntime.headerBarElement.hidden).toBe(false);

    await linuxRuntime.close();

    // macOS omits custom window controls completely
    const macRuntime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
      platform: "darwin",
    });
    openRuntimes.push(macRuntime);

    expect(
      macRuntime.headerBarElement.querySelectorAll("[data-presentor-window-control]"),
    ).toHaveLength(0);
    await macRuntime.close();

    // Windows renders the custom window controls
    const winRuntime = await PresentorRuntime.open(deckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 1280, height: 758 },
      platform: "win32",
    });
    openRuntimes.push(winRuntime);

    expect(
      Array.from(
        winRuntime.headerBarElement.querySelectorAll("[data-presentor-window-control]"),
      ).map((b) => b.getAttribute("data-presentor-window-control")),
    ).toEqual(["minimize", "maximize", "close"]);
    await winRuntime.close();

    // Also verify window controls render during locked Preflight
    const preflightDeckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Locked Preflight Controls",
        preflight: { script: "node -e 'process.exit(1)'" },
        scenes: ["01-intro.html"],
      }),
      "01-intro.html": `<h1>Scene</h1>`,
    });
    const preflightRuntime = await PresentorRuntime.open(preflightDeckDir, {
      mode: "present",
      windowed: true,
      windowViewport: { width: 960, height: 600 },
      platform: "linux",
    });
    openRuntimes.push(preflightRuntime);
    expect(preflightRuntime.stageLocked).toBe(true);
    expect(
      preflightRuntime.headerBarElement.querySelectorAll("[data-presentor-window-control]"),
    ).toHaveLength(3);
  });
});

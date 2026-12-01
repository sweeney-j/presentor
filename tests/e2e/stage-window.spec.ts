import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, _electron as electron } from "@playwright/test";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("opens a chromeless Electron Stage window, scales/letterboxes on resize, and steps Scenes without page reload", async () => {
  const deckDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-"));
  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Electron Tracer Deck",
        scenes: ["01-intro.html", "02-live.html"],
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(deckDir, "01-intro.html"),
      `
        <style>h1 { color: rgb(255, 80, 80); }</style>
        <h1>First Electron Scene</h1>
        <script type="module">
          export default function (scene) {
            scene.root.setAttribute("data-module-mounted", "yes");
          }
        </script>
      `,
      "utf8",
    );
    await fs.writeFile(
      path.join(deckDir, "02-live.html"),
      `<style>h1 { color: rgb(80, 180, 255); }</style><h1>Second Electron Scene</h1>`,
      "utf8",
    );

    const electronApp = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--deck", deckDir],
    });

    try {
      const page = await electronApp.firstWindow();
      await page.waitForSelector("[data-presentor-stage]");

      // Verify chromeless window configuration and automatic fullscreen entry in present mode
      const initialWindowState = await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        const outer = win.getBounds();
        const content = win.getContentBounds();
        return {
          isFullScreen: win.isFullScreen(),
          widthChrome: outer.width - content.width,
          heightChrome: outer.height - content.height,
        };
      });
      expect(initialWindowState).toEqual({
        isFullScreen: true,
        widthChrome: 0,
        heightChrome: 0,
      });
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-fullscreen",
        "true",
      );
      await expect(page.locator("[data-presentor-header-bar]")).toBeHidden();

      // Verify Stage mounted both Scenes at 1920x1080 logical resolution with Scene 0 active
      const initialState = await page.evaluate(() => {
        (window as unknown as { __bootToken?: string }).__bootToken = "same-document";
        const stage = document.querySelector<HTMLElement>("[data-presentor-stage]")!;
        const scenes = Array.from(document.querySelectorAll<HTMLElement>("[data-presentor-scene]"));
        return {
          logicalWidth: stage.getAttribute("data-logical-width"),
          logicalHeight: stage.getAttribute("data-logical-height"),
          sceneCount: scenes.length,
          activeStates: scenes.map((s) => s.getAttribute("data-active")),
          scene1ModuleMounted: scenes[0]!.getAttribute("data-module-mounted"),
          scene1Color: getComputedStyle(scenes[0]!.querySelector("h1")!).color,
          scene2Color: getComputedStyle(scenes[1]!.querySelector("h1")!).color,
        };
      });

      expect(initialState).toEqual({
        logicalWidth: "1920",
        logicalHeight: "1080",
        sceneCount: 2,
        activeStates: ["true", "false"],
        scene1ModuleMounted: "yes",
        scene1Color: "rgb(255, 80, 80)",
        scene2Color: "rgb(80, 180, 255)",
      });

      // Exit fullscreen via default Stage-tier "f" shortcut -> 38px header bar appears above Stage
      await page.keyboard.press("f");
      await expect
        .poll(() =>
          electronApp.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]!.isFullScreen(),
          ),
        )
        .toBe(false);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-fullscreen",
        "false",
      );
      await expect(page.locator("[data-presentor-header-bar]")).toBeVisible();
      await expect(page.locator("[data-presentor-header-title]")).toHaveText(
        "Electron Tracer Deck",
      );

      // Resize window content size to 960x600:
      // 38px header bar sits at y: 0..38, leaving 960x562 for Stage -> scale 0.5, scaledHeight 540, offsetY (562 - 540)/2 = 11
      await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        win.setContentSize(960, 600);
      });

      await expect
        .poll(async () => {
          return page.evaluate(() => {
            const stage = document.querySelector<HTMLElement>("[data-presentor-stage]")!;
            return {
              scale: Number(stage.getAttribute("data-scale")),
              offsetX: Number(stage.getAttribute("data-offset-x")),
              offsetY: Number(stage.getAttribute("data-offset-y")),
            };
          });
        })
        .toEqual({ scale: 0.5, offsetX: 0, offsetY: 11 });

      const windowedGeometry = await page.evaluate(() => {
        const header = document.querySelector<HTMLElement>("[data-presentor-header-bar]")!;
        const viewport = document.querySelector<HTMLElement>("[data-presentor-viewport]")!;
        const stage = document.querySelector<HTMLElement>("[data-presentor-stage]")!;
        const headerRect = header.getBoundingClientRect();
        const viewportRect = viewport.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        const headerStyle = getComputedStyle(header) as CSSStyleDeclaration & {
          webkitAppRegion?: string;
        };
        return {
          headerTop: headerRect.top,
          headerHeight: Math.round(headerRect.height),
          headerBottom: Math.round(headerRect.bottom),
          viewportTop: Math.round(viewportRect.top),
          stageTop: Math.round(stageRect.top),
          appRegion: headerStyle.webkitAppRegion ?? headerStyle.getPropertyValue("-webkit-app-region"),
        };
      });
      expect(windowedGeometry.headerTop).toBe(0);
      expect(windowedGeometry.headerHeight).toBe(38);
      expect(windowedGeometry.viewportTop).toBeGreaterThanOrEqual(windowedGeometry.headerBottom);
      expect(windowedGeometry.stageTop).toBeGreaterThanOrEqual(windowedGeometry.headerBottom);
      expect(windowedGeometry.appRegion).toBe("drag");

      // Re-enter fullscreen via Cmd+K Command Palette ("Enter Full Screen") -> header collapses completely
      await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        win.webContents.sendInputEvent({ type: "keyDown", keyCode: "k", modifiers: ["meta"] });
        win.webContents.sendInputEvent({ type: "keyUp", keyCode: "k", modifiers: ["meta"] });
      });
      await page.waitForSelector("[data-presentor-palette]");
      await page.locator('[data-palette-item][data-command-kind="fullscreen"]').click();
      await expect
        .poll(() =>
          electronApp.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]!.isFullScreen(),
          ),
        )
        .toBe(true);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-fullscreen",
        "true",
      );
      await expect(page.locator("[data-presentor-header-bar]")).toBeHidden();

      // Press ArrowRight and verify Scene 2 activates without reloading the document
      await page.keyboard.press("ArrowRight");
      const afterForward = await page.evaluate(() => {
        const scenes = Array.from(document.querySelectorAll<HTMLElement>("[data-presentor-scene]"));
        return {
          bootToken: (window as unknown as { __bootToken?: string }).__bootToken,
          activeStates: scenes.map((s) => s.getAttribute("data-active")),
        };
      });

      expect(afterForward).toEqual({
        bootToken: "same-document",
        activeStates: ["false", "true"],
      });
    } finally {
      await electronApp.close();
    }

    // Verify `--windowed` opts out of automatic fullscreen on launch in present mode and displays the header bar above Stage
    const windowedApp = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--windowed", "--deck", deckDir],
    });
    try {
      const windowedPage = await windowedApp.firstWindow();
      await windowedPage.waitForSelector("[data-presentor-stage]");
      const isWindowedFs = await windowedApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.isFullScreen(),
      );
      expect(isWindowedFs).toBe(false);
      await expect(windowedPage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-fullscreen",
        "false",
      );
      await expect(windowedPage.locator("[data-presentor-header-bar]")).toBeVisible();
      await expect(windowedPage.locator("[data-presentor-header-title]")).toHaveText(
        "Electron Tracer Deck",
      );
      const boxes = await windowedPage.evaluate(() => {
        const header = document
          .querySelector<HTMLElement>("[data-presentor-header-bar]")!
          .getBoundingClientRect();
        const stage = document
          .querySelector<HTMLElement>("[data-presentor-stage]")!
          .getBoundingClientRect();
        return {
          headerHeight: Math.round(header.height),
          headerBottom: Math.round(header.bottom),
          stageTop: Math.round(stage.top),
        };
      });
      expect(boxes.headerHeight).toBe(38);
      expect(boxes.stageTop).toBeGreaterThanOrEqual(boxes.headerBottom);

      // Native BrowserWindow enter-full-screen / leave-full-screen also collapses and restores the header bar
      await windowedApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.setFullScreen(true);
      });
      await expect(windowedPage.locator("[data-presentor-header-bar]")).toBeHidden();
      await windowedApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.setFullScreen(false);
      });
      await expect(windowedPage.locator("[data-presentor-header-bar]")).toBeVisible();
    } finally {
      await windowedApp.close();
    }
  } finally {
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

test("renders non-macOS window controls in the Stage header bar and drives minimize, maximize/restore, and close over IPC", async () => {
  test.skip(process.platform === "darwin", "Custom window controls are omitted on macOS");

  const deckDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-controls-"));
  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Window Controls E2E",
        scenes: ["01-intro.html"],
      }),
      "utf8",
    );
    await fs.writeFile(path.join(deckDir, "01-intro.html"), `<h1>Window Controls</h1>`, "utf8");

    const electronApp = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--windowed", "--deck", deckDir],
    });

    try {
      const page = await electronApp.firstWindow();
      await page.waitForSelector("[data-presentor-stage]");

      const minBtn = page.locator('[data-presentor-window-control="minimize"]');
      const maxBtn = page.locator('[data-presentor-window-control="maximize"]');
      const closeBtn = page.locator('[data-presentor-window-control="close"]');

      await expect(minBtn).toBeVisible();
      await expect(maxBtn).toBeVisible();
      await expect(closeBtn).toBeVisible();
      await expect(maxBtn).toHaveAttribute("data-maximized", "false");

      const layout = await page.evaluate(() => {
        const settingsSlot = document
          .querySelector<HTMLElement>("[data-presentor-header-settings-slot]")!
          .getBoundingClientRect();
        const controls = Array.from(
          document.querySelectorAll<HTMLElement>("[data-presentor-window-control]"),
        );
        return {
          settingsRight: settingsSlot.right,
          controls: controls.map((el) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el) as CSSStyleDeclaration & {
              webkitAppRegion?: string;
            };
            return {
              kind: el.getAttribute("data-presentor-window-control"),
              left: rect.left,
              right: rect.right,
              appRegion: style.webkitAppRegion ?? style.getPropertyValue("-webkit-app-region"),
            };
          }),
        };
      });

      expect(layout.controls.map((c) => c.kind)).toEqual(["minimize", "maximize", "close"]);
      expect(layout.controls[0]!.left).toBeGreaterThanOrEqual(layout.settingsRight);
      for (const control of layout.controls) {
        expect(control.appRegion).toBe("no-drag");
      }

      // Entering fullscreen hides window controls; exiting restores them
      await page.keyboard.press("f");
      await expect(minBtn).toBeHidden();
      await expect(maxBtn).toBeHidden();
      await expect(closeBtn).toBeHidden();
      await page.keyboard.press("f");
      await expect(minBtn).toBeVisible();
      await expect(maxBtn).toBeVisible();
      await expect(closeBtn).toBeVisible();

      // Spy on BrowserWindow lifecycle calls in the main process while preserving native behavior
      await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        const calls: string[] = [];
        const origMin = win.minimize.bind(win);
        const origMax = win.maximize.bind(win);
        const origUnmax = win.unmaximize.bind(win);
        win.minimize = () => {
          calls.push("minimize");
          return origMin();
        };
        win.maximize = () => {
          calls.push("maximize");
          return origMax();
        };
        win.unmaximize = () => {
          calls.push("unmaximize");
          return origUnmax();
        };
        (globalThis as unknown as { __presentorWinCalls?: string[] }).__presentorWinCalls = calls;
      });

      // Maximize via window control button
      await maxBtn.click();
      await expect
        .poll(() =>
          electronApp.evaluate(
            () => (globalThis as unknown as { __presentorWinCalls?: string[] }).__presentorWinCalls,
          ),
        )
        .toContain("maximize");

      const nativelyMaximized = await electronApp.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        await new Promise((r) => setTimeout(r, 150));
        return win.isMaximized();
      });

      if (!nativelyMaximized) {
        // Bare Xvfb has no EWMH window manager to apply _NET_WM_STATE_MAXIMIZED; emulate WM state transition
        await electronApp.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]!;
          let wmMaximized = true;
          win.isMaximized = () => wmMaximized;
          const prevUnmax = win.unmaximize.bind(win);
          win.unmaximize = () => {
            const res = prevUnmax();
            wmMaximized = false;
            win.emit("unmaximize");
            return res;
          };
          win.emit("maximize");
        });
      }

      await expect(maxBtn).toHaveAttribute("data-maximized", "true");
      await expect(maxBtn).toHaveAttribute("aria-label", "Restore window");

      // Restore via window control button
      await maxBtn.click();
      await expect
        .poll(() =>
          electronApp.evaluate(
            () => (globalThis as unknown as { __presentorWinCalls?: string[] }).__presentorWinCalls,
          ),
        )
        .toContain("unmaximize");
      await expect(maxBtn).toHaveAttribute("data-maximized", "false");
      await expect(maxBtn).toHaveAttribute("aria-label", "Maximize window");

      // Minimize via window control button
      await minBtn.click();
      await expect
        .poll(() =>
          electronApp.evaluate(
            () => (globalThis as unknown as { __presentorWinCalls?: string[] }).__presentorWinCalls,
          ),
        )
        .toContain("minimize");
      await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        if (win.isMinimized()) {
          win.restore();
        }
      });

      // Close via window control button closes the BrowserWindow and exits the app
      await Promise.all([
        page.waitForEvent("close"),
        electronApp.waitForEvent("close"),
        closeBtn.click().catch((err: unknown) => {
          if (!String(err).includes("closed")) {
            throw err;
          }
        }),
      ]);
    } finally {
      await electronApp.close().catch(() => {});
    }
  } finally {
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

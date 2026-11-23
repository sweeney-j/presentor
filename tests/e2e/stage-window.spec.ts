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

      // Exit fullscreen via default Stage-tier "f" shortcut before resizing windowed content bounds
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

      // Resize window content size to 960x600 and verify uniform 0.5 scale + 30px vertical letterbox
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
        .toEqual({ scale: 0.5, offsetX: 0, offsetY: 30 });

      // Re-enter fullscreen via Cmd+K Command Palette ("Enter Full Screen")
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

    // Verify `--windowed` opts out of automatic fullscreen on launch in present mode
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
    } finally {
      await windowedApp.close();
    }
  } finally {
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

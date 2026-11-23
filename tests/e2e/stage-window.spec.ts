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

      // Verify chromeless window configuration: outer bounds equal content bounds (zero OS frame/titlebar)
      const frameDelta = await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        const outer = win.getBounds();
        const content = win.getContentBounds();
        return {
          widthChrome: outer.width - content.width,
          heightChrome: outer.height - content.height,
        };
      });
      expect(frameDelta).toEqual({ widthChrome: 0, heightChrome: 0 });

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
  } finally {
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

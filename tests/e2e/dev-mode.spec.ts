import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, _electron as electron } from "@playwright/test";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Electron `dev` mode skips Preflight on startup, hot-reloads Scenes in place without reloading <presentor-session>, and surfaces/clears [data-presentor-dev-error]", async () => {
  const deckDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-dev-"));
  const pageLoads: string[] = [];

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (req.headers["x-presentor-preflight"] !== "1") {
      pageLoads.push(pathname);
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "X-Frame-Options": "DENY",
    });
    res.end("<!doctype html><html><body><h2 id='target'>Live Framed App</h2></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;

  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Electron Dev Authoring",
        preflight: {
          script: "node -e \"process.exit(1)\"",
        },
        sessions: {
          app: `http://127.0.0.1:${port}/live`,
        },
        scenes: ["01-dev.html"],
      }),
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "01-dev.html"),
      `
        <style>
          h1 { color: rgb(59, 130, 246); }
          presentor-session {
            position: absolute;
            left: 100px;
            top: 160px;
            width: 720px;
            height: 450px;
          }
        </style>
        <h1>Authoring Draft v1</h1>
        <div id="step-indicator">step-0</div>
        <presentor-session name="app"></presentor-session>
        <script type="module">
          export default function (scene) {
            const indicator = scene.querySelector("#step-indicator");
            scene.step({
              enter() {
                indicator.textContent = "step-1-v1";
              },
              back() {
                indicator.textContent = "step-0";
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    const electronApp = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--mode", "dev", "--deck", deckDir],
    });

    try {
      const page = await electronApp.firstWindow();

      // Preflight script exits 1, yet `dev` mode bypasses Preflight, unlocks the Stage immediately, and stays windowed
      await page.waitForSelector("[data-presentor-stage]");
      expect(
        await electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.isFullScreen(),
        ),
      ).toBe(false);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-fullscreen",
        "false",
      );
      await expect(page.locator("[data-presentor-header-bar]")).toBeVisible();
      await expect(page.locator("[data-presentor-header-title]")).toHaveText(
        "Electron Dev Authoring",
      );
      await expect(page.locator("[data-presentor-scene] h1")).toHaveText("Authoring Draft v1");
      await expect
        .poll(() => pageLoads.length)
        .toBe(1);

      // Manual fullscreen preview toggle works in dev mode (collapsing header) and exits back to windowed cleanly (restoring header)
      await page.keyboard.press("f");
      await expect
        .poll(() =>
          electronApp.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]!.isFullScreen(),
          ),
        )
        .toBe(true);
      await expect(page.locator("[data-presentor-header-bar]")).toBeHidden();
      await page.keyboard.press("f");
      await expect
        .poll(() =>
          electronApp.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]!.isFullScreen(),
          ),
        )
        .toBe(false);
      await expect(page.locator("[data-presentor-header-bar]")).toBeVisible();

      // Advance to Step 1
      await page.keyboard.press("ArrowRight");
      await expect(page.locator("#step-indicator")).toHaveText("step-1-v1");

      // Save an edit with a JS SyntaxError -> surfaces `[data-presentor-dev-error]` without crashing
      await fs.writeFile(
        path.join(deckDir, "01-dev.html"),
        `
          <h1>Broken Syntax</h1>
          <presentor-session name="app"></presentor-session>
          <script type="module">
            export default function () {
              const bad = ;
            }
          </script>
        `,
        "utf8",
      );

      await page.waitForSelector("[data-presentor-dev-error]");

      // Fix the Scene HTML, CSS, and Step hook -> clears `[data-presentor-dev-error]`, updates DOM & Step 1 in place, and does NOT reload the framed Session!
      await fs.writeFile(
        path.join(deckDir, "01-dev.html"),
        `
          <style>
            h1 { color: rgb(16, 185, 129); }
            presentor-session {
              position: absolute;
              left: 200px;
              top: 160px;
              width: 720px;
              height: 450px;
            }
          </style>
          <h1>Authoring Live v2</h1>
          <div id="step-indicator">step-0-v2</div>
          <presentor-session name="app"></presentor-session>
          <script type="module">
            export default function (scene) {
              const indicator = scene.querySelector("#step-indicator");
              scene.step({
                enter() {
                  indicator.textContent = "step-1-v2";
                },
                back() {
                  indicator.textContent = "step-0-v2";
                },
              });
            }
          </script>
        `,
        "utf8",
      );

      await expect(page.locator("[data-presentor-dev-error]")).toHaveCount(0);
      await expect(page.locator("[data-presentor-scene] h1")).toHaveText("Authoring Live v2");
      await expect(page.locator("#step-indicator")).toHaveText("step-1-v2");
      const color = await page.evaluate(
        () => getComputedStyle(document.querySelector("[data-presentor-scene] h1")!).color,
      );
      expect(color).toBe("rgb(16, 185, 129)");

      // Edit deck.json title -> header bar title updates live without reloading the framed Session
      await fs.writeFile(
        path.join(deckDir, "deck.json"),
        JSON.stringify({
          title: "Electron Dev Updated Title",
          preflight: {
            script: "node -e \"process.exit(1)\"",
          },
          sessions: {
            app: `http://127.0.0.1:${port}/live`,
          },
          scenes: ["01-dev.html"],
        }),
        "utf8",
      );
      await expect(page.locator("[data-presentor-header-title]")).toHaveText(
        "Electron Dev Updated Title",
      );
      expect(pageLoads).toEqual(["/live"]);
    } finally {
      await electronApp.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

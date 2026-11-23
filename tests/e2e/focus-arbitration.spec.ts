import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, _electron as electron, type ElectronApplication } from "@playwright/test";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface InputTelemetryState {
  ready: boolean;
  inputFocused: boolean;
  value: string;
  keydownKeys: string[];
}

type ElectronKeyModifier = "shift" | "control" | "alt" | "meta";

async function sendNativeKeyPress(
  app: ElectronApplication,
  keyCode: string,
  modifiers: ElectronKeyModifier[] = [],
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, { keyCode: kc, modifiers: mods }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.webContents.sendInputEvent({
        type: "keyDown",
        keyCode: kc,
        modifiers: mods,
      });
      if (kc.length === 1 && mods.length === 0) {
        win.webContents.sendInputEvent({
          type: "char",
          keyCode: kc,
        });
      } else if (kc === "Space" && mods.length === 0) {
        win.webContents.sendInputEvent({
          type: "char",
          keyCode: " ",
        });
      }
      win.webContents.sendInputEvent({
        type: "keyUp",
        keyCode: kc,
        modifiers: mods,
      });
    },
    { keyCode, modifiers },
  );
}

test("captures Cmd+Escape and Ctrl+ArrowRight via before-input-event while an <input> inside a cross-origin Session holds focus, and yields typing/arrows while focused", async () => {
  let latestTelemetry: InputTelemetryState = {
    ready: false,
    inputFocused: false,
    value: "",
    keydownKeys: [],
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (url.pathname === "/__telemetry" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => {
        latestTelemetry = JSON.parse(body) as InputTelemetryState;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (url.pathname === "/app") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "SAMEORIGIN",
      });
      res.end(`<!doctype html>
<html>
  <body style="margin: 0; width: 100vw; height: 100vh; display: grid; place-items: stretch; background: #0f172a;">
    <input
      id="demo-input"
      type="text"
      value=""
      style="width: 100%; height: 100%; box-sizing: border-box; font-size: 32px; padding: 32px; border: 0; background: #1e293b; color: #f8fafc;"
    />
    <script>
      const input = document.getElementById("demo-input");
      const keydownKeys = [];

      function report() {
        fetch("/__telemetry", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ready: true,
            inputFocused: document.activeElement === input,
            value: input.value,
            keydownKeys: keydownKeys.slice(),
          }),
        });
      }

      input.addEventListener("focus", report);
      input.addEventListener("blur", report);
      input.addEventListener("input", report);
      window.addEventListener("keydown", (e) => {
        const mods = [];
        if (e.metaKey) mods.push("Cmd");
        if (e.ctrlKey) mods.push("Ctrl");
        if (e.altKey) mods.push("Alt");
        if (e.shiftKey) mods.push("Shift");
        keydownKeys.push([...mods, e.key === " " ? "Space" : e.key].join("+"));
        report();
      });

      report();
    </script>
  </body>
</html>`);
      return;
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const appUrl = `http://127.0.0.1:${port}/app`;

  const deckDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-focus-"));

  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Electron Cross-Origin Focus Deck",
        sessions: {
          demo: {
            url: appUrl,
            viewport: "1440x900",
          },
        },
        scenes: ["01-live.html", "02-narrative.html"],
      }),
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "01-live.html"),
      `
        <style>
          presentor-session {
            position: absolute;
            left: 240px;
            top: 90px;
            width: 1440px;
            height: 900px;
          }
        </style>
        <presentor-session name="demo"></presentor-session>
        <script type="module">
          export default function (scene) {
            scene.step({
              enter() {
                scene.root.setAttribute("data-beat", "one");
              },
              back() {
                scene.root.removeAttribute("data-beat");
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "02-narrative.html"),
      `<h1>Pure HTML Scene (Session Hidden)</h1>`,
      "utf8",
    );

    const electronApp = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--deck", deckDir],
    });

    try {
      const page = await electronApp.firstWindow();
      await page.waitForSelector("[data-presentor-stage]");
      await expect.poll(() => latestTelemetry.ready).toBe(true);

      // 1. Starts in Stage Focus on Scene 0 (step 0)
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "false",
      );
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute("data-step-index", "0");

      const center = await page.evaluate(() => {
        const host = document.querySelector<HTMLElement>(
          '[data-presentor-session-host="demo"]',
        )!;
        const rect = host.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });

      // 2. Click inside the cross-origin <input> -> focuses <input> AND engages Session Focus + edge cue
      await page.mouse.click(center.x, center.y);

      await expect.poll(() => latestTelemetry.inputFocused).toBe(true);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "true",
      );
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-focused-session",
        "demo",
      );

      // 3. Typing, Space, and ArrowLeft edit text inside the cross-origin <input> WITHOUT moving the Deck
      await page.keyboard.type("hello world");
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press("ArrowLeft");
      }
      await page.keyboard.type("live ");

      await expect.poll(() => latestTelemetry.value).toBe("hello live world");
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute("data-step-index", "0");

      // 4. Press Cmd+Escape while <input> inside cross-origin Session holds focus -> intercepted via before-input-event!
      await sendNativeKeyPress(electronApp, "Escape", ["meta"]);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "false",
      );
      await expect.poll(() => latestTelemetry.inputFocused).toBe(false);
      expect(latestTelemetry.keydownKeys).not.toContain("Cmd+Escape");

      // Subsequent ArrowRight + typing now drives the Deck (step 0 -> step 1) instead of going to the <input>
      await page.keyboard.press("ArrowRight");
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute("data-step-index", "1");
      expect(latestTelemetry.value).toBe("hello live world");

      // 5. Click back into the cross-origin <input>, verify ArrowLeft does not rewind Deck,
      //    then press Ctrl+ArrowRight to force-step into Scene 1 (where "demo" is hidden)
      await page.mouse.click(center.x, center.y);
      await expect.poll(() => latestTelemetry.inputFocused).toBe(true);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "true",
      );

      await page.keyboard.press("ArrowLeft");
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute("data-step-index", "1");

      await sendNativeKeyPress(electronApp, "Right", ["control"]);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute("data-step-index", "2");
      await expect(page.locator('[data-presentor-scene="02-narrative"]')).toHaveAttribute(
        "data-active",
        "true",
      );
      expect(latestTelemetry.keydownKeys).not.toContain("Ctrl+ArrowRight");

      // Focus automatically restored to Stage Focus because "demo" is hidden on Scene 1!
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "false",
      );

      // Plain ArrowLeft immediately steps back to Scene 0 without needing Cmd+Escape
      await page.keyboard.press("ArrowLeft");
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute("data-step-index", "1");
    } finally {
      await electronApp.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

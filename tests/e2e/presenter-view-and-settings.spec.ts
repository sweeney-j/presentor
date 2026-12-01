import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, _electron as electron, type ElectronApplication } from "@playwright/test";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

type ElectronKeyModifier = "shift" | "control" | "alt" | "meta";

async function sendNativeKeyToStage(
  app: ElectronApplication,
  keyCode: string,
  modifiers: ElectronKeyModifier[] = [],
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, { keyCode: kc, modifiers: mods }) => {
      const stageWin =
        BrowserWindow.getAllWindows().find((w) => !w.getTitle().includes("Presenter View")) ??
        BrowserWindow.getAllWindows()[0]!;
      stageWin.webContents.sendInputEvent({
        type: "keyDown",
        keyCode: kc,
        modifiers: mods,
      });
      stageWin.webContents.sendInputEvent({
        type: "keyUp",
        keyCode: kc,
        modifiers: mods,
      });
    },
    { keyCode, modifiers },
  );
}

test("synchronizes secondary Presenter View BrowserWindow over IPC and live-updates Electron before-input-event global shortcuts when edited in Cmd+K Settings", async () => {
  let inputFocused = false;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/__focus" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => {
        body += String(c);
      });
      req.on("end", () => {
        inputFocused = Boolean(JSON.parse(body).focused);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body style="margin:0;width:100vw;height:100vh;display:grid;place-items:stretch;">
    <input id="live-input" type="text" style="width:100%;height:100%;font-size:28px;" />
    <script>
      const input = document.getElementById("live-input");
      const notify = (focused) =>
        fetch("/__focus", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ focused }),
        });
      input.addEventListener("focus", () => notify(true));
      input.addEventListener("blur", () => notify(false));
    </script>
  </body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const appUrl = `http://127.0.0.1:${port}/live`;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-pv-"));
  const deckDir = path.join(tempDir, "deck");
  const keybindingsPath = path.join(tempDir, "keybindings.json");
  await fs.mkdir(deckDir, { recursive: true });

  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "IPC Presenter Deck",
        sessions: {
          demo: { url: appUrl, viewport: "1440x900" },
        },
        scenes: [
          { src: "01-live.html", title: "Live Session Scene", bookmark: "LiveStart" },
          {
            src: "02-summary.html",
            title: "Architecture Wrap",
            bookmark: "FinalWrap",
            notes: "Wrap up key architectural points.",
          },
        ],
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
        <aside data-notes>Walk through the live session, then advance.</aside>
        <presentor-session name="demo"></presentor-session>
      `,
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "02-summary.html"),
      `<h1>Architecture Wrap</h1>`,
      "utf8",
    );

    const electronApp = await electron.launch({
      args: [
        path.join(rootDir, "dist/electron/main.js"),
        "--deck",
        deckDir,
        "--keybindings",
        keybindingsPath,
      ],
    });

    try {
      const stagePage = await electronApp.firstWindow();
      await stagePage.waitForSelector("[data-presentor-stage]");

      // 1. Open Cmd+K -> Open secondary Presenter View BrowserWindow
      const presenterWindowPromise = electronApp.waitForEvent("window");
      await sendNativeKeyToStage(electronApp, "k", ["meta"]);
      await stagePage.waitForSelector("[data-presentor-palette]");
      await stagePage
        .locator('[data-palette-item][data-command-kind="presenter-view"]')
        .click();

      const presenterPage = await presenterWindowPromise;
      await presenterPage.waitForSelector("[data-presentor-presenter-view]");

      // Verify initial speaker notes & current/next step in secondary Presenter View window
      await expect(presenterPage.locator("[data-presenter-notes]")).toContainText(
        "Walk through the live session, then advance.",
      );
      await expect(presenterPage.locator("[data-presenter-current-step]")).toContainText(
        "Live Session Scene",
      );
      await expect(presenterPage.locator("[data-presenter-next-step]")).toContainText(
        "Architecture Wrap",
      );

      // 2. Click Bookmark "FinalWrap" in Presenter View -> immediately jumps main Stage over IPC!
      await presenterPage.locator('[data-presenter-bookmark="FinalWrap"]').click();
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "1",
      );
      await expect(presenterPage.locator("[data-presenter-notes]")).toContainText(
        "Wrap up key architectural points.",
      );

      // Click Step Back in Presenter View -> returns main Stage to Scene 0
      await presenterPage.locator('[data-presenter-action="step-back"]').click();
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "0",
      );

      // 3. Edit global forceStepForward shortcut in Cmd+K Settings -> Alt+ArrowRight
      await sendNativeKeyToStage(electronApp, "k", ["meta"]);
      await stagePage.locator('[data-palette-item][data-command-kind="settings"]').click();
      const ffInput = stagePage.locator('[data-keybinding-input="forceStepForward"]');
      await ffInput.fill("Alt+ArrowRight");
      await stagePage.locator('[data-keybinding-save="forceStepForward"]').click();
      await stagePage.keyboard.press("Escape");

      const persisted = JSON.parse(await fs.readFile(keybindingsPath, "utf8")) as {
        global: { forceStepForward: string[] };
      };
      expect(persisted.global.forceStepForward).toEqual(["Alt+ArrowRight"]);

      // 4. Focus the cross-origin <input> inside Session "demo", verify Presenter View reflects Session Focus,
      // and verify Electron's before-input-event immediately intercepts the newly bound Alt+ArrowRight!
      const center = await stagePage.evaluate(() => {
        const host = document.querySelector<HTMLElement>(
          '[data-presentor-session-host="demo"]',
        )!;
        const r = host.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await stagePage.mouse.click(center.x, center.y);
      await expect.poll(() => inputFocused).toBe(true);
      await expect(presenterPage.locator('[data-presenter-session="demo"]')).toHaveAttribute(
        "data-focused",
        "true",
      );

      // Newly bound Alt+ArrowRight force-steps from cross-origin <input> via updated before-input-event!
      await sendNativeKeyToStage(electronApp, "Right", ["alt"]);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "1",
      );
    } finally {
      await electronApp.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("opens standalone Keybinding Settings modal from the top-right Settings icon, updates keybindings.json & before-input-event live, and restores Stage/Session focus on close", async () => {
  let inputFocused = false;
  let typedValue = "";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/__focus" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => {
        body += String(c);
      });
      req.on("end", () => {
        const parsed = JSON.parse(body) as { focused: boolean; value?: string };
        inputFocused = Boolean(parsed.focused);
        if (typeof parsed.value === "string") {
          typedValue = parsed.value;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body style="margin:0;width:100vw;height:100vh;display:grid;place-items:stretch;">
    <input id="live-input" type="text" style="width:100%;height:100%;font-size:28px;" />
    <script>
      const input = document.getElementById("live-input");
      const notify = (focused) =>
        fetch("/__focus", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ focused, value: input.value }),
        });
      input.addEventListener("focus", () => notify(true));
      input.addEventListener("blur", () => notify(false));
      input.addEventListener("input", () => notify(document.activeElement === input));
    </script>
  </body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const appUrl = `http://127.0.0.1:${port}/live`;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-settings-icon-"));
  const deckDir = path.join(tempDir, "deck");
  const keybindingsPath = path.join(tempDir, "keybindings.json");
  await fs.mkdir(deckDir, { recursive: true });

  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Windowed Settings Icon Deck",
        sessions: {
          demo: { url: appUrl, viewport: "1440x900" },
        },
        scenes: [
          { src: "01-live.html", title: "Live Scene" },
          { src: "02-next.html", title: "Next Scene" },
        ],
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
      `,
      "utf8",
    );

    await fs.writeFile(path.join(deckDir, "02-next.html"), `<h1>Next Scene</h1>`, "utf8");

    const electronApp = await electron.launch({
      args: [
        path.join(rootDir, "dist/electron/main.js"),
        "--windowed",
        "--deck",
        deckDir,
        "--keybindings",
        keybindingsPath,
      ],
    });

    try {
      const stagePage = await electronApp.firstWindow();
      await stagePage.waitForSelector("[data-presentor-stage]");

      const settingsBtn = stagePage.locator("[data-presentor-header-settings]");
      await expect(settingsBtn).toBeVisible();
      await expect(settingsBtn).toBeEnabled();

      // Verify Settings button is non-draggable and positioned to the left of window controls slot
      const btnGeometry = await stagePage.evaluate(() => {
        const btn = document.querySelector<HTMLElement>("[data-presentor-header-settings]")!;
        const controlsSlot = document.querySelector<HTMLElement>(
          "[data-presentor-header-window-controls-slot]",
        )!;
        const btnRect = btn.getBoundingClientRect();
        const controlsRect = controlsSlot.getBoundingClientRect();
        const style = getComputedStyle(btn) as CSSStyleDeclaration & {
          webkitAppRegion?: string;
        };
        return {
          appRegion: style.webkitAppRegion ?? style.getPropertyValue("-webkit-app-region"),
          btnRight: btnRect.right,
          controlsLeft: controlsRect.left,
        };
      });
      expect(btnGeometry.appRegion).toBe("no-drag");
      expect(btnGeometry.btnRight).toBeLessThanOrEqual(btnGeometry.controlsLeft + 1);

      // 1. Click Settings icon -> opens standalone modal with × & Reset Defaults, without ← Commands
      await settingsBtn.click();
      const modal = stagePage.locator("[data-presentor-settings-modal]");
      await expect(modal).toBeVisible();
      await expect(stagePage.locator("[data-presentor-palette]")).toHaveCount(0);
      await expect(modal.locator("[data-settings-close]")).toHaveText("×");
      await expect(modal.locator("[data-settings-reset-defaults]")).toBeVisible();
      await expect(modal.locator("[data-palette-back]")).toHaveCount(0);

      // Second click on Settings icon toggles it closed and restores Stage Focus
      await settingsBtn.click();
      await expect(modal).toHaveCount(0);

      // Stage Focus works immediately after closing
      await stagePage.keyboard.press("ArrowRight");
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "1",
      );
      await stagePage.keyboard.press("ArrowLeft");
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "0",
      );

      // 2. Open via gear icon, close via backdrop click, re-open and close via Escape, re-open and edit bindings
      await settingsBtn.click();
      await expect(modal).toBeVisible();
      await stagePage.mouse.click(10, 80);
      await expect(modal).toHaveCount(0);

      await settingsBtn.click();
      await expect(modal).toBeVisible();
      await stagePage.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);

      // 3. Record global.forceStepForward -> Alt+ArrowRight and edit stage.stepForward -> PageDown
      await settingsBtn.click();
      await expect(modal).toBeVisible();
      await modal.locator('[data-keybinding-record="forceStepForward"]').click();
      await stagePage.keyboard.press("Alt+ArrowRight");
      await expect(modal.locator('[data-keybinding-chords="forceStepForward"]')).toContainText(
        "Alt+ArrowRight",
      );

      const sfInput = modal.locator('[data-keybinding-input="stepForward"]');
      await sfInput.fill("PageDown");
      await modal.locator('[data-keybinding-save="stepForward"]').click();
      await expect(modal.locator('[data-keybinding-chords="stepForward"]')).toContainText(
        "PageDown",
      );

      const persisted = JSON.parse(await fs.readFile(keybindingsPath, "utf8")) as {
        global: { forceStepForward: string[] };
        stage: { stepForward: string[] };
      };
      expect(persisted.global.forceStepForward).toEqual(["Alt+ArrowRight"]);
      expect(persisted.stage.stepForward).toEqual(["PageDown"]);

      // Close via × button
      await modal.locator("[data-settings-close]").click();
      await expect(modal).toHaveCount(0);

      // Stage routing updated immediately: ArrowRight no longer steps, PageDown does!
      await stagePage.keyboard.press("ArrowRight");
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "0",
      );
      await stagePage.keyboard.press("PageDown");
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "1",
      );
      await stagePage.keyboard.press("ArrowLeft");
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "0",
      );

      // 4. Focus cross-origin <input> inside Session "demo", open standalone Settings via gear icon,
      //    verify Session Focus pauses while open, and restores Session Focus upon closing!
      const sessionHost = stagePage.locator('[data-presentor-session-host="demo"]');
      await expect(sessionHost).toBeVisible();
      await expect(sessionHost).toHaveAttribute("data-active", "true");
      const center = await stagePage.evaluate(() => {
        const host = document.querySelector<HTMLElement>(
          '[data-presentor-session-host="demo"]',
        )!;
        const r = host.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await stagePage.mouse.click(center.x, center.y);
      await expect.poll(() => inputFocused).toBe(true);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "true",
      );

      // Click gear icon -> disengages focused Session input while open
      await settingsBtn.click();
      await expect(modal).toBeVisible();
      await expect.poll(() => inputFocused).toBe(false);

      // Typing in modal input does NOT leak to Session input
      const undoInput = modal.locator('[data-keybinding-input="undo"]');
      await undoInput.fill("U");
      await modal.locator('[data-keybinding-save="undo"]').click();
      expect(typedValue).toBe("");

      // Close via × -> restores Session Focus to demo!
      await modal.locator("[data-settings-close]").click();
      await expect(modal).toHaveCount(0);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "true",
      );
      // Newly bound stage shortcut PageDown is still yielded because Session Focus was restored
      await stagePage.keyboard.press("PageDown");
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "0",
      );

      // Newly recorded Alt+ArrowRight immediately works via Electron before-input-event during Session Focus!
      await sendNativeKeyToStage(electronApp, "Right", ["alt"]);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "1",
      );
      await sendNativeKeyToStage(electronApp, "Left", ["control"]);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "0",
      );
      await stagePage.mouse.click(center.x, center.y);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "true",
      );

      // Re-open standalone Settings via gear icon while Session Focus holds, verify Cmd+K closes it, then Reset Defaults + Escape
      await settingsBtn.click();
      await expect(modal).toBeVisible();
      await sendNativeKeyToStage(electronApp, "k", ["meta"]);
      await expect(modal).toHaveCount(0);
      await expect(stagePage.locator("[data-presentor-palette]")).toHaveCount(0);

      await settingsBtn.click();
      await expect(modal).toBeVisible();
      await modal.locator("[data-settings-reset-defaults]").click();
      await expect(modal.locator('[data-keybinding-chords="forceStepForward"]')).toContainText(
        "Ctrl+ArrowRight",
      );
      await stagePage.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "true",
      );

      // Disengage Session via Cmd+Escape -> returns to Stage Focus and default ArrowRight advances!
      await sendNativeKeyToStage(electronApp, "Escape", ["meta"]);
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-session-focused",
        "false",
      );
      await stagePage.keyboard.press("ArrowRight");
      await expect(stagePage.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-step-index",
        "1",
      );

      // 5. Verify Cmd+K -> Keybinding Settings continues working inside Command Palette with ← Commands
      await sendNativeKeyToStage(electronApp, "k", ["meta"]);
      const palette = stagePage.locator("[data-presentor-palette]");
      await expect(palette).toBeVisible();
      await palette.locator('[data-palette-item][data-command-kind="settings"]').click();
      await expect(palette.locator("[data-palette-back]")).toBeVisible();
      await expect(palette.locator("[data-settings-close]")).toHaveCount(0);
      await palette.locator("[data-palette-back]").click();
      await expect(palette).toHaveAttribute("data-palette-view", "commands");
      await stagePage.keyboard.press("Escape");
      await expect(palette).toHaveCount(0);
    } finally {
      await electronApp.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

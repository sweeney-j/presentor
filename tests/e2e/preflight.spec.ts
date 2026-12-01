import fs from "node:fs/promises";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, _electron as electron } from "@playwright/test";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function reserveFreeLocalPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function isPortFree(port: number): Promise<boolean> {
  const probe = net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", () => resolve());
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    return true;
  } catch {
    return false;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("Electron Present Mode gates the Stage behind Preflight with failure logs & Retry, and terminates managed service process groups on quit", async () => {
  const port = await reserveFreeLocalPort();
  const deckDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-preflight-"));

  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Electron Preflight Gate Deck",
        preflight: {
          script: "node ./check.mjs",
          services: [
            {
              name: "demo-server",
              command: `sh -c "node ./server.mjs ${port}"`,
            },
          ],
          timeoutMs: 5000,
          intervalMs: 50,
        },
        sessions: {
          live: `http://127.0.0.1:${port}/`,
        },
        scenes: ["01-demo.html"],
      }),
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "check.mjs"),
      `
        import fs from "node:fs";
        if (!fs.existsSync("./ready.flag")) {
          process.stderr.write("PreflightBlocked: seed flag missing\\n");
          process.exit(1);
        }
        process.stdout.write("Preflight check OK\\n");
      `,
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "server.mjs"),
      `
        import fs from "node:fs";
        import http from "node:http";
        const port = Number(process.argv[2]);
        fs.writeFileSync("./server.pid", String(process.pid), "utf8");
        const server = http.createServer((_req, res) => {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<html><body><h1>Healthy Target App</h1></body></html>");
        });
        server.listen(port, "127.0.0.1");
      `,
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "01-demo.html"),
      `
        <h1>Unlocked Electron Stage</h1>
        <presentor-session name="live"></presentor-session>
      `,
      "utf8",
    );

    const electronApp = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--deck", deckDir],
    });

    let grandchildPid = 0;
    try {
      const page = await electronApp.firstWindow();

      // Stage must stay locked AND windowed while Preflight failed, surfacing stderr logs, Retry button, and non-overlapping header bar
      await page.waitForSelector('[data-presentor-preflight-gate][data-preflight-status="failed"]');
      expect(await page.locator("[data-presentor-stage]").count()).toBe(0);
      expect(
        await electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.isFullScreen(),
        ),
      ).toBe(false);
      await expect(page.locator("[data-presentor-header-bar]")).toBeVisible();
      await expect(page.locator("[data-presentor-header-title]")).toHaveText(
        "Electron Preflight Gate Deck",
      );
      const preflightLayout = await page.evaluate(() => {
        const header = document
          .querySelector<HTMLElement>("[data-presentor-header-bar]")!
          .getBoundingClientRect();
        const viewport = document
          .querySelector<HTMLElement>("[data-presentor-viewport]")!
          .getBoundingClientRect();
        const gate = document
          .querySelector<HTMLElement>("[data-presentor-preflight-gate]")!
          .getBoundingClientRect();
        return {
          headerHeight: Math.round(header.height),
          headerBottom: Math.round(header.bottom),
          viewportTop: Math.round(viewport.top),
          gateTop: Math.round(gate.top),
        };
      });
      expect(preflightLayout.headerHeight).toBe(38);
      expect(preflightLayout.viewportTop).toBeGreaterThanOrEqual(preflightLayout.headerBottom);
      expect(preflightLayout.gateTop).toBeGreaterThanOrEqual(preflightLayout.headerBottom);
      const preflightSettingsBtn = page.locator("[data-presentor-header-settings]");
      await expect(preflightSettingsBtn).toBeVisible();
      await expect(preflightSettingsBtn).toBeDisabled();
      await preflightSettingsBtn.click({ force: true });
      await expect(page.locator("[data-presentor-settings-modal]")).toHaveCount(0);
      await expect(page.locator("[data-presentor-preflight-logs]")).toContainText(
        "PreflightBlocked: seed flag missing",
      );

      // Fix the check condition and click Retry in the Electron window
      await fs.writeFile(path.join(deckDir, "ready.flag"), "ok", "utf8");
      await page.click("[data-presentor-preflight-retry]");

      // Stage unlocks once script exits 0, service boots, and Session HTTP readiness passes, and automatically enters fullscreen
      await page.waitForSelector("[data-presentor-stage]");
      expect(await page.locator("[data-presentor-preflight-gate]").count()).toBe(0);
      expect(
        await electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.isFullScreen(),
        ),
      ).toBe(true);
      await expect(page.locator("[data-presentor-stage]")).toHaveAttribute(
        "data-fullscreen",
        "true",
      );
      await expect(page.locator("[data-presentor-header-bar]")).toBeHidden();
      await expect(preflightSettingsBtn).toBeEnabled();
      await expect(page.locator("[data-presentor-scene] h1")).toHaveText(
        "Unlocked Electron Stage",
      );

      // Exit fullscreen to windowed mode -> Settings gear button is visible, enabled, and opens standalone Settings modal
      await page.keyboard.press("f");
      await expect(page.locator("[data-presentor-header-bar]")).toBeVisible();
      await expect(preflightSettingsBtn).toBeEnabled();
      await preflightSettingsBtn.click();
      await expect(page.locator("[data-presentor-settings-modal]")).toBeVisible();
      await page.locator("[data-settings-close]").click();
      await expect(page.locator("[data-presentor-settings-modal]")).toHaveCount(0);

      grandchildPid = Number(
        (await fs.readFile(path.join(deckDir, "server.pid"), "utf8")).trim(),
      );
      expect(grandchildPid).toBeGreaterThan(0);
      expect(isPidAlive(grandchildPid)).toBe(true);
      expect(await isPortFree(port)).toBe(false);
    } finally {
      await electronApp.close();
    }

    // Quitting Electron must cleanly terminate the entire managed process group and free the port
    expect(isPidAlive(grandchildPid)).toBe(false);
    expect(await isPortFree(port)).toBe(true);
  } finally {
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

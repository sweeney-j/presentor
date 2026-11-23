import fs from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PresentorRuntime } from "../src/index.js";

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];
const openServers: http.Server[] = [];

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-dev-mode-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return dir;
}

async function reserveFreeLocalPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface TargetAppTestServer {
  readonly origin: string;
  readonly pageLoads: string[];
  getState(route: string): { bootCount: number; counter: number } | undefined;
}

async function startTargetAppServer(): Promise<TargetAppTestServer> {
  const pageLoads: string[] = [];
  const stateByRoute = new Map<string, { bootCount: number; counter: number }>();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname === "/__report") {
      const route = reqUrl.searchParams.get("path") ?? "/";
      stateByRoute.set(route, {
        bootCount: Number(reqUrl.searchParams.get("bootCount") ?? "0"),
        counter: Number(reqUrl.searchParams.get("counter") ?? "0"),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    pageLoads.push(reqUrl.pathname);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body>
    <main data-route="${reqUrl.pathname}">Live ${reqUrl.pathname}</main>
    <script>
      window.__bootCount = (window.__bootCount || 0) + 1;
      window.__counter = 0;
      function report() {
        fetch("/__report?bootCount=" + window.__bootCount + "&counter=" + window.__counter + "&path=" + encodeURIComponent(location.pathname));
      }
      window.addEventListener("message", (event) => {
        if (event.data && event.data.type === "mutate-counter") {
          window.__counter += event.data.delta;
          report();
        } else if (event.data && event.data.type === "ping-report") {
          report();
        }
      });
      report();
    </script>
  </body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.push(server);
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    pageLoads,
    getState: (route) => stateByRoute.get(route),
  };
}

async function waitForHappyDomTasks(): Promise<void> {
  const maybeHappyDom = (window as unknown as { happyDOM?: { waitUntilComplete(): Promise<void> } })
    .happyDOM;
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

describe("PresentorRuntime — Authoring dev mode, Preflight bypass & in-place hot-reload", () => {
  it("skips Preflight by default in dev mode while Present Mode enforces it, allows skipping an in-progress Preflight in dev mode, and supports manual on-demand Preflight re-runs", async () => {
    const port = await reserveFreeLocalPort();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Dev Authoring Deck",
        preflight: {
          script: "node ./scripts/check.mjs",
          services: [
            {
              name: "demo-app",
              command: `sh -c "node ./scripts/server.mjs ${port}"`,
            },
          ],
          timeoutMs: 3000,
          intervalMs: 30,
        },
        sessions: {
          app: `http://127.0.0.1:${port}/`,
        },
        scenes: ["01-intro.html", "02-demo.html"],
      }),
      "scripts/check.mjs": `
        import fs from "node:fs";
        if (fs.existsSync("./slow.flag")) {
          fs.writeFileSync("./slow-pid.txt", String(process.pid), "utf8");
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
        if (!fs.existsSync("./ready.flag")) {
          process.stderr.write("CheckFailed: ready.flag missing\\n");
          process.exit(1);
        }
        process.stdout.write("Preflight check passed\\n");
      `,
      "scripts/server.mjs": `
        import fs from "node:fs";
        import http from "node:http";
        const port = Number(process.argv[2]);
        fs.writeFileSync("./server-pid.txt", String(process.pid), "utf8");
        const server = http.createServer((_req, res) => {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<html><body><h1>Demo Service Up</h1></body></html>");
        });
        server.listen(port, "127.0.0.1");
      `,
      "01-intro.html": `<h1>Authoring Intro</h1>`,
      "02-demo.html": `<presentor-session name="app"></presentor-session>`,
    });

    // 1. Present Mode (`mode: "present"`) strictly enforces Preflight and forbids skipping
    const presentRuntime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(presentRuntime);

    expect(presentRuntime.mode).toBe("present");
    expect(presentRuntime.stageLocked).toBe(true);
    expect(presentRuntime.preflight.status).toBe("failed");
    expect(
      presentRuntime.viewportElement.querySelector("[data-presentor-preflight-skip]"),
    ).toBeNull();
    await expect(presentRuntime.skipPreflight()).rejects.toThrow(/present mode/i);
    expect(presentRuntime.stageLocked).toBe(true);
    await presentRuntime.close();

    // 2. Dev Mode (`mode: "dev"`) skips Preflight by default on startup and mounts the Stage immediately
    const devRuntime = await PresentorRuntime.open(deckDir, { mode: "dev" });
    openRuntimes.push(devRuntime);

    expect(devRuntime.mode).toBe("dev");
    expect(devRuntime.preflight.status).toBe("skipped");
    expect(devRuntime.stageLocked).toBe(false);
    expect(devRuntime.activeScene.element.querySelector("h1")?.textContent).toBe(
      "Authoring Intro",
    );

    // 3. Manually triggering `runPreflight()` on demand while ready.flag is still missing runs Preflight,
    // captures the failure in `runtime.preflight`, and keeps the Stage mounted & navigable in dev mode
    const failedManualRun = await devRuntime.runPreflight();
    expect(failedManualRun.status).toBe("failed");
    expect(failedManualRun.stderr).toContain("CheckFailed: ready.flag missing");
    expect(devRuntime.stageLocked).toBe(false);
    expect(devRuntime.stepForward()).toBe(true);
    expect(devRuntime.activeSceneIndex).toBe(1);

    // 4. Fixing ready.flag and manually re-running `runPreflight()` starts managed services and passes readiness
    await fs.writeFile(path.join(deckDir, "ready.flag"), "ok", "utf8");
    const passedManualRun = await devRuntime.runPreflight();
    expect(passedManualRun.status).toBe("passed");
    expect(passedManualRun.stdout).toContain("Preflight check passed");
    expect(passedManualRun.services[0]?.running).toBe(true);
    expect(passedManualRun.readiness.app?.ready).toBe(true);

    const serverPid = Number(
      (await fs.readFile(path.join(deckDir, "server-pid.txt"), "utf8")).trim(),
    );
    expect(isPidAlive(serverPid)).toBe(true);

    await devRuntime.close();
    expect(isPidAlive(serverPid)).toBe(false);

    // 5. When dev mode starts with `skipPreflight: false` (in-progress Preflight gate),
    // the gate exposes a Skip Preflight button and `skipPreflight()` cancels the slow script & unlocks the Stage
    await fs.writeFile(path.join(deckDir, "slow.flag"), "slow", "utf8");
    const gatedDevRuntime = await PresentorRuntime.open(deckDir, {
      mode: "dev",
      skipPreflight: false,
      awaitPreflight: false,
    });
    openRuntimes.push(gatedDevRuntime);

    expect(gatedDevRuntime.stageLocked).toBe(true);
    expect(gatedDevRuntime.preflight.status).toBe("running");
    const skipBtn = gatedDevRuntime.viewportElement.querySelector<HTMLButtonElement>(
      "[data-presentor-preflight-skip]",
    );
    expect(skipBtn).not.toBeNull();
    expect(skipBtn!.hidden).toBe(false);

    // Wait briefly until slow script spawned and recorded PID, then click Skip Preflight
    let slowPid = 0;
    for (let i = 0; i < 40; i++) {
      try {
        slowPid = Number((await fs.readFile(path.join(deckDir, "slow-pid.txt"), "utf8")).trim());
        if (slowPid > 0) break;
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(slowPid).toBeGreaterThan(0);

    skipBtn!.click();
    const skippedSnapshot = await gatedDevRuntime.waitForPreflight();
    expect(skippedSnapshot.status).toBe("skipped");
    expect(gatedDevRuntime.stageLocked).toBe(false);
    expect(gatedDevRuntime.activeScene.element.querySelector("h1")?.textContent).toBe(
      "Authoring Intro",
    );
    expect(isPidAlive(slowPid)).toBe(false);
  });

  it("registers inline Scene <presentor-session name='...' src='...'> in deck.sessions for Preflight readiness and exposes 'Run Preflight' in the Cmd+K Command Palette in dev mode", async () => {
    const inlinePort = await reserveFreeLocalPort();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Inline Session & Dev Palette Preflight Deck",
        preflight: {
          services: [
            {
              name: "inline-service",
              command: `node ./scripts/inline-server.mjs ${inlinePort}`,
            },
          ],
          timeoutMs: 3000,
          intervalMs: 30,
        },
        scenes: ["01-inline.html"],
      }),
      "scripts/inline-server.mjs": `
        import http from "node:http";
        const port = Number(process.argv[2]);
        const server = http.createServer((_req, res) => {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<html><body><h1>Inline Ready</h1></body></html>");
        });
        server.listen(port, "127.0.0.1");
      `,
      "01-inline.html": `
        <h1>Inline Session Scene</h1>
        <presentor-session name="inline-app" src="http://127.0.0.1:${inlinePort}/ready" viewport="390x844"></presentor-session>
      `,
    });

    const devRuntime = await PresentorRuntime.open(deckDir, { mode: "dev" });
    openRuntimes.push(devRuntime);

    // Inline <presentor-session> declared only in Scene HTML is registered in deck.sessions
    expect(devRuntime.deck.sessions["inline-app"]).toEqual({
      name: "inline-app",
      url: `http://127.0.0.1:${inlinePort}/ready`,
      viewport: { width: 390, height: 844 },
    });
    expect(devRuntime.preflight.status).toBe("skipped");

    // Open Cmd+K in dev mode -> filter "run preflight" -> Enter triggers Preflight & verifies inline-app readiness!
    devRuntime.pressKey("Cmd+K");
    for (const ch of "run preflight") {
      devRuntime.pressKey(ch);
    }
    const runItem = devRuntime.paletteElement!.querySelector<HTMLElement>(
      '[data-palette-item][data-command-kind="run-preflight"]',
    );
    expect(runItem).not.toBeNull();
    expect(runItem!.textContent).toContain("Run Preflight");

    devRuntime.pressKey("Enter");
    expect(devRuntime.paletteOpen).toBe(false);

    const completed = await vi.waitFor(async () => {
      const snap = await devRuntime.waitForPreflight();
      expect(snap.status).toBe("passed");
      return snap;
    });
    expect(completed.readiness["inline-app"]?.ready).toBe(true);
    await devRuntime.close();
    openRuntimes.pop();

    // In Present Mode, Preflight runs automatically on startup (verifying inline-app) and Cmd+K does NOT show dev-only "Run Preflight"
    const presentRuntime = await PresentorRuntime.open(deckDir, { mode: "present" });
    openRuntimes.push(presentRuntime);
    expect(presentRuntime.preflight.status).toBe("passed");
    expect(presentRuntime.preflight.readiness["inline-app"]?.ready).toBe(true);
    presentRuntime.pressKey("Cmd+K");
    expect(
      presentRuntime.paletteElement!.querySelector('[data-command-kind="run-preflight"]'),
    ).toBeNull();
  });

  it("hot-reloads edited Scene HTML, scoped CSS, linked stylesheets, imported ES modules, and deck.json in place while preserving/clamping Step index with { instant: true }", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Hot Reload Authoring Deck",
        scenes: ["01-opening.html", "scenes/02-feature.html"],
      }),
      "01-opening.html": `
        <h1>Opening Scene</h1>
        <script type="module">
          export default function (scene) {
            scene.root.setAttribute("data-opening-mounts", String(Number(scene.root.getAttribute("data-opening-mounts") || "0") + 1));
            scene.step({
              enter() {
                scene.root.setAttribute("data-opening-done", "yes");
              },
            });
          }
        </script>
      `,
      "scenes/feature.css": `
        .badge { color: rgb(239, 68, 68); }
      `,
      "scenes/label-helper.js": `
        export function formatStepLabel(n) {
          return "v1-step-" + n;
        }
      `,
      "scenes/02-feature.html": `
        <link rel="stylesheet" href="./feature.css" />
        <style>
          h2 {
            color: rgb(59, 130, 246);
            transition: opacity 300ms ease;
          }
        </style>
        <h2>Feature Draft v1</h2>
        <span class="badge">Alpha</span>
        <div class="step-state">base</div>
        <script type="module">
          import { formatStepLabel } from "./label-helper.js";
          export default function (scene) {
            const stateEl = scene.querySelector(".step-state");
            const logInstant = [];
            scene.step({
              enter({ instant }) {
                logInstant.push("1:" + instant);
                scene.root.setAttribute("data-replay-log", logInstant.join(","));
                stateEl.textContent = formatStepLabel(1);
              },
              back() {
                stateEl.textContent = "base";
              },
            });
            scene.step({
              bookmark: "Feature Deep Dive",
              enter({ instant }) {
                logInstant.push("2:" + instant);
                scene.root.setAttribute("data-replay-log", logInstant.join(","));
                stateEl.textContent = formatStepLabel(2);
              },
              back() {
                stateEl.textContent = formatStepLabel(1);
              },
            });
            scene.step({
              enter({ instant }) {
                logInstant.push("3:" + instant);
                scene.root.setAttribute("data-replay-log", logInstant.join(","));
                stateEl.textContent = formatStepLabel(3);
              },
              back() {
                stateEl.textContent = formatStepLabel(2);
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, { mode: "dev" });
    openRuntimes.push(runtime);

    // Advance from Scene 0 -> Scene 0 Step 1 -> Scene 1 base -> Scene 1 Step 1 -> Scene 1 Step 2
    runtime.pressKey("ArrowRight");
    runtime.pressKey("ArrowRight");
    runtime.pressKey("ArrowRight");
    runtime.pressKey("ArrowRight");

    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.id).toBe("02-feature");
    expect(runtime.activeScene.activeStepIndex).toBe(2);
    expect(runtime.activeScene.stepCount).toBe(3);
    expect(runtime.activeScene.element.querySelector("h2")?.textContent).toBe("Feature Draft v1");
    expect(runtime.activeScene.element.querySelector(".step-state")?.textContent).toBe("v1-step-2");
    expect(window.getComputedStyle(runtime.activeScene.element.querySelector("h2")!).color).toBe(
      "rgb(59, 130, 246)",
    );
    expect(
      window.getComputedStyle(runtime.activeScene.element.querySelector(".badge")!).color,
    ).toBe("rgb(239, 68, 68)");

    const openingElBefore = runtime.scenes[0]!.element;
    expect(openingElBefore.getAttribute("data-opening-mounts")).toBe("1");
    expect(openingElBefore.getAttribute("data-opening-done")).toBe("yes");

    // 1. Edit `scenes/02-feature.html` markup, scoped <style>, and Step/Bookmark definitions while at Step 2
    await fs.writeFile(
      path.join(deckDir, "scenes/02-feature.html"),
      `
        <link rel="stylesheet" href="./feature.css" />
        <style>
          h2 {
            color: rgb(16, 185, 129);
            transition: opacity 300ms ease;
          }
        </style>
        <h2>Feature Iterated v2</h2>
        <span class="badge">Beta</span>
        <div class="step-state">base-v2</div>
        <script type="module">
          import { formatStepLabel } from "./label-helper.js";
          export default function (scene) {
            const stateEl = scene.querySelector(".step-state");
            const logInstant = [];
            scene.step({
              enter({ instant }) {
                logInstant.push("1:" + instant);
                scene.root.setAttribute("data-replay-log", logInstant.join(","));
                stateEl.textContent = "updated-" + formatStepLabel(1);
              },
              back() {
                stateEl.textContent = "base-v2";
              },
            });
            scene.step({
              bookmark: "Updated Checkpoint",
              enter({ instant }) {
                logInstant.push("2:" + instant);
                scene.root.setAttribute("data-replay-log", logInstant.join(","));
                stateEl.textContent = "updated-" + formatStepLabel(2);
              },
              back() {
                stateEl.textContent = "updated-" + formatStepLabel(1);
              },
            });
            scene.step({
              enter({ instant }) {
                logInstant.push("3:" + instant);
                scene.root.setAttribute("data-replay-log", logInstant.join(","));
                stateEl.textContent = "updated-" + formatStepLabel(3);
              },
              back() {
                stateEl.textContent = "updated-" + formatStepLabel(2);
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.activeScene.element.querySelector("h2")?.textContent).toBe(
        "Feature Iterated v2",
      );
    });

    // Preserved Scene 1 & Step 2, re-applied Steps 1..2 with `{ instant: true }`, updated scoped CSS & Bookmarks, and left Scene 0 untouched!
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(2);
    expect(runtime.activeScene.element.querySelector(".step-state")?.textContent).toBe(
      "updated-v1-step-2",
    );
    expect(runtime.activeScene.element.getAttribute("data-replay-log")).toBe("1:true,2:true");
    expect(window.getComputedStyle(runtime.activeScene.element.querySelector("h2")!).color).toBe(
      "rgb(16, 185, 129)",
    );
    expect(runtime.bookmarks.map((b) => b.name)).toEqual(["Updated Checkpoint"]);
    expect(runtime.scenes[0]!.element).toBe(openingElBefore);
    expect(openingElBefore.getAttribute("data-opening-mounts")).toBe("1");

    // 2. Edit linked stylesheet `scenes/feature.css` and imported ES module `scenes/label-helper.js`
    await fs.writeFile(
      path.join(deckDir, "scenes/feature.css"),
      `.badge { color: rgb(168, 85, 247); }`,
      "utf8",
    );
    await vi.waitFor(() => {
      expect(
        window.getComputedStyle(runtime.activeScene.element.querySelector(".badge")!).color,
      ).toBe("rgb(168, 85, 247)");
    });

    await fs.writeFile(
      path.join(deckDir, "scenes/label-helper.js"),
      `export function formatStepLabel(n) { return "helperV2-step-" + n; }`,
      "utf8",
    );
    await vi.waitFor(() => {
      expect(runtime.activeScene.element.querySelector(".step-state")?.textContent).toBe(
        "updated-helperV2-step-2",
      );
    });

    // Stepping forward to Step 3 executes the newly hot-reloaded Step 3 hook smoothly (`{ instant: false }`)
    runtime.pressKey("ArrowRight");
    expect(runtime.activeScene.activeStepIndex).toBe(3);
    expect(runtime.activeScene.element.querySelector(".step-state")?.textContent).toBe(
      "updated-helperV2-step-3",
    );

    // 3. Edit `scenes/02-feature.html` so it now has ONLY 1 Step (fewer than activeStepIndex === 3):
    // must clamp safely to Step 1 and re-apply Step 1 with `{ instant: true }`!
    await fs.writeFile(
      path.join(deckDir, "scenes/02-feature.html"),
      `
        <h2>Clamped Feature v3</h2>
        <div class="step-state">base-v3</div>
        <script type="module">
          export default function (scene) {
            const stateEl = scene.querySelector(".step-state");
            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-clamped-instant", String(instant));
                stateEl.textContent = "clamped-to-step-1";
              },
              back() {
                stateEl.textContent = "base-v3";
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.activeScene.element.querySelector("h2")?.textContent).toBe(
        "Clamped Feature v3",
      );
    });
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.stepCount).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(runtime.activeScene.element.querySelector(".step-state")?.textContent).toBe(
      "clamped-to-step-1",
    );
    expect(runtime.activeScene.element.getAttribute("data-clamped-instant")).toBe("true");

    // 4. Edit `deck.json` to update title and insert a new Scene at the beginning:
    // active Scene ("02-feature") stays active at its new Scene index (2) and preserved Step (1)!
    await fs.writeFile(
      path.join(deckDir, "00-preface.html"),
      `<h1>New Preface Scene</h1>`,
      "utf8",
    );
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Renamed Dev Deck",
        scenes: ["00-preface.html", "01-opening.html", "scenes/02-feature.html"],
      }),
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.deck.title).toBe("Renamed Dev Deck");
      expect(runtime.deck.sceneCount).toBe(3);
    });
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeScene.id).toBe("02-feature");
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(runtime.scenes[0]?.element.querySelector("h1")?.textContent).toBe("New Preface Scene");
  });

  it("does not watch or hot-reload files when opened in Present Mode", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-present.html"],
      }),
      "01-present.html": `<h1>Immutable Present Scene</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, { mode: "present" });
    openRuntimes.push(runtime);

    await fs.writeFile(path.join(deckDir, "01-present.html"), `<h1>Edited On Disk</h1>`, "utf8");
    await new Promise((r) => setTimeout(r, 120));

    expect(runtime.activeScene.element.querySelector("h1")?.textContent).toBe(
      "Immutable Present Scene",
    );
  });

  it("keeps active <presentor-session> frames and in-page state alive across Scene and manifest hot-reloads unless that Session's declared initial config in deck.json changed", async () => {
    const targetApp = await startTargetAppServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Session Persistence Dev Deck",
        sessions: {
          dashboard: {
            url: `${targetApp.origin}/dashboard`,
            viewport: "1440x900",
          },
          worker: {
            url: `${targetApp.origin}/worker`,
            viewport: "1440x900",
          },
        },
        scenes: ["01-live.html"],
      }),
      "01-live.html": `
        <style>
          .dash-slot {
            position: absolute;
            left: 100px;
            top: 80px;
            width: 720px;
            height: 450px;
            border-radius: 12px;
          }
          .dash-slot.zoomed {
            left: 240px;
            top: 90px;
            width: 1440px;
            height: 900px;
            border-radius: 24px;
          }
          .worker-slot {
            position: absolute;
            left: 900px;
            top: 80px;
            width: 720px;
            height: 450px;
          }
        </style>
        <h1>Live Split v1</h1>
        <presentor-session class="dash-slot" name="dashboard"></presentor-session>
        <presentor-session class="worker-slot" name="worker"></presentor-session>
        <script type="module">
          export default function (scene) {
            const slot = scene.querySelector(".dash-slot");
            scene.step({
              enter() {
                slot.classList.add("zoomed");
              },
              back() {
                slot.classList.remove("zoomed");
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      mode: "dev",
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    const initialDash = runtime.getSession("dashboard")!;
    const initialWorker = runtime.getSession("worker")!;
    const dashHostBefore = initialDash.hostElement;
    const dashFrameBefore = initialDash.frameElement;
    const workerFrameBefore = initialWorker.frameElement;

    expect(targetApp.pageLoads).toEqual(["/dashboard", "/worker"]);

    // Mutate live in-page state in both Sessions and advance to Step 1
    dashFrameBefore.contentWindow!.postMessage({ type: "mutate-counter", delta: 42 }, "*");
    workerFrameBefore.contentWindow!.postMessage({ type: "mutate-counter", delta: 9 }, "*");
    await new Promise((r) => setTimeout(r, 25));
    await waitForHappyDomTasks();
    expect(targetApp.getState("/dashboard")).toEqual({ bootCount: 1, counter: 42 });
    expect(targetApp.getState("/worker")).toEqual({ bootCount: 1, counter: 9 });

    runtime.pressKey("ArrowRight");
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(runtime.getSession("dashboard")!.geometry).toMatchObject({
      x: 240,
      y: 90,
      width: 1440,
      height: 900,
      scale: 1,
      borderRadius: "24px",
    });

    // 1. Hot-reload `01-live.html` changing markup, slot CSS, and slot `viewport="390x844"` at Step 1:
    // neither Session reloads, and Step 1 is re-applied immediately!
    await fs.writeFile(
      path.join(deckDir, "01-live.html"),
      `
        <style>
          .dash-slot {
            position: absolute;
            left: 100px;
            top: 80px;
            width: 390px;
            height: 844px;
          }
          .dash-slot.zoomed {
            left: 400px;
            top: 118px;
            width: 390px;
            height: 844px;
            border-radius: 32px;
          }
          .worker-slot {
            position: absolute;
            left: 960px;
            top: 100px;
            width: 720px;
            height: 450px;
          }
        </style>
        <h1>Live Split v2 Mobile</h1>
        <presentor-session class="dash-slot" name="dashboard" viewport="390x844"></presentor-session>
        <presentor-session class="worker-slot" name="worker"></presentor-session>
        <script type="module">
          export default function (scene) {
            const slot = scene.querySelector(".dash-slot");
            scene.step({
              enter() {
                slot.classList.add("zoomed");
              },
              back() {
                slot.classList.remove("zoomed");
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.activeScene.element.querySelector("h1")?.textContent).toBe(
        "Live Split v2 Mobile",
      );
    });

    const dashAfterSceneEdit = runtime.getSession("dashboard")!;
    expect(dashAfterSceneEdit.hostElement).toBe(dashHostBefore);
    expect(dashAfterSceneEdit.frameElement).toBe(dashFrameBefore);
    expect(runtime.getSession("worker")!.frameElement).toBe(workerFrameBefore);
    expect(dashAfterSceneEdit.viewport).toEqual({ width: 390, height: 844 });
    expect(dashAfterSceneEdit.geometry).toMatchObject({
      x: 400,
      y: 118,
      width: 390,
      height: 844,
      viewportWidth: 390,
      viewportHeight: 844,
      scale: 1,
      borderRadius: "32px",
    });
    expect(targetApp.pageLoads).toEqual(["/dashboard", "/worker"]);

    dashFrameBefore.contentWindow!.postMessage({ type: "ping-report" }, "*");
    await new Promise((r) => setTimeout(r, 25));
    await waitForHappyDomTasks();
    expect(targetApp.getState("/dashboard")).toEqual({ bootCount: 1, counter: 42 });

    // 2. Edit `deck.json` changing ONLY `worker`'s declared initial config (new URL + mobile viewport),
    // leaving `dashboard`'s config identical: ONLY `worker` reloads while `dashboard` stays untouched!
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Session Persistence Dev Deck Updated",
        sessions: {
          dashboard: {
            url: `${targetApp.origin}/dashboard`,
            viewport: "1440x900",
          },
          worker: {
            url: `${targetApp.origin}/worker-v2`,
            viewport: "390x844",
          },
        },
        scenes: ["01-live.html"],
      }),
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.deck.title).toBe("Session Persistence Dev Deck Updated");
      expect(runtime.getSession("worker")?.url).toBe(`${targetApp.origin}/worker-v2`);
    });
    await waitForHappyDomTasks();

    // `dashboard` was NOT torn down or reloaded
    expect(runtime.getSession("dashboard")!.frameElement).toBe(dashFrameBefore);
    dashFrameBefore.contentWindow!.postMessage({ type: "ping-report" }, "*");
    await new Promise((r) => setTimeout(r, 25));
    await waitForHappyDomTasks();
    expect(targetApp.getState("/dashboard")).toEqual({ bootCount: 1, counter: 42 });

    // `worker` WAS reloaded onto `/worker-v2` at its new default 390x844 viewport
    const workerAfterManifestEdit = runtime.getSession("worker")!;
    expect(workerAfterManifestEdit.frameElement).not.toBe(workerFrameBefore);
    expect(workerAfterManifestEdit.defaultViewport).toEqual({ width: 390, height: 844 });
    expect(workerAfterManifestEdit.viewport).toEqual({ width: 390, height: 844 });
    expect(targetApp.pageLoads).toEqual(["/dashboard", "/worker", "/worker-v2"]);
    expect(targetApp.getState("/worker-v2")).toEqual({ bootCount: 1, counter: 0 });
  });

  it("surfaces Scene JS syntax errors, module runtime errors, missing imports, and invalid deck.json in a non-crashing [data-presentor-dev-error] overlay that clears automatically once fixed and saved", async () => {
    const targetApp = await startTargetAppServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Resilient Dev Error Deck",
        sessions: {
          live: `${targetApp.origin}/resilient`,
        },
        scenes: ["01-intro.html", "02-authoring.html"],
      }),
      "01-intro.html": `<h1>Intro</h1>`,
      "02-authoring.html": `
        <h2>Clean Scene v1</h2>
        <div class="status">step-0</div>
        <presentor-session name="live"></presentor-session>
        <script type="module">
          export default function (scene) {
            const status = scene.querySelector(".status");
            scene.step({
              enter() {
                status.textContent = "step-1-ok";
              },
              back() {
                status.textContent = "step-0";
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, { mode: "dev" });
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    // Advance to Scene 1, Step 1 and mutate live Session state
    runtime.pressKey("ArrowRight");
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(runtime.activeScene.element.querySelector(".status")?.textContent).toBe("step-1-ok");
    expect(runtime.devError).toBeNull();
    expect(runtime.stageElement.querySelector("[data-presentor-dev-error]")).toBeNull();

    const liveFrame = runtime.getSession("live")!.frameElement;
    liveFrame.contentWindow!.postMessage({ type: "mutate-counter", delta: 17 }, "*");
    await new Promise((r) => setTimeout(r, 25));
    await waitForHappyDomTasks();

    // 1. Save a JS SyntaxError in `02-authoring.html` <script type="module">
    await fs.writeFile(
      path.join(deckDir, "02-authoring.html"),
      `
        <h2>Broken Syntax Scene</h2>
        <presentor-session name="live"></presentor-session>
        <script type="module">
          export default function (scene) {
            const brokenSyntax = ;
          }
        </script>
      `,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.devError).not.toBeNull();
    });

    const syntaxOverlay = runtime.stageElement.querySelector<HTMLElement>(
      "[data-presentor-dev-error]",
    );
    expect(syntaxOverlay).not.toBeNull();
    expect(syntaxOverlay!.textContent).toContain("02-authoring");
    // Active Scene/Step position and previous working DOM + live Session remain intact underneath!
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(runtime.activeScene.element.querySelector("h2")?.textContent).toBe("Clean Scene v1");
    expect(runtime.getSession("live")!.frameElement).toBe(liveFrame);

    // 2. Save a runtime evaluation error inside `export default function(scene)` -> overlay updates with runtime error
    await fs.writeFile(
      path.join(deckDir, "02-authoring.html"),
      `
        <h2>Broken Evaluation Scene</h2>
        <presentor-session name="live"></presentor-session>
        <script type="module">
          export default function () {
            throw new Error("CustomHookRegistrationBoom");
          }
        </script>
      `,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.devError?.message).toContain("CustomHookRegistrationBoom");
    });
    expect(
      runtime.stageElement.querySelector("[data-presentor-dev-error]")?.textContent,
    ).toContain("CustomHookRegistrationBoom");

    // 3. Fix `02-authoring.html` and save -> overlay clears automatically and Scene updates at Step 1!
    await fs.writeFile(
      path.join(deckDir, "02-authoring.html"),
      `
        <h2>Recovered Scene v2</h2>
        <div class="status">step-0-v2</div>
        <presentor-session name="live"></presentor-session>
        <script type="module">
          export default function (scene) {
            const status = scene.querySelector(".status");
            scene.step({
              enter() {
                status.textContent = "step-1-recovered";
              },
              back() {
                status.textContent = "step-0-v2";
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.devError).toBeNull();
    });
    expect(runtime.stageElement.querySelector("[data-presentor-dev-error]")).toBeNull();
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(runtime.activeScene.element.querySelector("h2")?.textContent).toBe("Recovered Scene v2");
    expect(runtime.activeScene.element.querySelector(".status")?.textContent).toBe(
      "step-1-recovered",
    );

    // 4. Save malformed JSON in `deck.json` -> surfaces manifest error overlay without crashing, then auto-clears on fix!
    await fs.writeFile(path.join(deckDir, "deck.json"), `{ "title": "Broken JSON", `, "utf8");

    await vi.waitFor(() => {
      expect(runtime.devError).not.toBeNull();
    });
    expect(
      runtime.stageElement.querySelector("[data-presentor-dev-error]")?.textContent,
    ).toContain("deck.json");

    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Recovered Manifest Deck",
        sessions: {
          live: `${targetApp.origin}/resilient`,
        },
        scenes: ["01-intro.html", "02-authoring.html"],
      }),
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.devError).toBeNull();
      expect(runtime.deck.title).toBe("Recovered Manifest Deck");
    });
    expect(runtime.stageElement.querySelector("[data-presentor-dev-error]")).toBeNull();
    expect(runtime.getSession("live")!.frameElement).toBe(liveFrame);
    expect(targetApp.pageLoads).toEqual(["/resilient"]);
    expect(targetApp.getState("/resilient")).toEqual({ bootCount: 1, counter: 17 });

    // 5. Reference a not-yet-created ES module `./new-helper.js` -> surfaces error overlay,
    // and creating `./new-helper.js` directly auto-reloads and clears the overlay!
    await fs.writeFile(
      path.join(deckDir, "02-authoring.html"),
      `
        <h2>Awaiting Helper Module</h2>
        <div class="status">base</div>
        <presentor-session name="live"></presentor-session>
        <script type="module">
          import { nextStatus } from "./new-helper.js";
          export default function (scene) {
            const status = scene.querySelector(".status");
            scene.step({
              enter() {
                status.textContent = nextStatus();
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.devError).not.toBeNull();
    });
    expect(
      runtime.stageElement.querySelector("[data-presentor-dev-error]")?.textContent,
    ).toContain("new-helper.js");

    await fs.writeFile(
      path.join(deckDir, "new-helper.js"),
      `export function nextStatus() { return "loaded-from-created-module"; }`,
      "utf8",
    );

    await vi.waitFor(() => {
      expect(runtime.devError).toBeNull();
    });
    expect(runtime.stageElement.querySelector("[data-presentor-dev-error]")).toBeNull();
    expect(runtime.activeScene.element.querySelector(".status")?.textContent).toBe(
      "loaded-from-created-module",
    );
  });
});

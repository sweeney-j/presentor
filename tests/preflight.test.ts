import fs from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PresentorRuntime } from "../src/index.js";

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];
const openServers: http.Server[] = [];

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-preflight-"));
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

describe("PresentorRuntime — Mandatory Preflight startup gate & managed service lifecycle", () => {
  it("blocks access to the Stage while a configured one-shot Preflight script is running, streams command output, and unlocks the Stage once it exits 0", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "One-Shot Preflight Deck",
        preflight: {
          script: "node ./scripts/setup.mjs",
        },
        scenes: ["01-opening.html", "02-next.html"],
      }),
      "scripts/setup.mjs": `
        import fs from "node:fs";
        process.stdout.write("running migrations...\\n");
        process.stderr.write("notice: seeding demo tenant\\n");
        await new Promise((resolve) => setTimeout(resolve, 120));
        fs.writeFileSync("./seeded.txt", "ok", "utf8");
        process.stdout.write("migrations complete\\n");
      `,
      "01-opening.html": `<h1>Opening After Preflight</h1>`,
      "02-next.html": `<h1>Second Scene</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      awaitPreflight: false,
    });
    openRuntimes.push(runtime);

    // Immediately after open (before Preflight script finishes), Stage must be locked
    expect(runtime.stageLocked).toBe(true);
    expect(runtime.preflight.status).toBe("running");
    expect(runtime.viewportElement.querySelector("[data-presentor-preflight-gate]")).not.toBeNull();
    expect(runtime.viewportElement.querySelector("[data-presentor-stage]")).toBeNull();
    expect(runtime.scenes).toEqual([]);

    // Navigation attempts while locked are blocked
    expect(runtime.stepForward()).toBe(false);
    runtime.pressKey("ArrowRight");
    expect(runtime.stageLocked).toBe(true);

    // Wait for Preflight to finish and unlock the Stage
    const finalState = await runtime.waitForPreflight();
    expect(finalState.status).toBe("passed");
    expect(runtime.stageLocked).toBe(false);
    expect(runtime.preflight.status).toBe("passed");
    expect(runtime.preflight.stdout).toContain("running migrations...");
    expect(runtime.preflight.stdout).toContain("migrations complete");
    expect(runtime.preflight.stderr).toContain("notice: seeding demo tenant");

    const seededMarker = await fs.readFile(path.join(deckDir, "seeded.txt"), "utf8");
    expect(seededMarker).toBe("ok");

    // Gate UI is replaced by the mounted Stage at Scene 0
    expect(runtime.viewportElement.querySelector("[data-presentor-preflight-gate]")).toBeNull();
    expect(runtime.viewportElement.querySelector("[data-presentor-stage]")).not.toBeNull();
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.element.querySelector("h1")?.textContent).toBe(
      "Opening After Preflight",
    );

    // Navigation now works normally
    expect(runtime.stepForward()).toBe(true);
    expect(runtime.activeSceneIndex).toBe(1);
  });

  it("keeps the Stage locked when the one-shot script exits non-zero, surfaces failing stdout/stderr logs without starting background services, and unlocks when retried after fixing", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Broken Setup Deck",
        preflight: {
          script: "node ./scripts/verify.mjs",
          services: [
            {
              name: "should-not-start",
              command: "node ./scripts/record-service-start.mjs",
            },
          ],
        },
        scenes: ["01-main.html"],
      }),
      "scripts/verify.mjs": `
        import fs from "node:fs";
        process.stdout.write("checking schema version...\\n");
        if (!fs.existsSync("./db-ready.flag")) {
          process.stderr.write("FATAL: database migration 004_users missing\\n");
          process.exit(42);
        }
        process.stdout.write("schema verified!\\n");
      `,
      "scripts/record-service-start.mjs": `
        import fs from "node:fs";
        fs.writeFileSync("./service-started.flag", "started", "utf8");
        setInterval(() => {}, 1000);
      `,
      "01-main.html": `<h1>Verified Demo</h1>`,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    // Stage remains locked with captured stdout + stderr and retry button visible
    expect(runtime.stageLocked).toBe(true);
    expect(runtime.preflight.status).toBe("failed");
    expect(runtime.preflight.failureKind).toBe("script-exit");
    expect(runtime.preflight.scriptExitCode).toBe(42);
    expect(runtime.preflight.stdout).toContain("checking schema version...");
    expect(runtime.preflight.stderr).toContain("FATAL: database migration 004_users missing");

    const logsEl = runtime.viewportElement.querySelector<HTMLElement>(
      "[data-presentor-preflight-logs]",
    );
    const retryBtn = runtime.viewportElement.querySelector<HTMLButtonElement>(
      "[data-presentor-preflight-retry]",
    );
    expect(logsEl?.textContent).toContain("checking schema version...");
    expect(logsEl?.textContent).toContain("FATAL: database migration 004_users missing");
    expect(retryBtn).not.toBeNull();
    expect(retryBtn!.hidden).toBe(false);
    expect(runtime.viewportElement.querySelector("[data-presentor-stage]")).toBeNull();
    expect(runtime.stepForward()).toBe(false);

    // Background service must NOT have been spawned when one-shot check failed
    await expect(fs.access(path.join(deckDir, "service-started.flag"))).rejects.toThrow();

    // Fix the missing flag and click Retry button (and await waitForPreflight)
    await fs.writeFile(path.join(deckDir, "db-ready.flag"), "ok", "utf8");
    retryBtn!.click();
    const retried = await runtime.waitForPreflight();

    expect(retried.status).toBe("passed");
    expect(retried.runCount).toBe(2);
    expect(runtime.stageLocked).toBe(false);
    expect(runtime.viewportElement.querySelector("[data-presentor-stage]")).not.toBeNull();
    expect(runtime.activeScene.element.querySelector("h1")?.textContent).toBe("Verified Demo");
  });

  it("spawns long-running background services in a managed OS process group, polls HTTP readiness on declared Sessions until healthy, and terminates the entire process tree (freeing ports) on close", async () => {
    const port = await reserveFreeLocalPort();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Managed Service & Readiness Deck",
        preflight: {
          script: "node ./scripts/seed.mjs",
          services: [
            {
              name: "target-web",
              // Spawn via a shell wrapper (`sh -c ...`) so the actual HTTP server is a grandchild process in the same PGID
              command: `sh -c "node ./scripts/dev-server.mjs ${port}"`,
            },
          ],
          timeoutMs: 5000,
          intervalMs: 40,
        },
        sessions: {
          web: {
            url: `http://127.0.0.1:${port}/dashboard`,
            viewport: "1440x900",
          },
        },
        scenes: ["01-live.html"],
      }),
      "scripts/seed.mjs": `
        import fs from "node:fs";
        fs.writeFileSync("./seed.json", JSON.stringify({ tenant: "acme-prod" }), "utf8");
      `,
      "scripts/dev-server.mjs": `
        import fs from "node:fs";
        import http from "node:http";

        const port = Number(process.argv[2]);
        fs.writeFileSync("./grandchild.pid", String(process.pid), "utf8");

        let probeCount = 0;
        const seed = JSON.parse(fs.readFileSync("./seed.json", "utf8"));

        // Simulate realistic dev server boot delay + initial 503 warm-up response before 200 healthy
        setTimeout(() => {
          const server = http.createServer((req, res) => {
            probeCount += 1;
            if (probeCount === 1) {
              res.writeHead(503, { "Content-Type": "text/plain" });
              res.end("warming up bundle");
              return;
            }
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end("<html><body><h2 id='tenant'>" + seed.tenant + "</h2></body></html>");
          });
          server.listen(port, "127.0.0.1", () => {
            process.stdout.write("dev-server listening on " + port + "\\n");
          });
        }, 120);
      `,
      "01-live.html": `
        <presentor-session name="web"></presentor-session>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    expect(runtime.stageLocked).toBe(false);
    expect(runtime.preflight.status).toBe("passed");
    expect(runtime.preflight.services).toHaveLength(1);
    expect(runtime.preflight.services[0]?.name).toBe("target-web");
    expect(runtime.preflight.services[0]?.running).toBe(true);
    expect(runtime.preflight.readiness.web).toMatchObject({
      sessionName: "web",
      url: `http://127.0.0.1:${port}/dashboard`,
      ready: true,
      statusCode: 200,
    });
    expect(runtime.preflight.readiness.web!.attempts).toBeGreaterThanOrEqual(2);

    const shellPid = runtime.preflight.services[0]!.pid!;
    const grandchildPid = Number(
      (await fs.readFile(path.join(deckDir, "grandchild.pid"), "utf8")).trim(),
    );
    expect(grandchildPid).toBeGreaterThan(0);
    expect(isPidAlive(grandchildPid)).toBe(true);
    expect(await isPortFree(port)).toBe(false);

    // Closing the Deck must terminate BOTH the shell wrapper and the grandchild HTTP server and free the port
    await runtime.close();

    expect(isPidAlive(shellPid)).toBe(false);
    expect(isPidAlive(grandchildPid)).toBe(false);
    expect(await isPortFree(port)).toBe(true);
  });

  it("enforces HTTP readiness on declared Session URLs in Present Mode even when deck.json has no preflight script, locking on timeout and unlocking on retry", async () => {
    const port = await reserveFreeLocalPort();
    // Note: NO `preflight` field in deck.json at all!
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Scriptless Session Readiness Deck",
        sessions: {
          catalog: `http://127.0.0.1:${port}/catalog`,
        },
        scenes: ["01-catalog.html"],
      }),
      "01-catalog.html": `<presentor-session name="catalog"></presentor-session>`,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      preflightTimeoutMs: 220,
      preflightIntervalMs: 35,
    });
    openRuntimes.push(runtime);

    // Because nothing is listening on `port`, Present Mode refuses to unlock the Stage
    expect(runtime.stageLocked).toBe(true);
    expect(runtime.preflight.status).toBe("failed");
    expect(runtime.preflight.failureKind).toBe("readiness-timeout");
    expect(runtime.preflight.error).toContain("catalog");
    expect(runtime.preflight.error).toContain(`http://127.0.0.1:${port}/catalog`);
    expect(runtime.preflight.readiness.catalog?.ready).toBe(false);
    expect(runtime.preflight.readiness.catalog?.attempts).toBeGreaterThanOrEqual(2);

    const gateLogs =
      runtime.viewportElement.querySelector("[data-presentor-preflight-logs]")?.textContent ?? "";
    expect(gateLogs).toContain(`http://127.0.0.1:${port}/catalog`);
    expect(runtime.viewportElement.querySelector("[data-presentor-stage]")).toBeNull();

    // Now start the Target App HTTP server on `port` and retry Preflight
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body><h1>Catalog Ready</h1></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
    openServers.push(server);

    const retried = await runtime.retryPreflight();
    expect(retried.status).toBe("passed");
    expect(runtime.stageLocked).toBe(false);
    expect(runtime.preflight.readiness.catalog?.ready).toBe(true);
    expect(runtime.getSession("catalog")?.visible).toBe(true);
  });

  it("locks the Stage immediately when a managed background service crashes during startup, surfaces its stderr logs, and terminates sibling services so ports do not leak across retries", async () => {
    const healthyPort = await reserveFreeLocalPort();
    const crashingPort = await reserveFreeLocalPort();

    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Service Crash Recovery Deck",
        preflight: {
          services: {
            "healthy-api": `sh -c "node ./scripts/healthy-api.mjs ${healthyPort}"`,
            "flaky-worker": `node ./scripts/flaky-worker.mjs ${crashingPort}`,
          },
          timeoutMs: 8000,
          intervalMs: 40,
        },
        sessions: {
          api: `http://127.0.0.1:${healthyPort}/`,
          worker: `http://127.0.0.1:${crashingPort}/`,
        },
        scenes: ["01-scene.html"],
      }),
      "scripts/healthy-api.mjs": `
        import http from "node:http";
        const port = Number(process.argv[2]);
        const server = http.createServer((_req, res) => {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("api ok");
        });
        server.listen(port, "127.0.0.1", () => {
          process.stdout.write("healthy-api bound " + port + "\\n");
        });
      `,
      "scripts/flaky-worker.mjs": `
        import fs from "node:fs";
        import http from "node:http";
        const port = Number(process.argv[2]);
        if (!fs.existsSync("./worker-config.json")) {
          process.stderr.write("CrashError: missing worker-config.json\\n");
          process.exit(1);
        }
        const server = http.createServer((_req, res) => {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("worker ok");
        });
        server.listen(port, "127.0.0.1");
      `,
      "01-scene.html": `<h1>Multi-Service Scene</h1>`,
    });

    const startedAt = Date.now();
    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);
    const elapsedMs = Date.now() - startedAt;

    // Must fail fast on crash instead of waiting the full 8000ms readiness timeout
    expect(elapsedMs).toBeLessThan(3000);
    expect(runtime.stageLocked).toBe(true);
    expect(runtime.preflight.status).toBe("failed");
    expect(runtime.preflight.failureKind).toBe("service-crash");
    expect(runtime.preflight.stderr).toContain("CrashError: missing worker-config.json");
    expect(
      runtime.viewportElement.querySelector("[data-presentor-preflight-logs]")?.textContent,
    ).toContain("CrashError: missing worker-config.json");

    // Sibling `healthy-api` must have been torn down on failure so `healthyPort` is free for retry!
    expect(await isPortFree(healthyPort)).toBe(true);

    // Fix worker config and retry: both services start cleanly (re-binding `healthyPort` without EADDRINUSE)
    await fs.writeFile(path.join(deckDir, "worker-config.json"), "{}", "utf8");
    const retried = await runtime.runPreflight();
    expect(retried.status).toBe("passed");
    expect(runtime.stageLocked).toBe(false);
    expect(await isPortFree(healthyPort)).toBe(false);
    expect(await isPortFree(crashingPort)).toBe(false);
  });
});

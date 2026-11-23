import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PresentorRuntime } from "../src/index.js";

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];
const openServers: http.Server[] = [];

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-choreography-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return dir;
}

interface TelemetryReport {
  path: string;
  bootCount: number;
  customEvents: Array<{ event: string; payload: unknown }>;
  postMessages: Array<{ source?: string; type?: string; event: string; payload: unknown }>;
}

interface ChoreographyTestServer {
  readonly origin: string;
  readonly pageLoads: string[];
  getLatestReport(): TelemetryReport | null;
}

async function startChoreographyServer(): Promise<ChoreographyTestServer> {
  const pageLoads: string[] = [];
  let latestReport: TelemetryReport | null = null;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");

    if (reqUrl.pathname === "/__telemetry" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => {
        latestReport = JSON.parse(body) as TelemetryReport;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (req.headers["x-presentor-preflight"] === "1") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }

    const fullRoute = reqUrl.pathname + reqUrl.search;
    pageLoads.push(fullRoute);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body>
    <main id="app-root" data-route="${fullRoute}">Route: ${fullRoute}</main>
    <a id="qna-danger-link" href="/account/danger-zone">Account Danger Zone</a>
    <button id="spa-drift-btn" type="button">SPA Drift</button>
    <script>
      window.__bootCount = (window.__bootCount || 0) + 1;
      window.__customEvents = [];
      window.__postMessages = [];

      function report() {
        fetch("/__telemetry", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: location.pathname + location.search + location.hash,
            bootCount: window.__bootCount,
            customEvents: window.__customEvents,
            postMessages: window.__postMessages,
          }),
        });
      }

      document.getElementById("spa-drift-btn").addEventListener("click", () => {
        history.pushState({}, "", "/account/spa-settings");
        report();
      });

      window.addEventListener("presentor:message", (e) => {
        window.__customEvents.push({
          event: e.detail ? e.detail.event : undefined,
          payload: e.detail ? e.detail.payload : undefined,
        });
        report();
      });

      window.addEventListener("message", (e) => {
        if (e.data === "ping-telemetry") {
          report();
          return;
        }
        if (e.data === "simulate-qna-link-click") {
          document.getElementById("qna-danger-link").click();
          return;
        }
        if (e.data === "simulate-qna-spa-drift") {
          document.getElementById("spa-drift-btn").click();
          return;
        }
        if (e.data && e.data.type === "simulate-qna-push-state") {
          history.pushState({}, "", e.data.path);
          report();
          return;
        }
        if (e.data && typeof e.data === "object" && "event" in e.data) {
          window.__postMessages.push(e.data);
          report();
        }
      });

      report();
    </script>
  </body>
</html>`);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  openServers.push(server);
  const { port } = server.address() as AddressInfo;

  return {
    origin: `http://127.0.0.1:${port}`,
    pageLoads,
    getLatestReport: () => latestReport,
  };
}

async function flushRuntimeTasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20));
  const maybeHappyDom = (
    window as unknown as { happyDOM?: { waitUntilComplete(): Promise<void> } }
  ).happyDOM;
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

describe("PresentorRuntime — Step-driven Session choreography, Bridge messaging & drift recovery", () => {
  it("drives Session URL routes and virtual viewport morphs via scene.session(name) across Steps and Scenes (smooth on single steps, instant on Bookmark jumps)", async () => {
    const server = await startChoreographyServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Acme Commerce Keynote",
        sessions: {
          storefront: {
            url: `${server.origin}/products`,
            viewport: "1440x900",
          },
        },
        scenes: [
          { src: "01-intro.html", bookmark: "Opening" },
          "02-checkout.html",
          "03-architecture.html",
          "04-dual-return.html",
        ],
      }),
      "01-intro.html": `<h1>Opening Narrative</h1>`,
      "02-checkout.html": `
        <style>
          .store-slot {
            position: absolute;
            left: 240px;
            top: 90px;
            width: 1440px;
            height: 900px;
            border-radius: 16px;
          }
          .store-slot.mobile-bezel {
            left: 765px;
            top: 118px;
            width: 390px;
            height: 844px;
            border-radius: 40px;
          }
        </style>
        <presentor-session class="store-slot" name="storefront"></presentor-session>
        <script type="module">
          export default function (scene) {
            const slot = scene.querySelector(".store-slot");

            // Step 1: navigate Storefront to /cart, with explicit back() navigation
            scene.step({
              enter() {
                scene.session("storefront").navigate("${server.origin}/cart");
              },
              back() {
                scene.session("storefront").setUrl("${server.origin}/products");
              },
            });

            // Step 2: morph Storefront from 1440x900 desktop into 390x844 mobile
            // (omits setViewport in back() to verify automatic viewport reversal on Step Back)
            scene.step({
              bookmark: "Mobile Checkout",
              enter({ instant }) {
                slot.classList.toggle("mobile-bezel", true);
                scene.session("storefront").setViewport("390x844");
                const host = document.querySelector('[data-presentor-session-host="storefront"]');
                const frame = document.querySelector('[data-presentor-session-frame="storefront"]');
                scene.root.setAttribute(
                  "data-last-morph-instant",
                  String(instant) +
                    "|host=" +
                    window.getComputedStyle(host).transitionDuration +
                    "|frame=" +
                    window.getComputedStyle(frame).transitionDuration,
                );
              },
              back() {
                slot.classList.toggle("mobile-bezel", false);
              },
            });
          }
        </script>
      `,
      "03-architecture.html": `<h1>SQL Write-Path Diagram (Apps Hidden)</h1>`,
      "04-dual-return.html": `
        <style>
          .return-slot {
            position: absolute;
            left: 120px;
            top: 118px;
            width: 390px;
            height: 844px;
          }
        </style>
        <presentor-session class="return-slot" name="storefront"></presentor-session>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    expect(server.pageLoads).toEqual(["/products"]);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 1440, height: 900 });

    // Step 1 -> Enter 02-checkout.html (Desktop 1440x900)
    runtime.stepForward();
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.getSession("storefront")!.visible).toBe(true);
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 1440, height: 900 });
    expect(server.pageLoads).toEqual(["/products"]);

    // Step 2 -> Navigate Storefront to /cart
    runtime.stepForward();
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(server.pageLoads).toEqual(["/products", "/cart"]);
    expect(server.getLatestReport()?.path).toBe("/cart");

    // Step 3 -> Single-step morph to Mobile 390x844 (smooth animated CSS transition, NOT suppressed)
    runtime.stepForward();
    const mobileSession = runtime.getSession("storefront")!;
    expect(mobileSession.viewport).toEqual({ width: 390, height: 844 });
    expect(mobileSession.geometry).toMatchObject({
      x: 765,
      y: 118,
      width: 390,
      height: 844,
      viewportWidth: 390,
      viewportHeight: 844,
      scale: 1,
      borderRadius: "40px",
    });
    expect(runtime.transitionsSuppressed).toBe(false);
    expect(window.getComputedStyle(mobileSession.hostElement).transitionDuration).not.toBe("0s");
    expect(window.getComputedStyle(mobileSession.frameElement).transitionDuration).not.toBe("0s");

    // Step 4 -> Pure HTML Scene 3: Session hides in background keeping /cart and 390x844 without reloading
    runtime.stepForward();
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.getSession("storefront")!.visible).toBe(false);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 390, height: 844 });

    // Step 5 -> Scene 4 (slot omits viewport & src): Storefront reappears at /cart & 390x844 with zero reloads!
    runtime.stepForward();
    await flushRuntimeTasks();
    expect(runtime.activeSceneIndex).toBe(3);
    expect(runtime.getSession("storefront")!.visible).toBe(true);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 390, height: 844 });
    expect(server.pageLoads).toEqual(["/products", "/cart"]);

    // Step Back across Scene 4 -> Scene 3 -> Scene 2 Step 2 -> Scene 2 Step 1:
    // Reversing Step 2 automatically restores 1440x900 desktop viewport without reloading /cart!
    runtime.stepBack(); // Scene 3
    runtime.stepBack(); // Scene 2 Step 2 (Mobile Checkout)
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 390, height: 844 });
    runtime.stepBack(); // Leaves Step 2 -> back to Step 1 (/cart at 1440x900)
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 1440, height: 900 });
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    expect(server.pageLoads).toEqual(["/products", "/cart"]);

    // Step Back once more (leaves Step 1, whose explicit back() calls setUrl("/products")):
    runtime.stepBack();
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/products`);
    expect(server.pageLoads).toEqual(["/products", "/cart", "/products"]);

    // Jump back to "Opening" then instant-jump to "Mobile Checkout": { instant: true } suppresses transitions (0s)
    runtime.jumpToBookmark("Opening");
    await new Promise<void>((r) => window.requestAnimationFrame(() => r()));
    runtime.jumpToBookmark("Mobile Checkout");

    const snappedSession = runtime.getSession("storefront")!;
    expect(snappedSession.url).toBe(`${server.origin}/cart`);
    expect(snappedSession.viewport).toEqual({ width: 390, height: 844 });
    expect(runtime.transitionsSuppressed).toBe(true);
    expect(window.getComputedStyle(snappedSession.hostElement).transitionDuration).toBe("0s");
    expect(window.getComputedStyle(snappedSession.frameElement).transitionDuration).toBe("0s");

    await flushRuntimeTasks();
    expect(server.getLatestReport()?.path).toBe("/cart");
  });

  it("delivers zero-dependency Bridge messages via both window CustomEvent('presentor:message') and window.postMessage across enter, back, and same-Step route navigations", async () => {
    const server = await startChoreographyServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        sessions: {
          storefront: `${server.origin}/products`,
          admin: `${server.origin}/orders`,
        },
        scenes: ["01-store.html", "02-admin-live.html"],
      }),
      "01-store.html": `
        <presentor-session name="storefront"></presentor-session>
        <script type="module">
          export default function (scene) {
            scene.step({
              enter() {
                scene
                  .session("storefront")
                  .send("apply-promo", { code: "IO50", items: ["sku-1", "sku-2"] });
              },
              back() {
                scene.session("storefront").send("clear-promo");
              },
            });
          }
        </script>
      `,
      "02-admin-live.html": `
        <presentor-session name="admin"></presentor-session>
        <script type="module">
          export default function (scene) {
            // Navigates to a new route AND sends a Bridge event in the same Step
            scene.step({
              enter() {
                scene
                  .session("admin")
                  .navigate("${server.origin}/orders/live")
                  .send("highlight-latest-order", { orderId: "ord_9001" });
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    // Step 1: enter() sends "apply-promo" to live Storefront
    runtime.stepForward();
    await flushRuntimeTasks();

    expect(runtime.getSession("storefront")!.lastBridgeMessage).toEqual({
      event: "apply-promo",
      payload: { code: "IO50", items: ["sku-1", "sku-2"] },
    });

    const promoReport = server.getLatestReport();
    expect(promoReport?.path).toBe("/products");
    expect(promoReport?.customEvents).toEqual([
      {
        event: "apply-promo",
        payload: { code: "IO50", items: ["sku-1", "sku-2"] },
      },
    ]);
    expect(promoReport?.postMessages).toEqual([
      {
        source: "presentor",
        type: "presentor:message",
        event: "apply-promo",
        payload: { code: "IO50", items: ["sku-1", "sku-2"] },
      },
    ]);

    // Step Back: back() sends "clear-promo" (with undefined payload) without reloading Storefront
    runtime.stepBack();
    await flushRuntimeTasks();

    expect(runtime.getSession("storefront")!.lastBridgeMessage).toEqual({
      event: "clear-promo",
      payload: undefined,
    });
    const clearReport = server.getLatestReport();
    expect(clearReport?.bootCount).toBe(1);
    expect(clearReport?.customEvents).toEqual([
      {
        event: "apply-promo",
        payload: { code: "IO50", items: ["sku-1", "sku-2"] },
      },
      {
        event: "clear-promo",
        payload: undefined,
      },
    ]);
    expect(clearReport?.postMessages).toHaveLength(2);
    expect(clearReport?.postMessages[1]).toEqual({
      source: "presentor",
      type: "presentor:message",
      event: "clear-promo",
      payload: undefined,
    });

    // Advance into Scene 2 Step 1: navigates admin to /orders/live AND delivers "highlight-latest-order" once loaded
    runtime.stepForward(); // Scene 1 Step 1
    runtime.stepForward(); // Scene 2 entry
    runtime.stepForward(); // Scene 2 Step 1 (navigate + send)
    await flushRuntimeTasks();

    const adminReport = server.getLatestReport();
    expect(adminReport?.path).toBe("/orders/live");
    expect(adminReport?.customEvents).toEqual([
      {
        event: "highlight-latest-order",
        payload: { orderId: "ord_9001" },
      },
    ]);
    expect(adminReport?.postMessages).toEqual([
      {
        source: "presentor",
        type: "presentor:message",
        event: "highlight-latest-order",
        payload: { orderId: "ord_9001" },
      },
    ]);
  });

  it("preserves ad-hoc presenter Q&A navigation across Scenes and Step Back without reloading, recovers canonical Step state via resetSession, and clears drift on subsequent scripted URL Steps", async () => {
    const server = await startChoreographyServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Off-Script Q&A Drift Deck",
        sessions: {
          storefront: {
            url: `${server.origin}/products`,
            viewport: "1440x900",
          },
        },
        scenes: [
          { src: "01-intro.html", bookmark: "Opening" },
          "02-checkout.html",
          "03-architecture.html",
          "04-dual-return.html",
          "05-explicit-finale.html",
        ],
      }),
      "01-intro.html": `<h1>Intro</h1>`,
      "02-checkout.html": `
        <presentor-session name="storefront"></presentor-session>
        <script type="module">
          export default function (scene) {
            scene.step({
              enter() {
                scene.session("storefront").navigate("${server.origin}/cart");
              },
              back() {
                scene.session("storefront").navigate("${server.origin}/products");
              },
            });

            scene.step({
              bookmark: "Mobile Checkout",
              enter() {
                scene.session("storefront").setViewport("390x844");
              },
              back() {
                scene.session("storefront").setViewport("1440x900");
              },
            });
          }
        </script>
      `,
      "03-architecture.html": `<h1>Architecture Interlude</h1>`,
      "04-dual-return.html": `
        <presentor-session name="storefront"></presentor-session>
      `,
      "05-explicit-finale.html": `
        <presentor-session name="storefront"></presentor-session>
        <script type="module">
          export default function (scene) {
            scene.step({
              enter() {
                scene.session("storefront").navigate("${server.origin}/order-confirmed");
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    // Jump to "Mobile Checkout" (scripted URL: /cart, viewport: 390x844)
    runtime.jumpToBookmark("Mobile Checkout");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(server.pageLoads).toEqual(["/products", "/cart"]);

    // 1. Live Q&A improvisation: presenter clicks <a href="/account/danger-zone"> inside Storefront
    const frameEl = runtime.getSession("storefront")!.frameElement;
    frameEl.contentWindow!.postMessage("simulate-qna-link-click", "*");
    await flushRuntimeTasks();

    expect(server.pageLoads).toEqual(["/products", "/cart", "/account/danger-zone"]);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/danger-zone`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);

    // 2. Step Forward through pure HTML Scene 3 and into Scene 4 (which mounts Storefront with no new URL):
    // Improvised /account/danger-zone view persists untouched without reloading!
    runtime.stepForward(); // Scene 3 (hidden)
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.getSession("storefront")!.visible).toBe(false);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);

    runtime.stepForward(); // Scene 4 (Storefront returns)
    await flushRuntimeTasks();
    expect(runtime.activeSceneIndex).toBe(3);
    expect(runtime.getSession("storefront")!.visible).toBe(true);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/danger-zone`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);
    expect(server.pageLoads).toEqual(["/products", "/cart", "/account/danger-zone"]);

    // 3. Step Back across Scene 4 -> Scene 3 -> Scene 2 Step 2 -> Step 1 -> Step 0:
    // Never forcefully reloads the live Session or clobbers the drifted Q&A page!
    runtime.stepBack(); // -> Scene 3
    runtime.stepBack(); // -> Scene 2 Step 2 (Mobile Checkout)
    runtime.stepBack(); // -> Scene 2 Step 1 (leaves Step 2: viewport reverts to 1440x900)
    runtime.stepBack(); // -> Scene 2 Step 0 (leaves Step 1: scriptedUrl reverts to /products, live url untouched!)
    await flushRuntimeTasks();

    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(0);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/danger-zone`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 1440, height: 900 });
    expect(runtime.getSession("storefront")!.drifted).toBe(true);
    expect(server.pageLoads).toEqual(["/products", "/cart", "/account/danger-zone"]);

    // 4. Advance back to "Mobile Checkout" (Step 1 explicitly sets /cart? Wait: jump back to Scene 4 after drifting on Mobile Checkout!)
    // First test resetSession right here at Scene 2 Step 0: snaps back to canonical /products & 1440x900 and clears drifted!
    runtime.resetSession("storefront");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 1440, height: 900 });
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(server.pageLoads).toEqual([
      "/products",
      "/cart",
      "/account/danger-zone",
      "/products",
    ]);

    // 5. Jump to "Mobile Checkout" (/cart, 390x844), drift via client-side SPA history.pushState,
    // advance to Scene 4, and trigger resetSession("storefront") -> restores /cart & 390x844!
    runtime.jumpToBookmark("Mobile Checkout");
    await flushRuntimeTasks();
    expect(server.pageLoads).toEqual([
      "/products",
      "/cart",
      "/account/danger-zone",
      "/products",
      "/cart",
    ]);

    frameEl.contentWindow!.postMessage("simulate-qna-spa-drift", "*");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/spa-settings`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);

    runtime.stepForward(); // Scene 3
    runtime.stepForward(); // Scene 4
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/spa-settings`);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);

    runtime.resetSession("storefront");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.viewport).toEqual({ width: 390, height: 844 });
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(server.getLatestReport()?.path).toBe("/cart");

    // 6. Drift again on Scene 4, then advance to Scene 5 Step 1 which explicitly configures a new target URL:
    // Subsequent Step navigates to /order-confirmed and clears drifted!
    frameEl.contentWindow!.postMessage("simulate-qna-link-click", "*");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.drifted).toBe(true);

    runtime.stepForward(); // Scene 5 entry (no URL change -> still drifted)
    expect(runtime.getSession("storefront")!.drifted).toBe(true);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/danger-zone`);

    runtime.stepForward(); // Scene 5 Step 1 -> explicit navigate("/order-confirmed")
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/order-confirmed`);
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/order-confirmed`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);

    // Unknown Session validation
    expect(() => runtime.resetSession("does-not-exist")).toThrow(/Unknown Session/);
  });

  it("throws a clear error when a Scene script references an unknown Session name", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-bad-session.html"],
      }),
      "01-bad-session.html": `
        <h1>Bad Session Reference</h1>
        <script type="module">
          export default function (scene) {
            scene.step({
              enter() {
                scene.session("missing-app").send("ping");
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    expect(() => runtime.stepForward()).toThrow(/Unknown Session "missing-app"/);
  });

  it("automatically rewinds a non-drifted Session URL on Step Back, Bookmark rewind, and Undo when a Step's enter() navigated without an explicit back() navigate, while preserving drifted URLs and recomputing drift", async () => {
    const server = await startChoreographyServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Automatic URL Rewind Deck",
        sessions: {
          storefront: {
            url: `${server.origin}/products`,
            viewport: "1440x900",
          },
        },
        scenes: [{ src: "01-flow.html", bookmark: "Start" }],
      }),
      "01-flow.html": `
        <presentor-session name="storefront"></presentor-session>
        <script type="module">
          export default function (scene) {
            // Step 1 navigates to /cart and intentionally omits back()
            scene.step({
              bookmark: "Cart",
              enter() {
                scene.session("storefront").navigate("${server.origin}/cart");
              },
            });

            // Step 2 navigates to /checkout and intentionally omits back()
            scene.step({
              bookmark: "Checkout",
              enter() {
                scene.session("storefront").navigate("${server.origin}/checkout");
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);
    await flushRuntimeTasks();

    expect(server.pageLoads).toEqual(["/products"]);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);

    // 1. Advance Step 0 -> Step 1 (/cart) -> Step 2 (/checkout), then Step Back (ArrowLeft) on non-drifted Session:
    // automatically navigates back to /cart, then /products, keeping drifted === false!
    runtime.stepForward();
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);

    runtime.stepForward();
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/checkout`);
    expect(server.pageLoads).toEqual(["/products", "/cart", "/checkout"]);

    runtime.pressKey("ArrowLeft");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(server.getLatestReport()?.path).toBe("/cart");

    runtime.pressKey("ArrowLeft");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(server.getLatestReport()?.path).toBe("/products");

    // 2. Multi-step Bookmark jump to "Checkout" then backward Bookmark jump to "Start" (and Undo):
    // snaps straight back to /products without loading intermediate /cart!
    const loadsBeforeJumps = server.pageLoads.length;
    runtime.jumpToBookmark("Checkout");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/checkout`);
    expect(server.pageLoads.slice(loadsBeforeJumps)).toEqual(["/checkout"]);

    const loadsBeforeRewindJump = server.pageLoads.length;
    runtime.jumpToBookmark("Start");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(server.pageLoads.slice(loadsBeforeRewindJump)).toEqual(["/products"]);

    // Undo jumps back to "Checkout", then Undo again rewinds back to "Start" (/products)
    runtime.undo();
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/checkout`);
    runtime.undo();
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);

    // 3. When drifted off-script at "Checkout", stepping backward preserves live URL & keeps drifted === true;
    // when drifted onto /products while at "Cart", rewinding to "Start" preserves /products without reloading & recomputes drifted === false!
    runtime.jumpToBookmark("Checkout");
    await flushRuntimeTasks();
    const frameEl = runtime.getSession("storefront")!.frameElement;
    frameEl.contentWindow!.postMessage("simulate-qna-spa-drift", "*");
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/spa-settings`);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);

    const loadsWhileDrifted = server.pageLoads.length;
    runtime.stepBack(); // Checkout -> Cart
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/cart`);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/account/spa-settings`);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);
    expect(server.pageLoads).toHaveLength(loadsWhileDrifted);

    // Now at "Cart" (scriptedUrl = /cart), user manually navigates in-app to /products (drifted relative to /cart),
    // then steps back to "Start" (scriptedUrl = /products): live /products is preserved with zero reloads and drifted recomputes to false!
    frameEl.contentWindow!.postMessage(
      { type: "simulate-qna-push-state", path: "/products" },
      "*",
    );
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.drifted).toBe(true);

    const loadsBeforeMatchStepBack = server.pageLoads.length;
    runtime.stepBack(); // Cart -> Start (/products)
    await flushRuntimeTasks();
    expect(runtime.getSession("storefront")!.scriptedUrl).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.url).toBe(`${server.origin}/products`);
    expect(runtime.getSession("storefront")!.drifted).toBe(false);
    expect(server.pageLoads).toHaveLength(loadsBeforeMatchStepBack);
  });
});

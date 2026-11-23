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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-session-deck-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return dir;
}

interface TargetAppTestServer {
  readonly origin: string;
  readonly pageLoads: string[];
  getLatestReportedState(): { bootCount: number; counter: number; path: string } | null;
}

async function startTargetAppServer(): Promise<TargetAppTestServer> {
  const pageLoads: string[] = [];
  let latestState: { bootCount: number; counter: number; path: string } | null = null;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");

    if (reqUrl.pathname === "/__report") {
      latestState = {
        bootCount: Number(reqUrl.searchParams.get("bootCount") ?? "0"),
        counter: Number(reqUrl.searchParams.get("counter") ?? "0"),
        path: reqUrl.searchParams.get("path") ?? "/",
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.headers["x-presentor-preflight"] === "1") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }

    pageLoads.push(reqUrl.pathname);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <body>
    <main id="app-root" data-route="${reqUrl.pathname}">Target App ${reqUrl.pathname}</main>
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

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  openServers.push(server);
  const address = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    pageLoads,
    getLatestReportedState: () => latestState,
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

describe("PresentorRuntime — <presentor-session> persistent Stage host layer & virtual viewports", () => {
  it("frames a declared Session aligned to the active Scene's <presentor-session> slot and preserves the live Session instance and in-page state across pure HTML and subsequent Scenes without reloading", async () => {
    const targetApp = await startTargetAppServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Persistent Session Continuity Deck",
        sessions: {
          dashboard: {
            url: `${targetApp.origin}/workspace`,
            viewport: "1440x900",
          },
        },
        scenes: [
          "scenes/01-split.html",
          "scenes/02-narrative.html",
          "scenes/03-full.html",
        ],
      }),
      "scenes/01-split.html": `
        <style>
          .slot-split {
            position: absolute;
            left: 960px;
            top: 90px;
            width: 880px;
            height: 550px;
            border-radius: 16px;
            opacity: 0.92;
          }
        </style>
        <h1>Split Demo View</h1>
        <presentor-session class="slot-split" name="dashboard"></presentor-session>
      `,
      "scenes/02-narrative.html": `
        <h1>Pure HTML Architecture Interlude</h1>
        <p>No Session slot on this Scene.</p>
      `,
      "scenes/03-full.html": `
        <style>
          .slot-full {
            position: absolute;
            left: 240px;
            top: 90px;
            width: 1440px;
            height: 900px;
            border-radius: 24px;
            opacity: 1;
          }
        </style>
        <presentor-session class="slot-full" name="dashboard"></presentor-session>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 1920, height: 1080 },
    });
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    const initialSession = runtime.getSession("dashboard");
    expect(initialSession).toBeDefined();
    expect(initialSession!.url).toBe(`${targetApp.origin}/workspace`);
    expect(initialSession!.viewport).toEqual({ width: 1440, height: 900 });
    expect(initialSession!.visible).toBe(true);
    expect(initialSession!.geometry).toMatchObject({
      x: 960,
      y: 90,
      width: 880,
      height: 550,
      viewportWidth: 1440,
      viewportHeight: 900,
      borderRadius: "16px",
      opacity: 0.92,
    });
    expect(initialSession!.geometry!.scale).toBeCloseTo(880 / 1440, 5);

    const persistentHostEl = initialSession!.hostElement;
    const persistentFrameEl = initialSession!.frameElement;
    const persistentHostParent = persistentHostEl.parentElement;

    // Live frame resides in the Stage host layer, NOT inside the Scene element
    expect(runtime.stageElement.contains(persistentHostEl)).toBe(true);
    expect(runtime.scenes[0]!.element.contains(persistentFrameEl)).toBe(false);

    // Target App loaded exactly once
    expect(targetApp.pageLoads).toEqual(["/workspace"]);
    expect(targetApp.getLatestReportedState()).toEqual({
      bootCount: 1,
      counter: 0,
      path: "/workspace",
    });

    // Mutate in-page state inside the live Session
    persistentFrameEl.contentWindow!.postMessage({ type: "mutate-counter", delta: 7 }, "*");
    await new Promise((r) => setTimeout(r, 25));
    await waitForHappyDomTasks();
    expect(targetApp.getLatestReportedState()).toEqual({
      bootCount: 1,
      counter: 7,
      path: "/workspace",
    });

    // Transition to Scene 2 (pure HTML): Session hides in place without detaching or reparenting
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    const hiddenSession = runtime.getSession("dashboard")!;
    expect(hiddenSession.visible).toBe(false);
    expect(hiddenSession.geometry).toBeNull();
    expect(hiddenSession.hostElement).toBe(persistentHostEl);
    expect(hiddenSession.frameElement).toBe(persistentFrameEl);
    expect(persistentHostEl.parentElement).toBe(persistentHostParent);
    expect(persistentHostEl.style.visibility).toBe("hidden");
    expect(persistentHostEl.style.pointerEvents).toBe("none");

    // Transition to Scene 3 (re-referencing "dashboard"): realigns to new slot without reloading!
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(2);
    const restoredSession = runtime.getSession("dashboard")!;
    expect(restoredSession.visible).toBe(true);
    expect(restoredSession.hostElement).toBe(persistentHostEl);
    expect(restoredSession.frameElement).toBe(persistentFrameEl);
    expect(persistentHostEl.parentElement).toBe(persistentHostParent);
    expect(restoredSession.geometry).toMatchObject({
      x: 240,
      y: 90,
      width: 1440,
      height: 900,
      viewportWidth: 1440,
      viewportHeight: 900,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      borderRadius: "24px",
      opacity: 1,
    });

    // Ping the live Session and confirm zero additional page loads and counter === 7 intact
    persistentFrameEl.contentWindow!.postMessage({ type: "ping-report" }, "*");
    await new Promise((r) => setTimeout(r, 25));
    await waitForHappyDomTasks();
    expect(targetApp.pageLoads).toEqual(["/workspace"]);
    expect(targetApp.getLatestReportedState()).toEqual({
      bootCount: 1,
      counter: 7,
      path: "/workspace",
    });
  });

  it("supports both desktop (1440x900) and mobile (390x844) virtual viewports scaled uniformly into slot bounds across Scenes and simultaneous multi-Session layouts", async () => {
    const targetApp = await startTargetAppServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Desktop & Mobile Viewport Deck",
        sessions: {
          admin: {
            url: `${targetApp.origin}/admin`,
            viewport: "1440×900",
          },
          shopper: {
            url: `${targetApp.origin}/storefront`,
            viewport: { width: 390, height: 844 },
          },
        },
        scenes: ["01-dual.html", "02-admin-mobile-morph.html", "03-admin-default.html"],
      }),
      "01-dual.html": `
        <style>
          .admin-col {
            position: absolute;
            left: 80px;
            top: 120px;
            width: 720px;
            height: 450px;
          }
          .mobile-bezel {
            position: absolute;
            left: 1100px;
            top: 100px;
            width: 420px;
            height: 844px;
            border-radius: 36px;
          }
        </style>
        <presentor-session class="admin-col" name="admin"></presentor-session>
        <presentor-session class="mobile-bezel" name="shopper"></presentor-session>
      `,
      "02-admin-mobile-morph.html": `
        <style>
          .admin-phone {
            position: absolute;
            left: 765px;
            top: 118px;
            width: 390px;
            height: 844px;
            border-radius: 40px;
          }
        </style>
        <presentor-session class="admin-phone" name="admin" viewport="390x844"></presentor-session>
      `,
      "03-admin-default.html": `
        <style>
          .admin-wide {
            position: absolute;
            left: 240px;
            top: 90px;
            width: 1440px;
            height: 900px;
          }
        </style>
        <presentor-session class="admin-wide" name="admin"></presentor-session>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir, {
      viewport: { width: 960, height: 540 },
    });
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    // Scene 1: both desktop (1440x900 -> 0.5x inside 720x450) and mobile (390x844 -> 1x centered with 15px horizontal offset inside 420x844) are visible simultaneously
    const adminS1 = runtime.getSession("admin")!;
    const shopperS1 = runtime.getSession("shopper")!;
    expect(adminS1.visible).toBe(true);
    expect(adminS1.viewport).toEqual({ width: 1440, height: 900 });
    expect(adminS1.geometry).toMatchObject({
      x: 80,
      y: 120,
      width: 720,
      height: 450,
      viewportWidth: 1440,
      viewportHeight: 900,
      scale: 0.5,
      offsetX: 0,
      offsetY: 0,
    });
    expect(adminS1.frameElement.style.width).toBe("1440px");
    expect(adminS1.frameElement.style.height).toBe("900px");
    expect(adminS1.frameElement.style.transform).toBe("scale(0.5)");

    expect(shopperS1.visible).toBe(true);
    expect(shopperS1.viewport).toEqual({ width: 390, height: 844 });
    expect(shopperS1.geometry).toMatchObject({
      x: 1100,
      y: 100,
      width: 420,
      height: 844,
      viewportWidth: 390,
      viewportHeight: 844,
      scale: 1,
      offsetX: 15,
      offsetY: 0,
      borderRadius: "36px",
    });
    expect(shopperS1.frameElement.style.width).toBe("390px");
    expect(shopperS1.frameElement.style.height).toBe("844px");
    expect(shopperS1.frameElement.style.left).toBe("15px");

    // Step to Scene 2: admin morphs its virtual viewport to 390x844 without reloading; shopper hides
    const adminFrameBefore = adminS1.frameElement;
    runtime.stepForward();
    const adminS2 = runtime.getSession("admin")!;
    const shopperS2 = runtime.getSession("shopper")!;
    expect(adminS2.frameElement).toBe(adminFrameBefore);
    expect(adminS2.viewport).toEqual({ width: 390, height: 844 });
    expect(adminS2.geometry).toMatchObject({
      x: 765,
      y: 118,
      width: 390,
      height: 844,
      viewportWidth: 390,
      viewportHeight: 844,
      scale: 1,
      borderRadius: "40px",
    });
    expect(shopperS2.visible).toBe(false);
    expect(targetApp.pageLoads).toEqual(["/admin", "/storefront"]);

    // Step to Scene 3: omitting `viewport` on the slot restores admin's declared default 1440x900 viewport
    runtime.stepForward();
    const adminS3 = runtime.getSession("admin")!;
    expect(adminS3.viewport).toEqual({ width: 1440, height: 900 });
    expect(adminS3.geometry).toMatchObject({
      viewportWidth: 1440,
      viewportHeight: 900,
      scale: 1,
    });
    expect(targetApp.pageLoads).toEqual(["/admin", "/storefront"]);
  });

  it("tracks CSS 2D/3D transforms, rounded corners, composed opacity, and z-index stacking so HTML callout overlays sit above framed Sessions", async () => {
    const targetApp = await startTargetAppServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        sessions: {
          live: `${targetApp.origin}/live`,
        },
        scenes: ["01-transformed-overlay.html"],
      }),
      "01-transformed-overlay.html": `
        <style>
          :scope {
            background-color: rgb(15, 23, 42);
          }
          .tilted-card {
            position: absolute;
            left: 200px;
            top: 100px;
            width: 800px;
            height: 500px;
            opacity: 0.8;
            transform: matrix3d(0.75, 0, 0, 0, 0, 0.75, 0, 0, 0, 0, 1, 0, 40, -20, 0, 1);
          }
          .session-slot {
            width: 100%;
            height: 100%;
            border-radius: 20px;
            opacity: 0.5;
            z-index: 2;
            transform: rotate(-4deg);
          }
          .callout-overlay {
            position: absolute;
            left: 520px;
            top: 180px;
            z-index: 10;
            padding: 12px 20px;
            background: rgb(250, 204, 21);
          }
        </style>
        <div class="tilted-card">
          <presentor-session class="session-slot" name="live"></presentor-session>
        </div>
        <div class="callout-overlay">Live Production Cluster</div>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    const session = runtime.getSession("live")!;
    expect(session.visible).toBe(true);

    // Card center is (200 + 400, 100 + 250) = (600, 350).
    // matrix3d scales 0.75 around card center -> center stays (600, 350), then translates (+40, -20) -> center (640, 330).
    // Scaled box is 600 x 375 -> x = 640 - 300 = 340, y = 330 - 187.5 = 142.5.
    expect(session.geometry).toMatchObject({
      x: 340,
      y: 142.5,
      width: 600,
      height: 375,
      borderRadius: "15px",
      opacity: 0.4,
      zIndex: 2,
      rotationDeg: -4,
    });
    expect(session.hostElement.style.zIndex).toBe("2");
    expect(session.hostElement.style.borderRadius).toBe("15px");
    expect(session.hostElement.style.opacity).toBe("0.4");
    expect(session.hostElement.style.transform).toBe("rotate(-4deg)");

    // Active Scene and Session container must NOT establish isolated z-index stacking contexts,
    // allowing `.callout-overlay` (z-index: 10) to stack directly above `.presentor-session-host` (z-index: 2) inside `.presentor-stage`
    const activeSceneStyle = window.getComputedStyle(runtime.activeScene.element);
    const sessionLayerStyle = window.getComputedStyle(runtime.sessionLayerElement);
    const calloutEl = runtime.activeScene.element.querySelector(".callout-overlay")!;
    const calloutStyle = window.getComputedStyle(calloutEl);

    expect(activeSceneStyle.zIndex === "" || activeSceneStyle.zIndex === "auto").toBe(true);
    expect(sessionLayerStyle.zIndex === "" || sessionLayerStyle.zIndex === "auto").toBe(true);
    expect(Number(calloutStyle.zIndex)).toBeGreaterThan(Number(session.hostElement.style.zIndex));
  });

  it("supports zero-touch inline <presentor-session src='...'> slots without deck.json declarations and updates dynamically when Scene DOM mutates", async () => {
    const targetApp = await startTargetAppServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-intro.html", "02-inline-slot.html", "03-inline-route-2.html"],
      }),
      "01-intro.html": `<h1>Intro Before Inline Session</h1>`,
      "02-inline-slot.html": `
        <style>
          presentor-session {
            position: absolute;
            left: 100px;
            top: 80px;
            width: 720px;
            height: 450px;
          }
          presentor-session.expanded {
            left: 0px;
            top: 0px;
            width: 1440px;
            height: 900px;
          }
        </style>
        <presentor-session name="adhoc" src="${targetApp.origin}/inline-one" viewport="1440x900"></presentor-session>
      `,
      "03-inline-route-2.html": `
        <presentor-session name="adhoc" src="${targetApp.origin}/inline-two" viewport="mobile"></presentor-session>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);
    await waitForHappyDomTasks();

    // Hidden on Scene 1
    expect(runtime.getSession("adhoc")?.visible).toBe(false);

    // Visible on Scene 2
    runtime.stepForward();
    await waitForHappyDomTasks();
    expect(runtime.getSession("adhoc")!.visible).toBe(true);
    expect(runtime.getSession("adhoc")!.url).toBe(`${targetApp.origin}/inline-one`);
    expect(runtime.getSession("adhoc")!.geometry).toMatchObject({
      x: 100,
      y: 80,
      width: 720,
      height: 450,
      scale: 0.5,
    });

    // Dynamic CSS class mutation inside the active Scene updates the persistent Session host geometry
    const slotEl = runtime.activeScene.element.querySelector("presentor-session")!;
    slotEl.classList.add("expanded");
    expect(runtime.getSession("adhoc")!.geometry).toMatchObject({
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      scale: 1,
    });

    // Stepping back to Scene 1 and forward to Scene 2 again does NOT reload `/inline-one`
    runtime.stepBack();
    runtime.stepForward();
    await waitForHappyDomTasks();
    expect(targetApp.pageLoads).toEqual(["/inline-one"]);

    // Stepping to Scene 3 where `src` explicitly changes navigates the persistent frame to `/inline-two` at mobile 390x844
    const frameRef = runtime.getSession("adhoc")!.frameElement;
    runtime.stepForward();
    await waitForHappyDomTasks();
    expect(runtime.getSession("adhoc")!.frameElement).toBe(frameRef);
    expect(runtime.getSession("adhoc")!.url).toBe(`${targetApp.origin}/inline-two`);
    expect(runtime.getSession("adhoc")!.viewport).toEqual({ width: 390, height: 844 });
    expect(targetApp.pageLoads).toEqual(["/inline-one", "/inline-two"]);
  });

  it("continuously syncs <presentor-session> host geometry via requestAnimationFrame while CSS transitions or animations are active inside the Stage and stops cleanly on completion or close", async () => {
    const targetApp = await startTargetAppServer();
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        sessions: {
          live: {
            url: `${targetApp.origin}/animated`,
            viewport: "1440x900",
          },
        },
        scenes: ["01-animated.html"],
      }),
      "01-animated.html": `
        <div class="rig">
          <presentor-session id="anim-slot" name="live"></presentor-session>
        </div>
      `,
    });

    const rafQueue: FrameRequestCallback[] = [];
    const canceledIds = new Set<number>();
    let nextRafId = 1;
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      rafQueue.push((ts) => {
        if (!canceledIds.has(id)) {
          cb(ts);
        }
      });
      return id;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = ((id: number): void => {
      canceledIds.add(id);
    }) as typeof window.cancelAnimationFrame;

    const flushNextAnimationFrame = (timestamp = 16): number => {
      const batch = rafQueue.splice(0);
      for (const fn of batch) {
        fn(timestamp);
      }
      return batch.length;
    };

    try {
      const runtime = await PresentorRuntime.open(deckDir, {
        viewport: { width: 1920, height: 1080 },
      });
      openRuntimes.push(runtime);
      await waitForHappyDomTasks();

      const slotEl = runtime.activeScene.element.querySelector<HTMLElement>("#anim-slot")!;
      const rigEl = runtime.activeScene.element.querySelector<HTMLElement>(".rig")!;
      const hostEl = runtime.getSession("live")!.hostElement;

      let animatedLeft = 100;
      let animatedTop = 80;
      let animatedWidth = 720;
      let animatedHeight = 450;

      runtime.stageElement.getBoundingClientRect = () =>
        ({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 1920,
          bottom: 1080,
          width: 1920,
          height: 1080,
          toJSON: () => ({}),
        }) as DOMRect;

      slotEl.getBoundingClientRect = () =>
        ({
          x: animatedLeft,
          y: animatedTop,
          left: animatedLeft,
          top: animatedTop,
          right: animatedLeft + animatedWidth,
          bottom: animatedTop + animatedHeight,
          width: animatedWidth,
          height: animatedHeight,
          toJSON: () => ({}),
        }) as DOMRect;

      // Baseline before transition starts: without any transition event, changing interpolated rect does not schedule rAF
      rafQueue.length = 0;
      animatedLeft = 140;
      expect(rafQueue).toHaveLength(0);

      // 1. Start a CSS transition on `.rig`: rAF loop syncs hostElement geometry on every frame!
      rigEl.dispatchEvent(new window.Event("transitionrun", { bubbles: true }));
      expect(rafQueue.length).toBeGreaterThan(0);

      animatedLeft = 220;
      animatedTop = 110;
      flushNextAnimationFrame(16);
      expect(hostEl.style.left).toBe("220px");
      expect(hostEl.style.top).toBe("110px");

      // Next frame continues syncing while transition remains active (and transitionstart for the same element doesn't leak duplicate loops)
      rigEl.dispatchEvent(new window.Event("transitionstart", { bubbles: true }));
      animatedLeft = 360;
      animatedWidth = 1440;
      animatedHeight = 900;
      flushNextAnimationFrame(32);
      expect(hostEl.style.left).toBe("360px");
      expect(hostEl.style.width).toBe("1440px");
      expect(hostEl.style.height).toBe("900px");

      // 2. Finish CSS transition: performs final resting sync and stops scheduling rAF frames
      animatedLeft = 480;
      rigEl.dispatchEvent(new window.Event("transitionend", { bubbles: true }));
      expect(hostEl.style.left).toBe("480px");
      flushNextAnimationFrame(48);
      expect(rafQueue).toHaveLength(0);

      // 3. CSS @keyframes animation (`animationstart` -> `animationend`) also drives rAF sync and stops on `animationend`
      slotEl.dispatchEvent(new window.Event("animationstart", { bubbles: true }));
      animatedTop = 200;
      flushNextAnimationFrame(64);
      expect(hostEl.style.top).toBe("200px");

      animatedTop = 260;
      slotEl.dispatchEvent(new window.Event("animationend", { bubbles: true }));
      expect(hostEl.style.top).toBe("260px");
      flushNextAnimationFrame(80);
      expect(rafQueue).toHaveLength(0);

      // 4. Closing runtime mid-transition cancels pending rAF cleanly
      rigEl.dispatchEvent(new window.Event("transitionrun", { bubbles: true }));
      expect(rafQueue.length).toBeGreaterThan(0);
      await runtime.close();
      openRuntimes.pop();
      animatedLeft = 999;
      flushNextAnimationFrame(96);
      expect(hostEl.style.left).toBe("480px");
      expect(rafQueue).toHaveLength(0);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
    }
  });
});

import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, _electron as electron } from "@playwright/test";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface TelemetrySnapshot {
  kind: "boot" | "after-write" | "viewport" | "bridge";
  bootCount: number;
  innerWidth: number;
  innerHeight: number;
  localStorageToken: string | null;
  cookie: string;
  indexedDbDraft: string | null;
  serverRequestCookieHeader: string;
  bridgeCustomEvents?: Array<{ event: string; payload: unknown }>;
  bridgePostMessages?: Array<{ source?: string; type?: string; event: string; payload: unknown }>;
}

test("strips X-Frame-Options & CSP frame-ancestors headers, scales desktop/mobile virtual viewports without reloading, layers HTML callouts above Sessions, and resets ephemeral storage across restarts", async () => {
  const telemetryEvents: TelemetrySnapshot[] = [];
  let htmlPageLoads = 0;
  let lastHtmlRequestCookie = "";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (url.pathname === "/__telemetry" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => {
        const parsed = JSON.parse(body) as Omit<TelemetrySnapshot, "serverRequestCookieHeader">;
        telemetryEvents.push({
          ...parsed,
          serverRequestCookieHeader: lastHtmlRequestCookie,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (url.pathname === "/seed-cookie") {
      res.writeHead(200, {
        "Set-Cookie": "server_rehearsal=seeded-run-1; Path=/; Max-Age=86400",
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify({ seeded: true }));
      return;
    }

    if (url.pathname === "/app") {
      if (req.headers["x-presentor-preflight"] !== "1") {
        htmlPageLoads += 1;
      }
      lastHtmlRequestCookie = req.headers.cookie ?? "";
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      });
      res.end(`<!doctype html>
<html>
  <body style="margin: 0; background: #1e293b; color: #f8fafc;">
    <h1 id="target-heading">Restricted Target App</h1>
    <script>
      window.__bootCount = (window.__bootCount || 0) + 1;
      window.__bridgeCustomEvents = [];
      window.__bridgePostMessages = [];

      function openDb() {
        return new Promise((resolve, reject) => {
          const req = indexedDB.open("presentor_rehearsal_db", 1);
          req.onupgradeneeded = () => {
            req.result.createObjectStore("kv");
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      }

      async function readIdbDraft() {
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const tx = db.transaction("kv", "readonly");
          const getReq = tx.objectStore("kv").get("draft");
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result ?? null);
          };
          getReq.onerror = () => {
            db.close();
            reject(getReq.error);
          };
        });
      }

      async function writeIdbDraft(val) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const tx = db.transaction("kv", "readwrite");
          tx.objectStore("kv").put(val, "draft");
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        });
      }

      async function sendTelemetry(kind) {
        const indexedDbDraft = await readIdbDraft();
        await fetch("/__telemetry", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind,
            bootCount: window.__bootCount,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            localStorageToken: localStorage.getItem("rehearsal_token"),
            cookie: document.cookie,
            indexedDbDraft,
            ...(kind === "bridge"
              ? {
                  bridgeCustomEvents: window.__bridgeCustomEvents,
                  bridgePostMessages: window.__bridgePostMessages,
                }
              : {}),
          }),
        });
      }

      window.addEventListener("resize", () => {
        sendTelemetry("viewport");
      });

      window.addEventListener("presentor:message", (event) => {
        window.__bridgeCustomEvents.push({
          event: event.detail ? event.detail.event : undefined,
          payload: event.detail ? event.detail.payload : undefined,
        });
        sendTelemetry("bridge");
      });

      window.addEventListener("message", async (event) => {
        if (event.data === "mutate-storage") {
          localStorage.setItem("rehearsal_token", "dirty-run-1");
          document.cookie = "client_rehearsal=dirty-run-1; path=/; max-age=86400; SameSite=None; Secure";
          await fetch("/seed-cookie", { credentials: "include" });
          await writeIdbDraft("dirty-idb-run-1");
          await sendTelemetry("after-write");
        } else if (event.data === "report-viewport") {
          await sendTelemetry("viewport");
        } else if (event.data && typeof event.data === "object" && "event" in event.data) {
          window.__bridgePostMessages.push(event.data);
          await sendTelemetry("bridge");
        }
      });

      sendTelemetry("boot");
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

  const deckDir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-e2e-session-"));

  try {
    await fs.writeFile(
      path.join(deckDir, "deck.json"),
      JSON.stringify({
        title: "Electron Session Framing Deck",
        sessions: {
          demo: {
            url: appUrl,
            viewport: "1440x900",
          },
        },
        scenes: ["01-desktop-split.html", "02-pure-html.html", "03-mobile-device.html"],
      }),
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "01-desktop-split.html"),
      `
        <style>
          :scope {
            background: rgb(15, 23, 42);
          }
          .layout {
            display: grid;
            grid-template-columns: 1fr 720px;
            padding: 80px;
            gap: 40px;
            height: 100%;
            box-sizing: border-box;
          }
          .slot-wrap {
            position: relative;
            width: 720px;
            height: 450px;
          }
          presentor-session {
            width: 720px;
            height: 450px;
            border-radius: 20px;
          }
          .callout-badge {
            position: absolute;
            left: 1120px;
            top: 120px;
            width: 240px;
            height: 60px;
            z-index: 10;
            background: rgb(250, 204, 21);
            color: rgb(15, 23, 42);
            font-weight: 700;
          }
        </style>
        <div class="layout">
          <div class="narrative"><h1>Architecture Split</h1></div>
          <div class="slot-wrap">
            <presentor-session name="demo"></presentor-session>
          </div>
        </div>
        <div id="callout-badge" class="callout-badge">Live Overlay Callout</div>
      `,
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "02-pure-html.html"),
      `<h1>Narrative Scene Without Session</h1>`,
      "utf8",
    );

    await fs.writeFile(
      path.join(deckDir, "03-mobile-device.html"),
      `
        <style>
          presentor-session {
            position: absolute;
            left: 765px;
            top: 118px;
            width: 390px;
            height: 844px;
            border-radius: 36px;
          }
        </style>
        <presentor-session name="demo" viewport="390x844"></presentor-session>
        <script type="module">
          export default function (scene) {
            scene.step({
              enter() {
                scene.session("demo").send("highlight-mobile", { badge: "LIVE" });
              },
            });
          }
        </script>
      `,
      "utf8",
    );

    // === LAUNCH 1 ===
    const app1 = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--deck", deckDir],
    });

    try {
      const page1 = await app1.firstWindow();
      await page1.waitForSelector("[data-presentor-stage]");

      // Unmodified Target App serving X-Frame-Options: DENY and CSP frame-ancestors 'none' loads cleanly at 1440x900
      await expect
        .poll(() => telemetryEvents.find((e) => e.kind === "boot") ?? null)
        .toEqual({
          kind: "boot",
          bootCount: 1,
          innerWidth: 1440,
          innerHeight: 900,
          localStorageToken: null,
          cookie: "",
          indexedDbDraft: null,
          serverRequestCookieHeader: "",
        });

      // Verify HTML callout overlay (`z-index: 10`) hit-tests ABOVE the Session host in Chromium
      const hitOverlayId = await page1.evaluate(() => {
        const badge = document.getElementById("callout-badge")!;
        const rect = badge.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return hit?.id ?? null;
      });
      expect(hitOverlayId).toBe("callout-badge");

      // Write dirty state to localStorage, cookies, and IndexedDB during Launch 1
      await page1.evaluate(() => {
        const iframe = document.querySelector<HTMLIFrameElement>(
          '[data-presentor-session-frame="demo"]',
        )!;
        iframe.contentWindow!.postMessage("mutate-storage", "*");
      });

      await expect
        .poll(() => telemetryEvents.find((e) => e.kind === "after-write") ?? null)
        .toMatchObject({
          kind: "after-write",
          bootCount: 1,
          localStorageToken: "dirty-run-1",
          indexedDbDraft: "dirty-idb-run-1",
        });
      const afterWrite = telemetryEvents.find((e) => e.kind === "after-write")!;
      expect(afterWrite.cookie).toContain("client_rehearsal=dirty-run-1");
      expect(afterWrite.cookie).toContain("server_rehearsal=seeded-run-1");

      // Step Scene 1 -> Scene 2 (pure HTML) -> Scene 3 (mobile 390x844) without reloading the Session!
      await page1.keyboard.press("ArrowRight");
      await page1.keyboard.press("ArrowRight");
      await page1.evaluate(() => {
        const iframe = document.querySelector<HTMLIFrameElement>(
          '[data-presentor-session-frame="demo"]',
        )!;
        iframe.contentWindow!.postMessage("report-viewport", "*");
      });

      await expect
        .poll(
          () =>
            telemetryEvents.find(
              (e) => e.kind === "viewport" && e.innerWidth === 390 && e.innerHeight === 844,
            ) ?? null,
        )
        .toMatchObject({
          kind: "viewport",
          bootCount: 1,
          innerWidth: 390,
          innerHeight: 844,
          localStorageToken: "dirty-run-1",
        });
      expect(htmlPageLoads).toBe(1);

      // Step once more on Scene 3 to dispatch zero-dependency Bridge event into cross-origin Target App
      await page1.keyboard.press("ArrowRight");
      await expect
        .poll(
          () =>
            telemetryEvents.find(
              (e) =>
                e.kind === "bridge" &&
                (e.bridgeCustomEvents?.length ?? 0) === 1 &&
                (e.bridgePostMessages?.length ?? 0) === 1,
            ) ?? null,
          { timeout: 4000 },
        )
        .toMatchObject({
          kind: "bridge",
          bootCount: 1,
          bridgeCustomEvents: [{ event: "highlight-mobile", payload: { badge: "LIVE" } }],
          bridgePostMessages: [
            {
              source: "presentor",
              type: "presentor:message",
              event: "highlight-mobile",
              payload: { badge: "LIVE" },
            },
          ],
        });
    } finally {
      await app1.close();
    }

    // === LAUNCH 2: Verify ephemeral partition resets localStorage, cookies, and IndexedDB ===
    telemetryEvents.length = 0;
    const app2 = await electron.launch({
      args: [path.join(rootDir, "dist/electron/main.js"), "--deck", deckDir],
    });

    try {
      const page2 = await app2.firstWindow();
      await page2.waitForSelector("[data-presentor-stage]");

      await expect
        .poll(() => telemetryEvents.find((e) => e.kind === "boot") ?? null)
        .toEqual({
          kind: "boot",
          bootCount: 1,
          innerWidth: 1440,
          innerHeight: 900,
          localStorageToken: null,
          cookie: "",
          indexedDbDraft: null,
          serverRequestCookieHeader: "",
        });
      expect(htmlPageLoads).toBe(2);
    } finally {
      await app2.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(deckDir, { recursive: true, force: true });
  }
});

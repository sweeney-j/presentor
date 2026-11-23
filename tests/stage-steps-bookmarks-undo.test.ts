import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PresentorRuntime } from "../src/index.js";

const tempDirs: string[] = [];
const openRuntimes: PresentorRuntime[] = [];

async function createDeckFixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "presentor-steps-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, "utf8");
  }
  return dir;
}

afterEach(async () => {
  while (openRuntimes.length > 0) {
    const runtime = openRuntimes.pop();
    if (runtime) {
      await runtime.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("PresentorRuntime — Intra-Scene Steps, instant Bookmark jumps & navigation Undo", () => {
  it("executes registered intra-Scene Steps sequentially with { instant: false } before advancing to the next Scene", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        title: "Intra-Scene Progression Deck",
        scenes: ["01-intro.html", "02-divider.html", "03-closing.html"],
      }),
      "01-intro.html": `
        <h1>Intro</h1>
        <div class="log"></div>
        <script type="module">
          export default function (scene) {
            const log = scene.querySelector(".log");
            const append = (entry) => {
              log.textContent = log.textContent ? log.textContent + "|" + entry : entry;
            };

            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-diagram", "visible");
                append("s1-step1:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-diagram");
                append("s1-step1:back:" + instant);
              },
            });

            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-callout", "highlighted");
                append("s1-step2:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-callout");
                append("s1-step2:back:" + instant);
              },
            });
          }
        </script>
      `,
      "02-divider.html": `<h1>Pure HTML Divider (0 Steps)</h1>`,
      "03-closing.html": `
        <h1>Closing</h1>
        <div class="closing-log"></div>
        <script type="module">
          export default function (scene) {
            const log = scene.querySelector(".closing-log");
            scene.step({
              enter({ instant }) {
                log.textContent = "s3-step1:enter:" + instant;
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    const s1 = runtime.scenes[0]!.element;
    const s3 = runtime.scenes[2]!.element;

    // Initial mount rests on Scene 0 base state before any registered Step runs
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.stepCount).toBe(2);
    expect(runtime.activeScene.activeStepIndex).toBe(0);
    expect(s1.querySelector(".log")?.textContent).toBe("");
    expect(s1.getAttribute("data-diagram")).toBeNull();

    // ArrowRight #1 -> runs Scene 0 Step 1, stays on Scene 0
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(s1.getAttribute("data-diagram")).toBe("visible");
    expect(s1.getAttribute("data-callout")).toBeNull();
    expect(s1.querySelector(".log")?.textContent).toBe("s1-step1:enter:false");

    // Space #2 -> runs Scene 0 Step 2, stays on Scene 0
    runtime.pressKey(" ");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(2);
    expect(s1.getAttribute("data-callout")).toBe("highlighted");
    expect(s1.querySelector(".log")?.textContent).toBe(
      "s1-step1:enter:false|s1-step2:enter:false",
    );

    // ArrowRight #3 -> Scene 0's Steps are exhausted, transitions to Scene 1 (0 Steps)
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.id).toBe("02-divider");
    expect(runtime.activeScene.stepCount).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(0);

    // ArrowRight #4 -> Scene 1 has 0 Steps, transitions to Scene 2 base state
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeScene.id).toBe("03-closing");
    expect(runtime.activeScene.stepCount).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(0);
    expect(s3.querySelector(".closing-log")?.textContent).toBe("");

    // ArrowRight #5 -> runs Scene 2 Step 1
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(s3.querySelector(".closing-log")?.textContent).toBe("s3-step1:enter:false");

    // ArrowRight #6 at end of Deck clamps without re-running Step
    runtime.pressKey("ArrowRight");
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(s3.querySelector(".closing-log")?.textContent).toBe("s3-step1:enter:false");
  });

  it("steps backward with ArrowLeft, invoking leaving Step back({ instant: false }) hooks when provided and reversing Scene transitions cleanly", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-first.html", "02-second.html"],
      }),
      "01-first.html": `
        <div class="events"></div>
        <script type="module">
          export default function (scene) {
            const events = scene.querySelector(".events");
            const record = (msg) => {
              events.textContent = events.textContent ? events.textContent + "|" + msg : msg;
            };

            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-phase", "one");
                record("s1-1:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-phase");
                record("s1-1:back:" + instant);
              },
            });

            // Second Step omits optional back() hook
            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-note", "shown");
                record("s1-2:enter:" + instant);
              },
            });
          }
        </script>
      `,
      "02-second.html": `
        <div class="events"></div>
        <script type="module">
          export default function (scene) {
            const events = scene.querySelector(".events");
            const record = (msg) => {
              events.textContent = events.textContent ? events.textContent + "|" + msg : msg;
            };

            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-panel", "expanded");
                record("s2-1:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-panel");
                record("s2-1:back:" + instant);
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    const s1 = runtime.scenes[0]!.element;
    const s2 = runtime.scenes[1]!.element;

    // Advance all the way to Scene 1 Step 1 (4 forward steps: s1-1 -> s1-2 -> s2 base -> s2-1)
    runtime.pressKey("ArrowRight");
    runtime.pressKey("ArrowRight");
    runtime.pressKey("ArrowRight");
    runtime.pressKey("ArrowRight");

    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(s2.getAttribute("data-panel")).toBe("expanded");

    // ArrowLeft #1: leaves s2-1, invokes back({ instant: false }), stays on Scene 1 base state
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(0);
    expect(s2.getAttribute("data-panel")).toBeNull();
    expect(s2.querySelector(".events")?.textContent).toBe("s2-1:enter:false|s2-1:back:false");

    // ArrowLeft #2: reverses Scene 1 -> Scene 0 transition; Scene 0 Steps are still in their entered state
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(2);
    expect(s1.getAttribute("data-active")).toBe("true");
    expect(s2.getAttribute("data-active")).toBe("false");
    expect(s2.getAttribute("data-scene-position")).toBe("future");
    expect(s1.getAttribute("data-phase")).toBe("one");
    expect(s1.getAttribute("data-note")).toBe("shown");
    expect(s1.querySelector(".events")?.textContent).toBe("s1-1:enter:false|s1-2:enter:false");

    // ArrowLeft #3: leaves s1-2 (which has no back hook) cleanly without throwing
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(1);
    expect(s1.getAttribute("data-phase")).toBe("one");

    // ArrowLeft #4: leaves s1-1, invokes s1-1 back({ instant: false })
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(0);
    expect(s1.getAttribute("data-phase")).toBeNull();
    expect(s1.querySelector(".events")?.textContent).toBe(
      "s1-1:enter:false|s1-2:enter:false|s1-1:back:false",
    );

    // ArrowLeft #5 at start of Deck clamps cleanly without re-running back()
    runtime.pressKey("ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(0);
    expect(s1.querySelector(".events")?.textContent).toBe(
      "s1-1:enter:false|s1-2:enter:false|s1-1:back:false",
    );
  });

  it("jumps forward and backward to Bookmarks across Scene boundaries with 1-frame CSS transition suppression and synchronous { instant: true } hooks", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: [
          { src: "01-intro.html", bookmark: "Opening" },
          "02-checkout.html",
          "03-summary.html",
        ],
      }),
      "01-intro.html": `
        <style>
          .hero {
            opacity: 0.4;
            transition: opacity 400ms ease;
          }
          .hero.ready {
            opacity: 1;
          }
        </style>
        <div class="hero">Opening Hero</div>
        <script type="module">
          export default function (scene) {
            const hero = scene.querySelector(".hero");
            const pushLog = (msg) => {
              const stage = scene.root.closest("[data-presentor-stage]");
              const prev = stage.getAttribute("data-hook-log") || "";
              stage.setAttribute("data-hook-log", prev ? prev + "|" + msg : msg);
            };

            scene.step({
              enter({ instant }) {
                hero.classList.add("ready");
                const dur = window.getComputedStyle(hero).transitionDuration;
                pushLog("s1-1:enter:" + instant + ":dur=" + dur);
              },
              back({ instant }) {
                hero.classList.remove("ready");
                const dur = window.getComputedStyle(hero).transitionDuration;
                pushLog("s1-1:back:" + instant + ":dur=" + dur);
              },
            });
          }
        </script>
      `,
      "02-checkout.html": `
        <style>
          .card {
            opacity: 0;
            transition: opacity 350ms ease;
          }
          .card.promo { opacity: 0.6; }
          .card.mobile { opacity: 1; }
        </style>
        <div class="card">Checkout Card</div>
        <script type="module">
          export default function (scene) {
            const card = scene.querySelector(".card");
            const pushLog = (msg) => {
              const stage = scene.root.closest("[data-presentor-stage]");
              const prev = stage.getAttribute("data-hook-log") || "";
              stage.setAttribute("data-hook-log", prev ? prev + "|" + msg : msg);
            };

            scene.step({
              enter({ instant }) {
                card.classList.add("promo");
                scene.root.setAttribute("data-promo", "IO50");
                pushLog("s2-1:enter:" + instant);
              },
              back({ instant }) {
                card.classList.remove("promo");
                scene.root.removeAttribute("data-promo");
                pushLog("s2-1:back:" + instant);
              },
            });

            scene.step({
              bookmark: "Mobile Checkout",
              enter({ instant }) {
                card.classList.add("mobile");
                scene.root.setAttribute("data-viewport", "390x844");
                const dur = window.getComputedStyle(card).transitionDuration;
                pushLog("s2-2:enter:" + instant + ":dur=" + dur);
              },
              back({ instant }) {
                card.classList.remove("mobile");
                scene.root.removeAttribute("data-viewport");
                const dur = window.getComputedStyle(card).transitionDuration;
                pushLog("s2-2:back:" + instant + ":dur=" + dur);
              },
            });
          }
        </script>
      `,
      "03-summary.html": `
        <div class="summary">Summary</div>
        <script type="module">
          export default function (scene) {
            const pushLog = (msg) => {
              const stage = scene.root.closest("[data-presentor-stage]");
              const prev = stage.getAttribute("data-hook-log") || "";
              stage.setAttribute("data-hook-log", prev ? prev + "|" + msg : msg);
            };

            scene.step({
              bookmark: "Final Proof",
              enter({ instant }) {
                scene.root.setAttribute("data-proof", "verified");
                pushLog("s3-1:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-proof");
                pushLog("s3-1:back:" + instant);
              },
            });
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    expect(runtime.bookmarks.map((b) => b.name)).toEqual([
      "Opening",
      "Mobile Checkout",
      "Final Proof",
    ]);

    const s1 = runtime.scenes[0]!.element;
    const s2 = runtime.scenes[1]!.element;
    const s3 = runtime.scenes[2]!.element;
    const checkoutCard = s2.querySelector(".card")!;

    // Before jumping, normal CSS transition duration is in effect (not suppressed)
    expect(runtime.transitionsSuppressed).toBe(false);
    expect(window.getComputedStyle(checkoutCard).transitionDuration).not.toBe("0s");

    // Shift+ArrowLeft at the first Bookmark ("Opening") is a no-op
    runtime.pressKey("Shift+ArrowLeft");
    expect(runtime.activeStepIndex).toBe(0);
    expect(runtime.transitionsSuppressed).toBe(false);

    // Shift+ArrowRight jumps from "Opening" (beat 0, Scene 0) across s1-1, Scene 1 entry, s2-1 -> "Mobile Checkout" (beat 4, Scene 1 Step 2)
    runtime.pressKey("Shift+ArrowRight");

    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeScene.activeStepIndex).toBe(2);
    expect(runtime.activeStep.bookmark).toBe("Mobile Checkout");

    // Intermediate setup from both Scene 0 and Scene 1 Step 1 ran synchronously in order with { instant: true }
    expect(s1.querySelector(".hero")?.classList.contains("ready")).toBe(true);
    expect(s2.getAttribute("data-promo")).toBe("IO50");
    expect(s2.getAttribute("data-viewport")).toBe("390x844");
    expect(runtime.stageElement.getAttribute("data-hook-log")).toBe(
      "s1-1:enter:true:dur=0s|s2-1:enter:true|s2-2:enter:true:dur=0s",
    );

    // CSS transitions are suppressed synchronously on the current frame
    expect(runtime.transitionsSuppressed).toBe(true);
    expect(window.getComputedStyle(checkoutCard).transitionDuration).toBe("0s");

    // After 1 animation frame, CSS transitions are automatically restored
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    expect(runtime.transitionsSuppressed).toBe(false);
    expect(window.getComputedStyle(checkoutCard).transitionDuration).not.toBe("0s");

    // Jump directly to "Final Proof" via runtime API
    runtime.stageElement.setAttribute("data-hook-log", "");
    expect(runtime.jumpToBookmark("Final Proof")).toBe(true);
    expect(runtime.activeSceneIndex).toBe(2);
    expect(runtime.activeStep.bookmark).toBe("Final Proof");
    expect(s3.getAttribute("data-proof")).toBe("verified");
    expect(runtime.stageElement.getAttribute("data-hook-log")).toBe("s3-1:enter:true");
    expect(runtime.transitionsSuppressed).toBe(true);

    // Shift+ArrowRight at the last Bookmark is a no-op
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    expect(runtime.transitionsSuppressed).toBe(false);
    runtime.pressKey({ key: "ArrowRight", shiftKey: true });
    expect(runtime.activeStep.bookmark).toBe("Final Proof");
    expect(runtime.transitionsSuppressed).toBe(false);

    // Shift+ArrowLeft jumps backward across Scene 2 -> Scene 1 to "Mobile Checkout", running s3-1:back({ instant: true })
    runtime.stageElement.setAttribute("data-hook-log", "");
    runtime.pressKey({ key: "ArrowLeft", shiftKey: true });
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStep.bookmark).toBe("Mobile Checkout");
    expect(s3.getAttribute("data-proof")).toBeNull();
    expect(runtime.stageElement.getAttribute("data-hook-log")).toBe("s3-1:back:true");
    expect(runtime.transitionsSuppressed).toBe(true);

    // Shift+ArrowLeft again jumps all the way back to "Opening" (Scene 0), running s2-2, s2-1, s1-1 back({ instant: true }) in LIFO order
    runtime.stageElement.setAttribute("data-hook-log", "");
    runtime.pressKey("Shift+ArrowLeft");
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeScene.activeStepIndex).toBe(0);
    expect(runtime.activeStep.bookmark).toBe("Opening");
    expect(s2.getAttribute("data-viewport")).toBeNull();
    expect(s2.getAttribute("data-promo")).toBeNull();
    expect(s1.querySelector(".hero")?.classList.contains("ready")).toBe(false);
    expect(runtime.stageElement.getAttribute("data-hook-log")).toBe(
      "s2-2:back:true:dur=0s|s2-1:back:true|s1-1:back:true:dur=0s",
    );
  });

  it("reverses single-step moves smoothly ({ instant: false }) and snaps directly back from accidental Bookmark jumps ({ instant: true }) via Undo (Z)", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["01-intro.html", "02-checkout.html", "03-architecture.html"],
      }),
      "01-intro.html": `
        <div class="title">Intro</div>
        <script type="module">
          export default function (scene) {
            scene.bookmark("Opening");
            const log = (msg) => {
              const stage = scene.root.closest("[data-presentor-stage]");
              const prev = stage.getAttribute("data-undo-log") || "";
              stage.setAttribute("data-undo-log", prev ? prev + "|" + msg : msg);
            };

            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-diagram", "shown");
                log("s1-1:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-diagram");
                log("s1-1:back:" + instant);
              },
            });
          }
        </script>
      `,
      "02-checkout.html": `
        <div class="checkout">Checkout</div>
        <script type="module">
          export default function (scene) {
            const log = (msg) => {
              const stage = scene.root.closest("[data-presentor-stage]");
              const prev = stage.getAttribute("data-undo-log") || "";
              stage.setAttribute("data-undo-log", prev ? prev + "|" + msg : msg);
            };

            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-promo", "applied");
                log("s2-1:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-promo");
                log("s2-1:back:" + instant);
              },
            });

            scene.step({
              enter({ instant }) {
                scene.root.setAttribute("data-route", "/cart");
                log("s2-2:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-route");
                log("s2-2:back:" + instant);
              },
            });

            scene.step({
              bookmark: "Mobile Checkout",
              enter({ instant }) {
                scene.root.setAttribute("data-viewport", "390x844");
                log("s2-3:enter:" + instant);
              },
              back({ instant }) {
                scene.root.removeAttribute("data-viewport");
                log("s2-3:back:" + instant);
              },
            });
          }
        </script>
      `,
      "03-architecture.html": `
        <div class="arch">Architecture</div>
        <script type="module">
          export default function (scene) {
            scene.bookmark("DB Architecture");
          }
        </script>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    const s1 = runtime.scenes[0]!.element;
    const s2 = runtime.scenes[1]!.element;

    // Empty history at launch: Undo is a clean no-op, and clamped ArrowLeft does not pollute history
    expect(runtime.canUndo).toBe(false);
    runtime.pressKey("ArrowLeft");
    expect(runtime.canUndo).toBe(false);
    expect(runtime.undo()).toBe(false);

    // 1. Single-step forward (0 -> 1), then Undo via Z: smoothly reverses single step with { instant: false }
    runtime.pressKey("ArrowRight");
    expect(runtime.activeStepIndex).toBe(1);
    expect(runtime.canUndo).toBe(true);

    runtime.stageElement.setAttribute("data-undo-log", "");
    runtime.pressKey("z");
    expect(runtime.activeStepIndex).toBe(0);
    expect(runtime.canUndo).toBe(false);
    expect(runtime.transitionsSuppressed).toBe(false);
    expect(s1.getAttribute("data-diagram")).toBeNull();
    expect(runtime.stageElement.getAttribute("data-undo-log")).toBe("s1-1:back:false");

    // 2. Walkthrough Scenario 3:
    // Advance one beat to Step 1, jump forward to "Mobile Checkout" (Step 5), then accidentally jump back to "Opening" (Step 0)
    runtime.pressKey("ArrowRight"); // 0 -> 1 (pushes 0)
    runtime.pressKey("Shift+ArrowRight"); // 1 -> 5 "Mobile Checkout" (pushes 1)
    expect(runtime.activeStepIndex).toBe(5);
    expect(runtime.activeStep.bookmark).toBe("Mobile Checkout");

    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

    // Accidental jump all the way back to "Opening" (5 -> 0, pushes 5)
    expect(runtime.jumpToBookmark("Opening")).toBe(true);
    expect(runtime.activeStepIndex).toBe(0);
    expect(s2.getAttribute("data-viewport")).toBeNull();

    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

    // Press Z (Undo): pops 5 and snaps directly from Step 0 right back to Step 5 ("Mobile Checkout") with { instant: true }!
    runtime.stageElement.setAttribute("data-undo-log", "");
    runtime.pressKey("Z");
    expect(runtime.activeSceneIndex).toBe(1);
    expect(runtime.activeStepIndex).toBe(5);
    expect(runtime.activeStep.bookmark).toBe("Mobile Checkout");
    expect(runtime.transitionsSuppressed).toBe(true);
    expect(s1.getAttribute("data-diagram")).toBe("shown");
    expect(s2.getAttribute("data-promo")).toBe("applied");
    expect(s2.getAttribute("data-route")).toBe("/cart");
    expect(s2.getAttribute("data-viewport")).toBe("390x844");
    expect(runtime.stageElement.getAttribute("data-undo-log")).toBe(
      "s1-1:enter:true|s2-1:enter:true|s2-2:enter:true|s2-3:enter:true",
    );

    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

    // Press Z again: pops 1 and snaps from Step 5 back to Step 1 with { instant: true }
    runtime.stageElement.setAttribute("data-undo-log", "");
    expect(runtime.undo()).toBe(true);
    expect(runtime.activeSceneIndex).toBe(0);
    expect(runtime.activeStepIndex).toBe(1);
    expect(runtime.transitionsSuppressed).toBe(true);
    expect(runtime.stageElement.getAttribute("data-undo-log")).toBe(
      "s2-3:back:true|s2-2:back:true|s2-1:back:true",
    );

    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

    // Press Z a final time: pops 0 (single-step move 1 -> 0) smoothly with { instant: false }
    runtime.stageElement.setAttribute("data-undo-log", "");
    runtime.pressKey("Z");
    expect(runtime.activeStepIndex).toBe(0);
    expect(runtime.transitionsSuppressed).toBe(false);
    expect(runtime.canUndo).toBe(false);
    expect(runtime.stageElement.getAttribute("data-undo-log")).toBe("s1-1:back:false");
  });

  it("unsuppresses CSS transitions immediately when a normal Step follows a Bookmark jump in the same frame, undoes Step Back, and validates unknown targets", async () => {
    const deckDir = await createDeckFixture({
      "deck.json": JSON.stringify({
        scenes: ["deck.html"],
      }),
      "deck.html": `
        <style>
          .box { opacity: 0; transition: opacity 250ms linear; }
          .box.on { opacity: 1; }
        </style>
        <section id="one" data-bookmark="Start">
          <div class="box">One</div>
        </section>
        <section id="two" data-bookmark="Middle">
          <div class="box">Two</div>
          <script type="module">
            export default function (scene) {
              const box = scene.querySelector(".box");
              scene.step({
                enter({ instant }) {
                  box.classList.add("on");
                  scene.root.setAttribute("data-dur-on-enter", window.getComputedStyle(box).transitionDuration);
                  scene.root.setAttribute("data-instant-on-enter", String(instant));
                },
                back({ instant }) {
                  box.classList.remove("on");
                  scene.root.setAttribute("data-instant-on-back", String(instant));
                },
              });
            }
          </script>
        </section>
      `,
    });

    const runtime = await PresentorRuntime.open(deckDir);
    openRuntimes.push(runtime);

    expect(runtime.bookmarks.map((b) => b.name)).toEqual(["Start", "Middle"]);

    // Jump instantly to "Middle" (suppresses transitions on this frame)...
    runtime.pressKey("Shift+ArrowRight");
    expect(runtime.transitionsSuppressed).toBe(true);

    // ...then immediately press ArrowRight within the SAME frame: normal step unsuppresses transitions first!
    runtime.pressKey("ArrowRight");
    const s2 = runtime.scenes[1]!.element;
    expect(runtime.transitionsSuppressed).toBe(false);
    expect(s2.getAttribute("data-instant-on-enter")).toBe("false");
    expect(s2.getAttribute("data-dur-on-enter")).not.toBe("0s");

    // Step Back (ArrowLeft) then Undo (Z) re-enters the Step smoothly with { instant: false }
    runtime.pressKey("ArrowLeft");
    expect(s2.getAttribute("data-instant-on-back")).toBe("false");
    expect(s2.querySelector(".box")?.classList.contains("on")).toBe(false);

    runtime.pressKey("Z");
    expect(s2.querySelector(".box")?.classList.contains("on")).toBe(true);
    expect(s2.getAttribute("data-instant-on-enter")).toBe("false");

    // Unknown Bookmark or Scene throws a clear error
    expect(() => runtime.jumpToBookmark("Does Not Exist")).toThrow(/Unknown Bookmark/);
    expect(() => runtime.jumpToScene("nonexistent-scene")).toThrow(/Unknown Scene/);
  });
});

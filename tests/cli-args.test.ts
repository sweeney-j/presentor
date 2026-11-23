import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli-args.js";

describe("presentor CLI argument resolution", () => {
  it("resolves `presentor <deck-dir>` in present mode relative to cwd", () => {
    const parsed = parseCliArgs(["./demos/keynote"], "/workspace");
    expect(parsed).toEqual({
      mode: "present",
      deckDir: path.resolve("/workspace", "./demos/keynote"),
    });
  });

  it("resolves `--deck <deck-dir>` flag passed to the Electron main entry", () => {
    const parsed = parseCliArgs(["dist/electron/main.js", "--deck", "/tmp/my-deck"], "/workspace");
    expect(parsed).toEqual({
      mode: "present",
      deckDir: "/tmp/my-deck",
    });
  });

  it("resolves `presentor dev <deck-dir>` and `--mode dev` in authoring dev mode", () => {
    expect(parseCliArgs(["dev", "./demos/keynote"], "/workspace")).toEqual({
      mode: "dev",
      deckDir: path.resolve("/workspace", "./demos/keynote"),
    });
    expect(
      parseCliArgs(["dist/electron/main.js", "--mode", "dev", "--deck", "/tmp/my-deck"], "/workspace"),
    ).toEqual({
      mode: "dev",
      deckDir: "/tmp/my-deck",
    });
  });

  it("supports `--preflight` and `--run-preflight` flags on `presentor dev`", () => {
    expect(parseCliArgs(["dev", "--preflight", "./demos/keynote"], "/workspace")).toEqual({
      mode: "dev",
      deckDir: path.resolve("/workspace", "./demos/keynote"),
      runPreflight: true,
    });
    expect(parseCliArgs(["dev", "./demos/keynote", "--run-preflight"], "/workspace")).toEqual({
      mode: "dev",
      deckDir: path.resolve("/workspace", "./demos/keynote"),
      runPreflight: true,
    });
  });

  it("supports `--windowed` and `--no-fullscreen` flags to opt out of automatic fullscreen in present mode", () => {
    expect(parseCliArgs(["--windowed", "./demos/keynote"], "/workspace")).toEqual({
      mode: "present",
      deckDir: path.resolve("/workspace", "./demos/keynote"),
      windowed: true,
    });
    expect(
      parseCliArgs(["dist/electron/main.js", "--deck", "/tmp/my-deck", "--no-fullscreen"], "/workspace"),
    ).toEqual({
      mode: "present",
      deckDir: "/tmp/my-deck",
      windowed: true,
    });
  });

  it("throws without `<deck-dir>` in CLI mode, while allowing missing `<deck-dir>` when `allowMissingDeckDir: true` is passed for Electron desktop app launch", () => {
    expect(() => parseCliArgs([], "/workspace")).toThrow(/Usage: presentor \[dev\] <deck-dir>/);
    expect(
      parseCliArgs(["dist/electron/main.js"], "/workspace", { allowMissingDeckDir: true }),
    ).toEqual({
      mode: "present",
    });
    expect(
      parseCliArgs(["dist/electron/main.js", "--mode", "dev"], "/workspace", {
        allowMissingDeckDir: true,
      }),
    ).toEqual({
      mode: "dev",
    });
  });
});

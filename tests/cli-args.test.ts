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
});

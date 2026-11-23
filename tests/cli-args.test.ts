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
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ArtifactPinModes,
  classifyPinIntent,
  isArtifactFullyLocked,
  pinsForIntent,
  relativeClockOf,
} from "../src/protocol/index.ts";

const BADGES = ["certified", "derived", "draft"] as const;

test("each save intent sets the pins it is read back from, whatever the trust badge", () => {
  for (const badge of BADGES) {
    const live = pinsForIntent("live", badge);
    const snapshot = pinsForIntent("snapshot", badge);
    // Only official logic publishes upgrades to follow.
    const logic_mode = badge === "certified" ? "follow" : "pinned";
    assert.deepEqual(live, {
      logic_mode,
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    assert.deepEqual(snapshot, {
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    assert.equal(classifyPinIntent(live, badge), "live");
    assert.equal(classifyPinIntent(snapshot, badge), "snapshot");
    assert.equal(
      classifyPinIntent({ ...live, logic_mode: "follow" }, badge),
      badge === "certified" ? "live" : "custom",
    );
    assert.equal(classifyPinIntent({ ...live, clock_mode: "trial" }, badge), "custom");
    assert.equal(classifyPinIntent({ ...snapshot, vintage_mode: "latest" }, badge), "custom");
  }
  const relative = { kind: "trailing", count: 6, unit: "month" } as const;
  assert.deepEqual(
    pinsForIntent("snapshot", "certified", relative),
    pinsForIntent("snapshot", "certified"),
  );
  const live = pinsForIntent("live", "certified", relative);
  assert.ok("relative_clock" in live);
  assert.deepEqual(live.relative_clock, relative);
});

test("a live view moves by the window its card covers, whichever way the periods were asked for", () => {
  const months = (count: number) =>
    Array.from({ length: count }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);
  const windows = [
    [["2026-11"], { kind: "latest" }],
    [months(11), { kind: "trailing", count: 11, unit: "month" }],
    [["2024-11", "2025-11", "2026-11"], { kind: "trailing", count: 3, unit: "year" }],
    [["2024", "2025"], { kind: "trailing", count: 2, unit: "year" }],
    [["2026-Q1", "2026-Q2", "2026-Q3"], { kind: "trailing", count: 9, unit: "month" }],
    [["2026-01", "2026-11"], { kind: "latest" }],
  ] as const;
  for (const [points, window] of windows)
    assert.deepEqual(relativeClockOf({ meta: { clock_points: [...points] } } as never), window);
});

test("an artifact is fully locked only when logic, data and clock are all pinned", () => {
  const locked: ArtifactPinModes = {
    logic_pin: { mode: "pinned" },
    vintage_pin: { mode: "pinned" },
    clock_pin: { mode: "fixed" },
  };
  assert.equal(isArtifactFullyLocked(locked), true);
  for (const loosened of [
    { logic_pin: { mode: "follow" } },
    { vintage_pin: { mode: "latest" } },
    { clock_pin: { mode: "relative" } },
  ] satisfies Partial<ArtifactPinModes>[])
    assert.equal(isArtifactFullyLocked({ ...locked, ...loosened }), false);
});

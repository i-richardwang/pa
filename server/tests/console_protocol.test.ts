import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ArtifactPinModes,
  classifyPinIntent,
  isArtifactFullyLocked,
  pinsForIntent,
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

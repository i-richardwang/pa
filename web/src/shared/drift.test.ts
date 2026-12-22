import { describe, expect, test } from "bun:test";
import type { ArtifactDrift } from "@pa/server/console-protocol";
import { describeDrift, driftEmptyMessage, driftTargets } from "./drift";

describe("drift", () => {
  test("describeDrift 标出逻辑、数据与依赖漂移", () => {
    const drift = {
      artifact_id: "a1",
      logic: {
        status: "drifted",
        unit_id: "u",
        resolved_version: "1.0.0",
        latest_version: "1.1.0",
      },
      vintage: { status: "current", resolved_vintage: "v1", current_vintage: "v1" },
      closure: { status: "drifted", recorded_digest: "x", current_digest: "y" },
      clock: { mode: "fixed", resolved: { kind: "latest" } },
    } as unknown as ArtifactDrift;
    expect(describeDrift(drift).map((line) => [line.label, line.drifted])).toEqual([
      ["逻辑", true],
      ["数据", false],
      ["依赖", true],
    ]);
    expect(driftTargets(drift)).toEqual({ logic: true, vintage: false });
    expect(driftTargets({ status: "unavailable", message: "x" } as ArtifactDrift)).toEqual({
      logic: false,
      vintage: false,
    });
  });

  test("driftEmptyMessage 区分不可比、匿名隐藏、无共同维度行与可比表格", () => {
    expect(
      driftEmptyMessage({
        comparable: false,
        note: "两侧指标量纲不同",
        deltas: [],
        suppressed_delta_count: 0,
      }),
    ).toBe("两侧指标量纲不同");
    expect(
      driftEmptyMessage({ comparable: false, deltas: [], suppressed_delta_count: 0 }),
    ).toContain("输出列或维度结构已变化");
    expect(
      driftEmptyMessage({ comparable: true, deltas: [], suppressed_delta_count: 2 }),
    ).toContain("少于最小样本量而隐藏");
    expect(
      driftEmptyMessage({ comparable: true, deltas: [], suppressed_delta_count: 0 }),
    ).toContain("没有可对齐的共同维度行");
    expect(
      driftEmptyMessage({
        comparable: true,
        deltas: [
          {
            key_values: { org_name: "Org A" },
            measure_key: "hc",
            measure_title: "人数",
            reference_value: 10,
            current_value: 10,
            diff: 0,
            pct_change: 0,
          },
        ],
        suppressed_delta_count: 0,
      }),
    ).toBeNull();
  });
});

import type { ChartInk } from "../chart_config.ts";

/**
 * One bar of a list: from the left edge over a faint track, or, where figures of both signs are
 * listed, from a zero line in the middle.
 */
export function DivergingBar({
  value,
  extent,
  diverging,
  color,
  outline,
  thickness,
  shape,
  benchmark,
  benchmarkTitle,
}: {
  /** Zero, or a difference that reads as zero, draws no bar. */
  value: number;
  /** The largest size among the figures of the list. */
  extent: number;
  diverging: boolean;
  color: string;
  /** Draws the edge of a bar that stands for a comparison. */
  outline?: string;
  thickness: number;
  shape: ChartInk["bar"]["rank"];
  benchmark?: number;
  benchmarkTitle?: string;
}) {
  const track = shape === "track" && !diverging;
  const radius = shape === "square" ? 0 : 999;
  const origin = diverging ? 50 : 0;
  const scale = (v: number) => (v / extent) * (100 - origin);
  const length = Math.abs(scale(value));
  return (
    <div
      className={`relative w-full min-w-16 ${track ? "bg-trans-5" : ""}`}
      style={{ height: shape === "round" ? thickness + 2 : thickness, borderRadius: radius }}
    >
      {diverging && (
        <span
          data-axis="zero"
          className="absolute -inset-y-1.5 left-1/2 border-gray-weak border-l"
        />
      )}
      {length > 0 && (
        <span
          aria-hidden="true"
          data-bar={value < 0 ? "negative" : "positive"}
          className="absolute inset-y-0"
          style={{
            borderRadius:
              track || !radius
                ? radius
                : value < 0
                  ? `${radius}px 0 0 ${radius}px`
                  : `0 ${radius}px ${radius}px 0`,
            background: color,
            ...(outline && { border: `1px solid ${outline}` }),
            left: `${value < 0 ? origin - length : origin}%`,
            width: `${length}%`,
          }}
        />
      )}
      {benchmark !== undefined && (
        <span
          title={benchmarkTitle}
          data-benchmark="true"
          className="absolute -inset-y-1 z-1 border-chart-benchmark border-l border-dashed"
          style={{ left: `${origin + scale(benchmark)}%` }}
        />
      )}
    </div>
  );
}

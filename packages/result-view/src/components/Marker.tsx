import { referenceFill } from "../compiler/chart_render.ts";
import type { ChartMark } from "./ViewModels.ts";

/** The mark a series is drawn with, in small: what legends and readouts name it by. */
export function Marker({
  color,
  mark,
  reference = false,
}: {
  color: string;
  mark: ChartMark;
  reference?: boolean;
}) {
  if (mark === "line")
    return (
      <span aria-hidden="true" className="flex w-3 shrink-0 gap-0.5">
        <span className="h-0.5 flex-1 rounded-full" style={{ backgroundColor: color }} />
        {reference && (
          <span className="h-0.5 flex-1 rounded-full" style={{ backgroundColor: color }} />
        )}
      </span>
    );
  return (
    <span
      aria-hidden="true"
      className={`size-2 shrink-0 ${mark === "point" ? "rotate-45 rounded-[1px]" : "rounded-[2px]"} ${reference ? "border" : ""}`}
      style={
        reference
          ? { backgroundColor: referenceFill(color), borderColor: color }
          : { backgroundColor: color }
      }
    />
  );
}

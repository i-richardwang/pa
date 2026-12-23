import { useQuery } from "@tanstack/react-query";
import { SquareChartGanttIcon } from "lucide-react";
import type { ReactElement } from "react";
import { officialViewsQueryOptions } from "#/queries";

/** The official views by name, for a reader who would rather look than ask. */
export function OfficialViews({ onRun }: { onRun: (id: string) => void }): ReactElement | null {
  const { data: views } = useQuery(officialViewsQueryOptions);
  if (!views?.length) return null;
  return (
    <section aria-label="官方视图" className="flex flex-col items-center gap-2">
      <h3 className="text-2xs text-tertiary">或直接打开官方视图</h3>
      <div className="grid max-w-140 grid-cols-2 gap-x-1 gap-y-0.5 sm:flex sm:flex-wrap sm:justify-center">
        {views.map((view) => (
          <button
            className="pa-focus inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-primary text-xs hover:bg-trans-5"
            key={view.id}
            onClick={() => onRun(view.id)}
            title={view.description}
            type="button"
          >
            <SquareChartGanttIcon aria-hidden="true" className="size-3.5 shrink-0 text-tertiary" />
            <span className="min-w-0 truncate">{view.title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

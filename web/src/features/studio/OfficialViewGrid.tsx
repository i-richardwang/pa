import { useQuery } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import type { ReactElement } from "react";
import { officialViewsQueryOptions } from "#/queries";
import { Badge } from "#/ui/index";

/** The official views as a place to start from when nothing is on screen yet. */
export function OfficialViewGrid({ onRun }: { onRun: (id: string) => void }): ReactElement | null {
  const { data: views } = useQuery(officialViewsQueryOptions);
  if (!views?.length) return null;
  return (
    <section className="flex w-full flex-col gap-3">
      <h2 className="font-medium text-primary text-sm">从官方预设视图快速开始</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {views.map((view) => (
          <button
            className="group flex cursor-pointer flex-col gap-1.5 rounded-lg border border-trans-10 bg-surface-primary p-3.5 text-left transition-colors hover:bg-trans-5 pa-focus"
            key={view.id}
            onClick={() => onRun(view.id)}
            type="button"
          >
            <span className="flex items-center justify-between gap-2">
              <span className="font-book text-primary text-sm">{view.title}</span>
              <PlayIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-secondary opacity-0 transition-opacity group-hover:opacity-100"
              />
            </span>
            <span className="flex flex-wrap items-center gap-1">
              {view.domain ? <Badge>{view.domain}</Badge> : null}
              <Badge>{view.metrics.length} 项官方指标</Badge>
            </span>
            {view.description ? (
              <span className="line-clamp-2 text-2xs text-secondary leading-5">
                {view.description}
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </section>
  );
}

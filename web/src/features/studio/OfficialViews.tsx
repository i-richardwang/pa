import { useQuery } from "@tanstack/react-query";
import { ArrowRightIcon, SquareChartGanttIcon } from "lucide-react";
import type { ReactElement } from "react";
import { officialViewsQueryOptions } from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import { Button, Magpie } from "#/ui/index";

const PREVIEW_SIZE = 6;

export function OfficialViews({
  onRun,
  onBrowse,
}: {
  onRun: (id: string) => void;
  onBrowse: () => void;
}): ReactElement | null {
  const { data: views, isPending, error, refetch } = useQuery(officialViewsQueryOptions);
  if (!isPending && !views?.length && !error) return null;
  return (
    <section aria-label="官方视图" className="flex flex-col gap-1.5">
      <header className="flex min-h-7 items-center justify-between gap-2 px-1">
        <h3 className="font-medium text-caption text-ink-2">直接打开官方视图</h3>
        {views && views.length > PREVIEW_SIZE ? (
          <Button onClick={onBrowse} size="xs" variant="tertiary-subtle">
            查看全部
            <ArrowRightIcon aria-hidden="true" />
          </Button>
        ) : null}
      </header>
      {error ? (
        <LoadFailure error={error} retry={() => void refetch()} />
      ) : (
        <ul
          aria-busy={isPending}
          className="grid grid-cols-2 gap-x-1 gap-y-0.5 @lg/start:grid-cols-3"
        >
          {isPending
            ? Array.from({ length: PREVIEW_SIZE }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 每个占位只代表网格中的固定位置
                <li aria-hidden="true" className="flex h-9 items-center px-1" key={index}>
                  <Magpie.Skeleton className="w-3/4" />
                </li>
              ))
            : views?.slice(0, PREVIEW_SIZE).map((view) => (
                <li key={view.id}>
                  <button
                    className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-1 py-1.5 text-left text-caption text-ink-soft transition-colors hover:bg-hover hover:text-ink pointer-coarse:min-h-11"
                    onClick={() => onRun(view.id)}
                    title={[view.title, view.description].filter(Boolean).join("\n")}
                    type="button"
                  >
                    <SquareChartGanttIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-ink-2"
                    />
                    <span className="min-w-0 truncate pointer-coarse:whitespace-normal">
                      {view.title}
                    </span>
                  </button>
                </li>
              ))}
        </ul>
      )}
    </section>
  );
}

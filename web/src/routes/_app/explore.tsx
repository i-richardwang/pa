import { createFileRoute } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { WorkbenchView } from "#/features/explore";
import { catalogQueryOptions, queryRunQueryOptions } from "#/queries";

export type ExploreSearch = {
  metric?: string;
  from_run?: string;
  from_board?: string;
  dim?: string;
};

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateExploreSearch(search: Record<string, unknown>): ExploreSearch {
  const metric = readNonEmptyString(search.metric);
  const fromRun = readNonEmptyString(search.from_run);
  const fromBoard = readNonEmptyString(search.from_board);
  const dim = readNonEmptyString(search.dim);
  return {
    ...(metric ? { metric } : {}),
    ...(fromRun ? { from_run: fromRun } : {}),
    ...(fromBoard ? { from_board: fromBoard } : {}),
    ...(dim ? { dim } : {}),
  };
}

export const Route = createFileRoute("/_app/explore")({
  validateSearch: validateExploreSearch,
  loaderDeps: ({ search }) => ({ fromRun: search.from_run }),
  loader: async ({ context, deps }) => {
    const tasks: Promise<unknown>[] = [context.queryClient.prefetchQuery(catalogQueryOptions)];
    if (deps.fromRun) {
      tasks.push(context.queryClient.prefetchQuery(queryRunQueryOptions(deps.fromRun)));
    }
    await Promise.all(tasks);
  },
  head: () => ({
    meta: [{ title: "探索 · PA 人员分析" }],
  }),
  component: ExploreRoute,
});

function ExploreRoute(): ReactElement {
  const { metric, from_run: fromRun, from_board: fromBoard, dim } = Route.useSearch();
  return (
    <WorkbenchView
      dim={dim}
      fromBoard={fromBoard}
      fromRun={fromRun}
      metric={metric}
      mode="explore"
    />
  );
}

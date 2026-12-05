import { createFileRoute } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { WorkbenchView } from "#/features/explore";
import { catalogQueryOptions, queryRunQueryOptions } from "#/queries";

export type ExploreSearch = {
  metric?: string;
  from_run?: string;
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
  const dim = readNonEmptyString(search.dim);
  return {
    ...(metric ? { metric } : {}),
    ...(fromRun ? { from_run: fromRun } : {}),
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
  const { metric, from_run: fromRun, dim } = Route.useSearch();
  return <WorkbenchView dim={dim} fromRun={fromRun} metric={metric} mode="explore" />;
}

import { LoadingMark } from "@pa/result-view";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { LoadFailure } from "#/shared/LoadFailure";
import { EmptyPanel } from "#/ui/index";

export type QueryProgress = Pick<UseQueryResult, "error" | "isPending" | "refetch">;

/** What a list or sheet shows in place of its content: loading, a failure, or that there is none. */
export function QueryState({ query }: { query: QueryProgress }): ReactElement {
  if (query.isPending) return <LoadingMark className="py-16" />;
  if (query.error) return <LoadFailure error={query.error} retry={() => void query.refetch()} />;
  return <EmptyPanel description="它可能已经下线，或你没有查看权限。" text="找不到这项内容" />;
}

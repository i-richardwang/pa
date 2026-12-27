import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { LoadFailure } from "#/shared/LoadFailure";
import { EmptyPanel, Magpie } from "#/ui/index";

export type QueryProgress = Pick<UseQueryResult, "error" | "isPending" | "refetch">;

/** What a list or sheet shows in place of its content: loading, a failure, or that there is none. */
export function QueryState({ query }: { query: QueryProgress }): ReactElement {
  if (query.isPending)
    return (
      <div className="grid place-items-center py-16">
        <Magpie.Spinner aria-label="正在读取" size="lg" />
      </div>
    );
  if (query.error) return <LoadFailure error={query.error} retry={() => void query.refetch()} />;
  return <EmptyPanel description="它可能已经下线，或你没有查看权限。" text="找不到这项内容" />;
}

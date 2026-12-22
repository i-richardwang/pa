import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  artifactsQueryOptions,
  boardsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import type { Mention } from "./copilot_context";

export interface Mentionable extends Mention {
  hint: string;
}

/** Where a typed `@` opens the picker: at the start of a word, so not within an address. */
export function typedMention(before: string, after: string, caret: number): number | undefined {
  const at = caret - 1;
  if (after.length !== before.length + 1 || after[at] !== "@") return undefined;
  return at === 0 || !/[\w.+-]/.test(after[at - 1] ?? "") ? at : undefined;
}

/** Everything the user may point the agent at, read once it is asked for. */
export function useMentionables(enabled: boolean): { items: Mentionable[]; loading: boolean } {
  const metrics = useQuery({ ...certifiedUnitsQueryOptions, enabled });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled });
  const official = useQuery({ ...officialViewsQueryOptions, enabled });
  const saved = useQuery({ ...artifactsQueryOptions, enabled });
  const boards = useQuery({ ...boardsQueryOptions(), enabled });
  const workspace = useQuery({ ...workspaceQueryOptions, enabled });
  const items = useMemo(() => {
    const listed = (
      kind: Mention["kind"],
      hint: string,
      entries: readonly { id: string; title: string; archived?: boolean }[] = [],
    ) =>
      entries.flatMap(({ id, title, archived }) => (archived ? [] : [{ kind, hint, id, title }]));
    return [
      ...listed("metric", "官方指标", metrics.data),
      ...listed("metric", "我的指标", personal.data),
      ...listed("view", "官方视图", official.data),
      ...listed("view", "已存视图", saved.data),
      ...listed("board", "看板", boards.data),
      ...listed("source", "数据源", workspace.data?.sources),
    ];
  }, [metrics.data, personal.data, official.data, saved.data, boards.data, workspace.data]);
  const loading = [metrics, personal, official, saved, boards, workspace].some((q) => q.isLoading);
  return { items, loading };
}

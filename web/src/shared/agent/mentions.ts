import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  artifactsQueryOptions,
  boardsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { savedViewContexts } from "../saved_view";
import type { Mention } from "./copilot_context";

export interface MentionGroup {
  value: string;
  items: Mention[];
}

/** Where a typed `@` opens the picker: at the start of a word, so not within an address. */
export function typedMention(before: string, after: string, caret: number): number | undefined {
  const at = caret - 1;
  if (after.length !== before.length + 1 || after[at] !== "@") return undefined;
  return at === 0 || !/[\w.+-]/.test(after[at - 1] ?? "") ? at : undefined;
}

/** Everything the user may point the agent at, read once it is asked for. */
export function useMentionables(enabled: boolean) {
  const metrics = useQuery({ ...certifiedUnitsQueryOptions, enabled });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled });
  const official = useQuery({ ...officialViewsQueryOptions, enabled });
  const saved = useQuery({ ...artifactsQueryOptions, enabled });
  const boards = useQuery({ ...boardsQueryOptions(), enabled });
  const terms = useQuery({ ...visibleTermsQueryOptions, enabled });
  const workspace = useQuery({ ...workspaceQueryOptions, enabled });
  const groups = useMemo(() => {
    const listed = (
      kind: Mention["kind"],
      value: string,
      entries: readonly { id: string; title: string; archived?: boolean }[] = [],
    ): MentionGroup[] => {
      const items = entries.flatMap(({ id, title, archived }) =>
        archived ? [] : [{ kind, id, title }],
      );
      return items.length > 0 ? [{ value, items }] : [];
    };
    return [
      ...listed("metric", "官方指标", metrics.data),
      ...listed("metric", "我的指标", personal.data),
      ...listed("view", "官方视图", official.data),
      ...listed("view", "已存视图", saved.data),
      ...listed("board", "看板", boards.data),
      ...listed(
        "term",
        "业务术语",
        terms.data?.map(({ id, name }) => ({ id, title: name })),
      ),
      ...listed("source", "数据源", workspace.data?.sources),
    ];
  }, [
    metrics.data,
    personal.data,
    official.data,
    saved.data,
    boards.data,
    terms.data,
    workspace.data,
  ]);
  const sources = [metrics, personal, official, saved, boards, terms, workspace];
  const failed = sources.filter((source) => source.isError);
  return {
    savedContexts: useMemo(() => savedViewContexts(saved.data ?? []), [saved.data]),
    aliases: useMemo(
      () => new Map(terms.data?.map((term) => [term.id, term.aliases])),
      [terms.data],
    ),
    groups,
    loading: sources.some((source) => source.isLoading),
    incomplete: failed.length > 0,
    retry: () => {
      for (const source of failed) void source.refetch();
    },
    retrying: failed.some((source) => source.isFetching),
  };
}

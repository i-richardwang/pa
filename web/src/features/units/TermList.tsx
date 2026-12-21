import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useMemo } from "react";
import {
  buildTermMemberOptions,
  filterBusinessTerms,
  TERM_MEMBER_KIND_LABELS,
} from "#/features/admin/term_helpers";
import {
  certifiedUnitsQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { Badge, Button, EmptyPanel } from "#/ui/index";
import { QueryState } from "./QueryState";

/**
 * The business glossary. `term` narrows it to the one term a link pointed at, until the reader
 * searches or asks for the whole list.
 */
export function TermList({
  keyword,
  term,
  onShowAll,
}: {
  keyword: string;
  term?: string;
  onShowAll: () => void;
}): ReactElement | null {
  const query = useQuery(visibleTermsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const units = useQuery(certifiedUnitsQueryOptions);
  const memberById = useMemo(
    () =>
      new Map(
        buildTermMemberOptions(workspace.data?.sources ?? [], units.data ?? []).map((option) => [
          option.id,
          option,
        ]),
      ),
    [workspace.data, units.data],
  );
  if (!query.data) return <QueryState error={query.error} pending={query.isPending} />;

  const focused = keyword.trim() ? undefined : query.data.find((t) => t.id === term);
  const terms = focused ? [focused] : filterBusinessTerms(query.data, keyword);
  if (terms.length === 0) {
    return <EmptyPanel text={keyword.trim() ? "没有匹配的业务术语" : "暂无业务术语"} />;
  }
  return (
    <div className="flex flex-col gap-3">
      {focused ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-trans-10 bg-surface-primary px-4 py-2 text-xs">
          <span className="text-secondary">正在查看术语「{focused.name}」</span>
          <Button onClick={onShowAll} size="xs" variant="secondary">
            查看全部术语（{query.data.length}）
          </Button>
        </div>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        {terms.map((t) => {
          const members = t.members.flatMap((id) => memberById.get(id) ?? []);
          return (
            <article
              className="flex flex-col gap-2 rounded-xl border border-trans-10 bg-surface-primary p-4 text-xs"
              key={t.id}
            >
              <h3 className="font-medium text-primary text-sm">
                {t.name}
                {t.aliases.length > 0 ? (
                  <span className="ml-2 font-normal text-2xs text-secondary">
                    又称 {t.aliases.join("、")}
                  </span>
                ) : null}
              </h3>
              <p className="text-primary leading-6">{t.definition}</p>
              {t.context ? <p className="text-secondary leading-5">{t.context}</p> : null}
              {members.length > 0 ? (
                <div className="flex flex-wrap gap-1 pt-1">
                  {members.map((member) => (
                    <Badge key={member.id} title={TERM_MEMBER_KIND_LABELS[member.kind]}>
                      {member.title}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}

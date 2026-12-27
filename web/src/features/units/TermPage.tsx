import { useQuery } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
import { type ReactElement, useMemo } from "react";
import {
  certifiedUnitsQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  buildTermMemberOptions,
  TERM_MEMBER_KIND_LABELS,
  type TermMemberKind,
} from "#/shared/terms";
import { Button, Magpie, MetaList, SheetSection } from "#/ui/index";
import { assetLink, InlineLink, PageBody, type PageProps } from "./asset_page";
import { QueryState } from "./QueryState";

const MEMBER_KINDS = ["unit", "source", "column"] as const satisfies readonly TermMemberKind[];

/** A business term: its definition and the metrics and data it explains. */
export function TermPage({ id, open, ask }: PageProps): ReactElement {
  const terms = useQuery(visibleTermsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const metrics = useQuery(certifiedUnitsQueryOptions);
  const sources = workspace.data?.sources;
  const units = metrics.data;
  const failed = [workspace, metrics].find((query) => query.error);
  const options = useMemo(
    () => new Map(buildTermMemberOptions(sources ?? [], units ?? []).map((o) => [o.id, o])),
    [sources, units],
  );
  const term = terms.error ? undefined : terms.data?.find((item) => item.id === id);
  if (!term)
    return (
      <PageBody>
        <QueryState query={terms} />
      </PageBody>
    );
  const members = term.members.flatMap((member) => options.get(member) ?? []);
  return (
    <PageBody
      actions={
        ask ? (
          <Button onClick={ask} variant="secondary">
            <SparklesIcon aria-hidden="true" />向 AI 提问
          </Button>
        ) : null
      }
      link={assetLink("/terms", { term: id })}
    >
      <SheetSection>
        <p className="text-pretty text-primary text-body">{term.definition}</p>
        {term.context ? (
          <p className="text-pretty text-secondary text-xs leading-5">{term.context}</p>
        ) : null}
        {term.aliases.length ? (
          <MetaList items={[{ label: "又称", value: term.aliases.join("、") }]} />
        ) : null}
      </SheetSection>
      {term.members.length > 0 && failed ? (
        <LoadFailure error={failed.error} retry={() => void failed.refetch()} />
      ) : term.members.length > 0 && (workspace.isPending || metrics.isPending) ? (
        <Magpie.Spinner aria-label="正在读取关联内容" />
      ) : null}
      {members.length > 0 ? (
        <SheetSection title="相关内容">
          <MetaList
            items={MEMBER_KINDS.map((kind) => {
              const listed = members.filter((member) => member.kind === kind);
              return {
                label: TERM_MEMBER_KIND_LABELS[kind],
                value: listed.length ? (
                  <span className="flex flex-col items-start gap-1.5">
                    {listed.map((member) =>
                      kind === "column" ? (
                        <span key={member.id}>{member.title}</span>
                      ) : (
                        <InlineLink
                          key={member.id}
                          onClick={() =>
                            open({
                              kind: kind === "unit" ? "metric" : "source",
                              id: member.id,
                              title: member.title,
                            })
                          }
                        >
                          {member.title}
                        </InlineLink>
                      ),
                    )}
                  </span>
                ) : null,
              };
            })}
          />
        </SheetSection>
      ) : null}
    </PageBody>
  );
}

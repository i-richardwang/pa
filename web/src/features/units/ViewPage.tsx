import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, PlayIcon, SparklesIcon } from "lucide-react";
import type { ReactElement } from "react";
import {
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import { resolveDimensionTitle } from "#/shared/catalog";
import { Badge, Button, Magpie, MetaList, SheetSection } from "#/ui/index";
import { assetLink, PageBody, type PageProps } from "./asset_page";
import { QueryState } from "./QueryState";
import { UNSEEN_METRIC_TITLE } from "./units_model";

/** An official view: what it is for and the metrics it puts side by side. */
export function ViewPage({ id, open, navigation, ask }: PageProps): ReactElement {
  const views = useQuery(officialViewsQueryOptions);
  const units = useQuery(certifiedUnitsQueryOptions);
  const sources = useQuery(workspaceQueryOptions).data?.sources ?? [];
  const view = views.error ? undefined : views.data?.find((item) => item.id === id);
  if (!view)
    return (
      <PageBody>
        <QueryState query={views} />
      </PageBody>
    );
  return (
    <PageBody
      actions={
        <>
          {ask ? (
            <Button onClick={ask} variant="tertiary">
              <SparklesIcon aria-hidden="true" />向 AI 提问
            </Button>
          ) : null}
          <Button onClick={() => navigation.runView(id)} variant="primary">
            <PlayIcon aria-hidden="true" />
            打开视图
          </Button>
        </>
      }
      link={assetLink("/views", { view: id })}
    >
      <SheetSection>
        {view.description ? (
          <p className="text-pretty text-primary text-sm leading-6">{view.description}</p>
        ) : null}
        {view.domain ? <Badge className="self-start">{view.domain}</Badge> : null}
        <MetaList
          items={[
            {
              label: "默认拆分",
              value:
                view.group_by?.length === 0
                  ? "整体"
                  : view.group_by?.map((key) => resolveDimensionTitle(key, sources)).join(" × "),
            },
          ]}
        />
      </SheetSection>
      <SheetSection title="包含指标">
        {units.error ? (
          <LoadFailure error={units.error} retry={() => void units.refetch()} />
        ) : (
          <Magpie.RowList>
            {view.metrics.map((ref) => {
              const unit = units.data?.find((item) => item.id === ref.unit_id);
              const key = ref.as ?? ref.unit_id;
              if (!unit)
                return (
                  <Magpie.Row key={key}>
                    {units.isPending ? (
                      <Magpie.Skeleton className="w-32 h-4" />
                    ) : (
                      <span className="text-secondary text-caption">{UNSEEN_METRIC_TITLE}</span>
                    )}
                  </Magpie.Row>
                );
              const { title } = unit;
              return (
                <Magpie.Row key={key}>
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <Magpie.RowButton
                      onClick={() =>
                        open({ kind: "metric", id: ref.unit_id, version: ref.version, title })
                      }
                    >
                      {title}
                    </Magpie.RowButton>
                    <ChevronRightIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-secondary"
                    />
                  </div>
                </Magpie.Row>
              );
            })}
          </Magpie.RowList>
        )}
      </SheetSection>
    </PageBody>
  );
}

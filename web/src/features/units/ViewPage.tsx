import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, PlayIcon, SparklesIcon } from "lucide-react";
import type { ReactElement } from "react";
import {
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { resolveDimensionTitle } from "#/shared/catalog";
import { Badge, Button, MetaList, SheetSection } from "#/ui/index";
import { CopyIdItem, PageBody, type PageProps } from "./asset_page";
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
      menu={<CopyIdItem id={id} />}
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
        <ul className="-mx-2 flex flex-col">
          {view.metrics.map((ref) => {
            const unit = units.data?.find((item) => item.id === ref.unit_id);
            const key = ref.as ?? ref.unit_id;
            if (!unit)
              return (
                <li
                  className="border-gray-weaker px-2 py-2.5 text-secondary text-xs not-first:border-t"
                  key={key}
                >
                  {units.isPending ? "正在读取…" : UNSEEN_METRIC_TITLE}
                </li>
              );
            const { title } = unit;
            return (
              <li className="border-gray-weaker not-first:border-t" key={key}>
                <button
                  className="pa-focus group flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-2.5 text-left hover:bg-trans-2"
                  onClick={() =>
                    open({ kind: "metric", id: ref.unit_id, version: ref.version, title })
                  }
                  type="button"
                >
                  <span className="min-w-0 flex-1 truncate text-primary text-xs">{title}</span>
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-tertiary group-hover:text-primary"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </SheetSection>
    </PageBody>
  );
}

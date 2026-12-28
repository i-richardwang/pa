import type { ViewList } from "./use_view_list";
import { useQuery } from "@tanstack/react-query";
import { BookOpenIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { officialViewsQueryOptions } from "#/queries";
import { filterOfficialViews, matchedDescription } from "#/shared/catalog";
import {
  MenuItem,
  RowMenu,
  ListTable,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
  ControlCell,
} from "#/ui/index";
import { AssetSheet } from "#/shared/assets/AssetSheet";
import {
  DomainCell,
  DomainHead,
  ListTab,
  NameHead,
  AssetRow,
  TextCell,
  useDomainFilter,
  WIDE_ONLY,
} from "#/shared/assets/list_kit";
import type { AssetPage, UnitsNavigation } from "#/shared/assets/units_model";

export function ViewsTab({
  list,
  navigation,
}: {
  list: ViewList<string>;
  navigation: UnitsNavigation;
}): ReactElement {
  const views = useQuery(officialViewsQueryOptions);
  const { frame, selection, open, openerFor } = list;
  const [page, setPage] = useState<AssetPage>();
  const domain = useDomainFilter(views.data, "normal", selection);
  const rows = filterOfficialViews(domain.within(views.data ?? []), frame.keyword);

  return (
    <>
      <ListTab
        filter={domain.control}
        frame={frame}
        narrowing={domain.narrowing}
        noun="官方视图"
        query={views}
        shown={rows.length}
        total={views.data?.length ?? 0}
      >
        <ListTable>
          <TableHeader className="@max-lg/catalog:hidden">
            <TableRow>
              <NameHead>视图</NameHead>
              <TableHead className={WIDE_ONLY}>包含指标</TableHead>
              <DomainHead />
              <TableHead className="p-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((view) => {
              const definition = { kind: "view", id: view.id, title: view.title } as const;
              return (
                <AssetRow
                  opener={openerFor(view.id)}
                  description={matchedDescription(
                    frame.keyword,
                    view.description,
                    view.title,
                    view.domain,
                  )}
                  key={view.id}
                  onOpen={() => open(view.id)}
                  title={view.title}
                  mark={
                    <span className="ml-auto shrink-0 text-secondary text-xs tabular-nums @3xl/catalog:hidden">
                      {view.metrics.length} 项指标
                    </span>
                  }
                >
                  <TextCell className={WIDE_ONLY}>{view.metrics.length} 项</TextCell>
                  <DomainCell domain={view.domain} />
                  <ControlCell>
                    <RowMenu label={`视图操作：${view.title}`}>
                      <MenuItem onClick={() => setPage(definition)} icon={<BookOpenIcon />}>
                        查看定义
                      </MenuItem>
                    </RowMenu>
                  </ControlCell>
                </AssetRow>
              );
            })}
          </TableBody>
        </ListTable>
      </ListTab>
      {page ? (
        <AssetSheet
          key={page.id}
          close={() => {
            setPage(undefined);
          }}
          navigation={navigation}
          root={page}
        />
      ) : null}
    </>
  );
}

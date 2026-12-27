import { useQuery } from "@tanstack/react-query";
import { PlayIcon, SparklesIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { officialViewsQueryOptions } from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { filterOfficialViews, matches } from "#/shared/catalog";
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
import { AssetSheet } from "./AssetSheet";
import {
  DomainCell,
  DomainHead,
  ListTab,
  NameHead,
  AssetRow,
  type TabFrame,
  TextCell,
  useDomainFilter,
  WIDE_ONLY,
} from "./list_kit";
import type { AssetPage, UnitsNavigation } from "./units_model";

export function ViewsTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const views = useQuery(officialViewsQueryOptions);
  const copilot = useAgentCopilot();
  const [picked, setPage] = useState<AssetPage>();
  const linked = frame.linked && views.data?.find((item) => item.id === frame.linked?.id);
  const page = picked ?? (linked && { kind: "view" as const, id: linked.id, title: linked.title });
  const domain = useDomainFilter(views.data);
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
              const mention = { kind: "view", id: view.id, title: view.title } as const;
              return (
                <AssetRow
                  description={
                    frame.keyword.trim() && matches(frame.keyword, view.description)
                      ? view.description
                      : undefined
                  }
                  key={view.id}
                  onOpen={() => setPage(mention)}
                  title={view.title}
                >
                  <TextCell className={WIDE_ONLY}>{view.metrics.length} 项</TextCell>
                  <DomainCell domain={view.domain} />
                  <ControlCell>
                    <RowMenu label={`视图操作：${view.title}`}>
                      <MenuItem onClick={() => navigation.runView(view.id)} icon={<PlayIcon />}>
                        打开视图
                      </MenuItem>
                      {copilot.enabled ? (
                        <MenuItem
                          onClick={() => {
                            copilot.addMention(mention);
                            copilot.openCopilot();
                          }}
                          icon={<SparklesIcon />}
                        >
                          向 AI 提问
                        </MenuItem>
                      ) : null}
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
            frame.linked?.close();
          }}
          navigation={navigation}
          root={page}
        />
      ) : null}
    </>
  );
}

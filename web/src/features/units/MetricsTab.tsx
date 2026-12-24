import type { CertifiedUnitView, WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import {
  GitForkIcon,
  LayersIcon,
  ListChecksIcon,
  PlayIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { type ReactElement, useState } from "react";
import { certifiedUnitsQueryOptions, workspaceQueryOptions } from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { filterMetrics, resolveSourceTitle } from "#/shared/catalog";
import { useEscape } from "#/shared/use_escape";
import {
  Button,
  Checkbox,
  MenuItem,
  RowMenu,
  Table,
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
  LongTextCell,
  type TabFrame,
  useDomainFilter,
  WIDE_ONLY,
} from "./list_kit";
import { type AssetPage, MAX_COMPOSED_METRICS, type UnitsNavigation } from "./units_model";

function originOf(unit: CertifiedUnitView, sources: readonly WorkspaceSource[]): string {
  return unit.sources.length > 0
    ? unit.sources.map((id) => resolveSourceTitle(id, sources)).join("、")
    : `由 ${unit.calls.length} 项指标计算`;
}

export function MetricsTab({
  frame,
  navigation,
  picked,
  onPick,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
  /** The metrics ticked so far, in that order; absent while rows open their details. */
  picked: readonly string[] | undefined;
  onPick: (picked: readonly string[] | undefined) => void;
}): ReactElement {
  const units = useQuery(certifiedUnitsQueryOptions);
  const sources = useQuery(workspaceQueryOptions).data?.sources ?? [];
  const copilot = useAgentCopilot();
  const [page, setPage] = useState<AssetPage>();
  const domain = useDomainFilter(units.data);
  const rows = filterMetrics(domain.within(units.data ?? []), frame.keyword);
  const full = (picked?.length ?? 0) >= MAX_COMPOSED_METRICS;
  const toggle = (id: string) => {
    if (picked?.includes(id)) onPick(picked.filter((other) => other !== id));
    else if (picked && !full) onPick([...picked, id]);
  };
  const stopPicking = () => onPick(undefined);
  useEscape(picked !== undefined, stopPicking);

  return (
    <>
      <ListTab
        filter={
          <>
            {domain.control}
            <Button
              aria-pressed={picked !== undefined}
              className="font-normal text-secondary aria-pressed:bg-trans-5 aria-pressed:text-primary"
              onClick={() => onPick(picked ? undefined : [])}
              title="勾选几个指标，放在一张卡片里看"
              variant="tertiary"
            >
              <ListChecksIcon aria-hidden="true" />
              多选
            </Button>
          </>
        }
        floating={
          picked ? (
            <div
              aria-label="已选指标"
              className="pointer-events-auto flex items-center gap-1 rounded-full bg-bg-popover p-1.5 pl-4 shadow-popover-glow backdrop-blur-lg"
              role="toolbar"
            >
              <span className="pr-2 text-xs tabular-nums">
                {picked.length === 0
                  ? "勾选要放在一起看的指标"
                  : `已选 ${picked.length} 项${full ? "，已到上限" : ""}`}
              </span>
              <Button
                aria-label="退出多选"
                circular
                onClick={stopPicking}
                size="icon"
                variant="tertiary-subtle"
              >
                <XIcon aria-hidden="true" />
              </Button>
              <Button
                disabled={picked.length === 0}
                onClick={() =>
                  picked.length === 1
                    ? navigation.runUnit(picked[0]!)
                    : navigation.composeMetrics([...picked])
                }
                variant="primary"
              >
                {picked.length === 1 ? (
                  <>
                    <PlayIcon aria-hidden="true" />
                    查看数据
                  </>
                ) : (
                  <>
                    <LayersIcon aria-hidden="true" />
                    组合查看
                  </>
                )}
              </Button>
            </div>
          ) : null
        }
        frame={frame}
        narrowing={domain.narrowing}
        noun="官方指标"
        query={units}
        shown={rows.length}
        total={units.data?.length ?? 0}
      >
        <Table>
          <TableHeader className="max-sm:hidden">
            <TableRow>
              <NameHead>指标</NameHead>
              <TableHead className={WIDE_ONLY}>数据来源</TableHead>
              <DomainHead />
              <TableHead className="p-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((unit) => {
              const chosen = picked?.includes(unit.id) ?? false;
              const mention = { kind: "metric", id: unit.id, title: unit.title } as const;
              return (
                <AssetRow
                  description={unit.description}
                  key={unit.id}
                  lead={
                    picked ? (
                      <Checkbox
                        aria-label={`选择 ${unit.title}`}
                        checked={chosen}
                        disabled={full && !chosen}
                        onCheckedChange={() => toggle(unit.id)}
                      />
                    ) : null
                  }
                  onOpen={() =>
                    picked ? toggle(unit.id) : setPage({ ...mention, version: unit.version })
                  }
                  title={unit.title}
                >
                  <LongTextCell text={originOf(unit, sources)} />
                  <DomainCell domain={unit.domain} />
                  <ControlCell className="pl-0">
                    {picked ? null : (
                      <RowMenu label={`指标操作：${unit.title}`}>
                        <MenuItem onClick={() => navigation.runUnit(unit.id)}>
                          <PlayIcon aria-hidden="true" />
                          查看数据
                        </MenuItem>
                        {copilot.enabled ? (
                          <>
                            <MenuItem onClick={() => navigation.forkUnit(unit.id)}>
                              <GitForkIcon aria-hidden="true" />
                              派生新指标
                            </MenuItem>
                            <MenuItem
                              onClick={() => {
                                copilot.addMention(mention);
                                copilot.openCopilot();
                              }}
                            >
                              <SparklesIcon aria-hidden="true" />向 AI 提问
                            </MenuItem>
                          </>
                        ) : null}
                      </RowMenu>
                    )}
                  </ControlCell>
                </AssetRow>
              );
            })}
          </TableBody>
        </Table>
      </ListTab>
      {page ? (
        <AssetSheet close={() => setPage(undefined)} navigation={navigation} root={page} />
      ) : null}
    </>
  );
}

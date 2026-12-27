import { useQuery } from "@tanstack/react-query";
import { GitForkIcon, PlayIcon, SparklesIcon } from "lucide-react";
import type { ReactElement } from "react";
import { certifiedUnitsQueryOptions } from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { filterMetrics, groupByDomain, matches } from "#/shared/catalog";
import { ControlCell, MenuItem, RowMenu, TableBody, TableRow, TableHead } from "#/ui/index";
import { MetricBrowser } from "./MetricBrowser";
import { AssetRow, MetricList, type TabFrame, useDomainFilter } from "./list_kit";
import type { UnitsNavigation } from "./units_model";

export function MetricsTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const units = useQuery(certifiedUnitsQueryOptions);
  const copilot = useAgentCopilot();

  const domain = useDomainFilter(units.data, "compact");
  const groups = groupByDomain(filterMetrics(domain.within(units.data ?? []), frame.keyword));
  const rows = groups.flatMap((group) => group.items);
  return (
    <MetricBrowser
      rows={rows}
      navigation={navigation}
      filter={domain.control}
      frame={frame}
      chip={domain.chip}
      narrowing={domain.narrowing}
      noun="官方指标"
      query={units}
      total={units.data?.length ?? 0}
    >
      {(current, read, opener) => (
        <MetricList>
          {groups.map((group) => (
            <TableBody key={group.domain}>
              {groups.length > 1 && (
                <TableRow className="hover:bg-transparent">
                  <TableHead colSpan={2} scope="rowgroup" className="pt-3 pb-1 text-micro">
                    {group.domain}
                    <span className="ml-1.5 font-normal tabular-nums text-ink-3">
                      {group.items.length}
                    </span>
                  </TableHead>
                </TableRow>
              )}
              {group.items.map((unit) => {
                const mention = { kind: "metric", id: unit.id, title: unit.title } as const;
                return (
                  <AssetRow
                    opener={opener}
                    description={
                      !matches(frame.keyword, unit.title, unit.domain)
                        ? unit.description
                        : undefined
                    }
                    key={unit.id}
                    current={current === unit.id}
                    onOpen={() => read(unit.id)}
                    title={unit.title}
                  >
                    <ControlCell className="w-12 px-0">
                      <div className="grid w-12 place-items-center">
                        <RowMenu label={`指标操作：${unit.title}`}>
                          <MenuItem onClick={() => navigation.runUnit(unit.id)} icon={<PlayIcon />}>
                            查看数据
                          </MenuItem>
                          {copilot.enabled ? (
                            <>
                              <MenuItem
                                onClick={() => navigation.forkUnit(unit.id)}
                                icon={<GitForkIcon />}
                              >
                                派生新指标
                              </MenuItem>
                              <MenuItem
                                onClick={() => {
                                  copilot.addMention(mention);
                                  copilot.openCopilot();
                                }}
                                icon={<SparklesIcon />}
                              >
                                向 AI 提问
                              </MenuItem>
                            </>
                          ) : null}
                        </RowMenu>
                      </div>
                    </ControlCell>
                  </AssetRow>
                );
              })}
            </TableBody>
          ))}
        </MetricList>
      )}
    </MetricBrowser>
  );
}

import { useVisitState } from "#/shared/visit_history";
import { ALL_DOMAINS } from "#/shared/domain_picker";
import { useQuery } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import type { ReactElement } from "react";
import { certifiedUnitsQueryOptions } from "#/queries";
import { filterMetrics, groupByDomain, matchedDescription } from "#/shared/catalog";
import { ControlCell, MenuItem, RowMenu, TableBody, TableRow, TableHead } from "#/ui/index";
import { MetricBrowser } from "./MetricBrowser";
import { AssetRow, MetricList, type TabFrame, useDomainFilter } from "#/shared/assets/list_kit";
import type { UnitsNavigation } from "#/shared/assets/units_model";

export function MetricsTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const units = useQuery(certifiedUnitsQueryOptions);

  const domain = useDomainFilter(
    units.data,
    "compact",
    useVisitState("catalog.domain", ALL_DOMAINS),
  );
  const groups = groupByDomain(filterMetrics(domain.within(units.data ?? []), frame.keyword));
  const rows = groups.flatMap((group) => group.items);
  return (
    <MetricBrowser
      space="certified"
      rows={rows}
      catalog={units.data}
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
                return (
                  <AssetRow
                    opener={current === unit.id ? opener : undefined}
                    description={matchedDescription(
                      frame.keyword,
                      unit.description,
                      unit.title,
                      unit.domain,
                    )}
                    key={unit.id}
                    current={current === unit.id}
                    onOpen={() => read(unit.id)}
                    title={unit.title}
                  >
                    <ControlCell className="w-12 px-0">
                      <div className="grid w-12 place-items-center">
                        <RowMenu label={`指标操作：${unit.title}`}>
                          <MenuItem
                            onClick={() =>
                              navigation.runUnit({
                                id: unit.id,
                                version: unit.version,
                                space: "certified",
                              })
                            }
                            icon={<PlayIcon />}
                          >
                            查看数据
                          </MenuItem>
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

import { useQuery } from "@tanstack/react-query";
import {
  ChevronUpIcon,
  GitForkIcon,
  LayersIcon,
  ListChecksIcon,
  PlayIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { type ReactElement, useMemo, useRef } from "react";
import { certifiedUnitsQueryOptions } from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { filterMetrics, groupByDomain, matches } from "#/shared/catalog";
import { useEscape } from "#/shared/use_escape";
import {
  Button,
  Checkbox,
  ControlCell,
  Magpie,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  RowMenu,
  TableBody,
  TableRow,
  TableHead,
} from "#/ui/index";
import { MetricBrowser } from "./MetricBrowser";
import { AssetRow, MetricList, type TabFrame, useDomainFilter } from "./list_kit";
import { MAX_COMPOSED_METRICS, type UnitsNavigation } from "./units_model";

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
  const copilot = useAgentCopilot();

  const domain = useDomainFilter(units.data);
  const groups = groupByDomain(filterMetrics(domain.within(units.data ?? []), frame.keyword));
  const rows = groups.flatMap((group) => group.items);
  const pickButton = useRef<HTMLButtonElement>(null);
  const titles = useMemo(
    () => new Map(units.data?.map((unit) => [unit.id, unit.title])),
    [units.data],
  );
  const selected = picked?.filter((id) => titles.has(id));
  const full = (selected?.length ?? 0) >= MAX_COMPOSED_METRICS;
  const toggle = (id: string) => {
    if (selected?.includes(id)) onPick(selected.filter((other) => other !== id));
    else if (selected && !full) onPick([...selected, id]);
  };
  const stopPicking = () => {
    onPick(undefined);
    pickButton.current?.focus({ preventScroll: true });
  };
  useEscape(picked !== undefined, stopPicking);

  return (
    <MetricBrowser
      rows={rows}
      navigation={navigation}
      picking={!!picked}
      filter={
        <>
          {domain.control}
          <Magpie.Button
            size="sm"
            icon={<ListChecksIcon />}
            aria-pressed={picked !== undefined}
            ref={pickButton}
            onClick={() => onPick(picked ? undefined : [])}
            title="勾选几个指标，放在一张卡片里看"
            variant={picked ? "secondary" : "ghost"}
          >
            多选
          </Magpie.Button>
        </>
      }
      floating={
        selected && units.data?.length && !units.error ? (
          <div
            aria-label="已选指标"
            className="pointer-events-auto flex max-w-full items-center gap-1 rounded-3xl border border-hairline-strong bg-raised p-1.5 shadow-popover-glow"
            role="toolbar"
          >
            {selected.length === 0 ? (
              <span className="min-w-0 px-2 text-xs text-secondary">勾选要放在一起看的指标</span>
            ) : (
              <Menu>
                <MenuTrigger
                  render={<Button variant="tertiary" className="min-w-0 shrink tabular-nums" />}
                >
                  <span aria-live="polite" className="truncate">
                    已选 {selected.length} 项{full ? "，已到上限" : ""}
                  </span>
                  <ChevronUpIcon aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup aria-label="已选指标" side="top" width="medium">
                  {selected.map((id) => (
                    <MenuItem
                      key={id}
                      aria-label={`移除${titles.get(id)}`}
                      onClick={() => {
                        if (selected.length === 1)
                          pickButton.current?.focus({ preventScroll: true });
                        toggle(id);
                      }}
                    >
                      <span className="flex items-center gap-2">
                        <span className="flex-1 truncate" title={titles.get(id)}>
                          {titles.get(id)}
                        </span>
                        <XIcon aria-hidden="true" className="size-4" />
                      </span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            )}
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
              disabled={selected.length === 0}
              onClick={() =>
                selected.length === 1
                  ? navigation.runUnit(selected[0]!)
                  : navigation.composeMetrics(selected)
              }
              variant="primary"
            >
              {selected.length === 1 ? (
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
      total={units.data?.length ?? 0}
    >
      {(current, read) => (
        <MetricList>
          {groups.map((group) => (
            <TableBody key={group.domain}>
              {groups.length > 1 && (
                <TableRow className="hover:bg-transparent">
                  <TableHead colSpan={2} scope="rowgroup" className="pt-3 pb-1 text-micro">
                    {group.domain}
                  </TableHead>
                </TableRow>
              )}
              {group.items.map((unit) => {
                const chosen = selected?.includes(unit.id) ?? false;
                const mention = { kind: "metric", id: unit.id, title: unit.title } as const;
                return (
                  <AssetRow
                    description={
                      picked || !matches(frame.keyword, unit.title, unit.domain)
                        ? unit.description
                        : undefined
                    }
                    key={unit.id}
                    selected={chosen}
                    current={picked ? undefined : current === unit.id}
                    onOpen={() => (picked ? toggle(unit.id) : read(unit.id))}
                    title={unit.title}
                  >
                    <ControlCell className="w-12 px-0">
                      <div className="grid w-12 place-items-center">
                        {picked ? (
                          <Checkbox
                            aria-label={`选择 ${unit.title}`}
                            checked={chosen}
                            disabled={full && !chosen}
                            onCheckedChange={() => toggle(unit.id)}
                          />
                        ) : (
                          <RowMenu label={`指标操作：${unit.title}`}>
                            <MenuItem
                              onClick={() => navigation.runUnit(unit.id)}
                              icon={<PlayIcon />}
                            >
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
                        )}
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

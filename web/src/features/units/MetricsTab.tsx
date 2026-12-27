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

  const domain = useDomainFilter(units.data, "compact");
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
      filter={
        <>
          {domain.control}
          <Magpie.IconButton
            label="多选"
            side="bottom"
            icon={<ListChecksIcon />}
            pressed={picked !== undefined}
            ref={pickButton}
            onClick={() => onPick(picked ? undefined : [])}
          />
        </>
      }
      selection={
        selected && units.data?.length && !units.error
          ? (split) => (
              <MetricSelection
                split={split}
                selected={selected}
                titles={titles}
                stopPicking={stopPicking}
                navigation={navigation}
                remove={(id) => {
                  if (selected.length === 1) pickButton.current?.focus({ preventScroll: true });
                  toggle(id);
                }}
              />
            )
          : undefined
      }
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
                const chosen = selected?.includes(unit.id) ?? false;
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
                    selected={chosen}
                    current={current === unit.id}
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

function MetricSelection({
  split,
  selected,
  titles,
  stopPicking,
  remove,
  navigation,
}: {
  split: boolean;
  selected: string[];
  titles: ReadonlyMap<string, string>;
  stopPicking: () => void;
  remove: (id: string) => void;
  navigation: UnitsNavigation;
}) {
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());
  const full = selected.length >= MAX_COMPOSED_METRICS;
  const actions = (
    <>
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
    </>
  );
  const count = `已选 ${selected.length} 项${full ? "，已到上限" : ""}`;
  if (split)
    return (
      <section aria-label="组合指标" className="flex min-h-0 min-w-0 flex-1 flex-col px-6">
        <h2
          aria-live="polite"
          className="flex h-titlebar shrink-0 items-center gap-2 pr-12 font-medium text-body"
        >
          <LayersIcon aria-hidden="true" className="size-4 text-ink-2" />
          {count}
        </h2>
        <div className="min-h-0 flex-1 overflow-y-auto py-4">
          {selected.length === 0 ? (
            <p className="text-secondary">从左侧勾选指标，最多可选 {MAX_COMPOSED_METRICS} 项。</p>
          ) : (
            <Magpie.RowList ordered>
              {selected.map((id, index) => (
                <Magpie.Row
                  key={id}
                  inline
                  control={
                    <Magpie.IconButton
                      label={`移除${titles.get(id)}`}
                      icon={<XIcon />}
                      ref={(button) => {
                        if (button) removeButtons.current.set(id, button);
                        else removeButtons.current.delete(id);
                      }}
                      onClick={() => {
                        const next = selected[index + 1] ?? selected[index - 1];
                        if (next) removeButtons.current.get(next)?.focus({ preventScroll: true });
                        remove(id);
                      }}
                    />
                  }
                >
                  <div className="flex gap-3 text-body">
                    <span className="text-secondary tabular-nums">{index + 1}</span>
                    <span className="wrap-anywhere">{titles.get(id)}</span>
                  </div>
                </Magpie.Row>
              ))}
            </Magpie.RowList>
          )}
        </div>
        <div
          aria-label="已选指标"
          role="toolbar"
          className="flex items-center justify-end gap-2 py-4"
        >
          {actions}
        </div>
      </section>
    );
  return (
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
              {count}
            </span>
            <ChevronUpIcon aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup aria-label="已选指标" side="top" width="medium">
            {selected.map((id) => (
              <MenuItem key={id} aria-label={`移除${titles.get(id)}`} onClick={() => remove(id)}>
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
      {actions}
    </div>
  );
}

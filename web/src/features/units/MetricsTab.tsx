import type { CertifiedUnitView, WorkspaceSource } from "@pa/server/console-protocol";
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
import { type ReactElement, useMemo, useRef, useState } from "react";
import { certifiedUnitsQueryOptions, workspaceQueryOptions } from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { filterMetrics, resolveSourceTitle } from "#/shared/catalog";
import { useEscape } from "#/shared/use_escape";
import {
  Button,
  Checkbox,
  ControlCell,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  RowMenu,
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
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
    <>
      <ListTab
        filter={
          <>
            {domain.control}
            <Button
              aria-pressed={picked !== undefined}
              ref={pickButton}
              className="aria-pressed:bg-selected aria-pressed:text-primary"
              onClick={() => onPick(picked ? undefined : [])}
              title="勾选几个指标，放在一张卡片里看"
              variant="tertiary-subtle"
            >
              <ListChecksIcon aria-hidden="true" />
              多选
            </Button>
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
                        <span className="flex-1 truncate" title={titles.get(id)}>
                          {titles.get(id)}
                        </span>
                        <XIcon aria-hidden="true" />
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
        shown={rows.length}
        total={units.data?.length ?? 0}
      >
        <Table>
          <TableHeader className="@max-lg/catalog:hidden">
            <TableRow>
              <NameHead>指标</NameHead>
              <TableHead className={WIDE_ONLY}>数据来源</TableHead>
              <DomainHead />
              <TableHead className="p-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((unit) => {
              const chosen = selected?.includes(unit.id) ?? false;
              const mention = { kind: "metric", id: unit.id, title: unit.title } as const;
              return (
                <AssetRow
                  description={unit.description}
                  key={unit.id}
                  selected={chosen}
                  onOpen={() =>
                    picked ? toggle(unit.id) : setPage({ ...mention, version: unit.version })
                  }
                  title={unit.title}
                >
                  <LongTextCell text={originOf(unit, sources)} />
                  <DomainCell domain={unit.domain} />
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
                    </div>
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

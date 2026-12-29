import { type OrgSelection, orgSupportsDepartments, periodText } from "@pa/kernel/protocol";
import type { BoardView } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, CheckIcon, DiffIcon, HistoryIcon, XIcon } from "lucide-react";
import { type ReactElement, type RefObject, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { orgDirectoryQueryOptions } from "#/queries";
import {
  Button,
  ListToolGroup,
  MonthPicker,
  OrgTree,
  PopoverRoot,
  PopoverTrigger,
  PopoverPopup,
  IconButton,
} from "#/ui/index";
import {
  type BoardViewport,
  EMPTY_VIEWPORT,
  onlyOrgName,
  orgScopeSize,
  viewportSize,
} from "./board_model";

function FilterButton({
  anchor,
  label,
  disabled,
  value,
  onClear,
  children,
  open,
  onOpenChange,
  popupLabel,
}: {
  anchor: RefObject<HTMLFieldSetElement | null>;
  label: string;
  disabled: boolean;
  value: string | null;
  onClear: () => void;
  children: ReactElement;
  popupLabel: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}): ReactElement {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex min-w-0 items-center last:shrink-0">
      <PopoverRoot open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger
          disabled={disabled}
          render={
            <Button
              ref={trigger}
              className="min-w-0 shrink! @max-sm/page:px-1.5"
              variant="tertiary"
              size="xs"
            />
          }
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={value ? "sr-only" : undefined}>{label}</span>
            {value && (
              <span className="max-w-40 truncate tabular-nums" title={value}>
                {value}
              </span>
            )}
            <ChevronDownIcon
              className={
                value
                  ? "hidden size-3 shrink-0 text-secondary @sm/page:block"
                  : "size-3 shrink-0 text-secondary"
              }
              aria-hidden="true"
            />
          </span>
        </PopoverTrigger>
        <PopoverPopup anchor={anchor} aria-label={popupLabel} className="p-4">
          {children}
        </PopoverPopup>
      </PopoverRoot>
      {value ? (
        <IconButton
          disabled={disabled}
          label={`清除${label}筛选`}
          icon={<XIcon />}
          onClick={() => {
            trigger.current?.focus({ preventScroll: true });
            onClear();
          }}
          size="sm"
        />
      ) : null}
    </div>
  );
}

const COMPARE_OPTIONS: ReadonlyArray<{ value: "yoy" | "mom"; label: string }> = [
  { value: "yoy", label: "同比" },
  { value: "mom", label: "环比" },
];

/** Narrows every view at once: an organization within the caller's grant, a month, a comparison, latest data. */
export function BoardFilters({
  board,
  viewport,
  asOf,
  offersLatest,
  summaryOnly,
  editing,
  onChange,
}: {
  board: BoardView;
  viewport: BoardViewport;
  /** The month with the newest data, shown by default. */
  asOf: string | null;
  /** Whether some view may lag the latest data. */
  offersLatest: boolean;
  summaryOnly: boolean;
  editing: boolean;
  onChange: (next: BoardViewport) => void;
}): ReactElement | null {
  const directory = useQuery(orgDirectoryQueryOptions);
  const filterGroup = useRef<HTMLFieldSetElement>(null);
  const comparisonTrigger = useRef<HTMLButtonElement>(null);
  const [monthOpen, setMonthOpen] = useState(false);
  const sources = viewport.latest ? board.latest_org_sources : board.org_sources;
  const selection: OrgSelection = viewport.org?.kind === "scoped" ? viewport.org : {};
  const orgs = orgScopeSize(viewport.org);
  const organization =
    orgs > 0 ? (onlyOrgName(viewport.org, directory.data?.departments) ?? `${orgs} 项范围`) : null;
  const month = viewport.month && periodText(viewport.month);
  const keepsComparison = board.tiles.some(
    (tile) => tile.kind === "artifact" && tile.available && !!tile.artifact.view_spec?.compare_to,
  );
  const comparison = viewport.compare === "mom" ? "环比" : "同比";
  if (summaryOnly && !editing) {
    const conditions = [
      organization,
      month && `观察月 ${month}`,
      viewport.compare &&
        (keepsComparison ? `${comparison}（已有对照的视图保留原对照）` : comparison),
    ].filter(Boolean);
    return conditions.length > 0 ? (
      <p className="flex min-h-9 items-center wrap-anywhere text-caption text-secondary">
        {conditions.join(" · ")}
      </p>
    ) : null;
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: 本组是筛选按钮而非表单控件，用 fieldset 会让读屏器误报为表单
    <div
      aria-label="筛选"
      aria-disabled={editing}
      title={editing ? "完成编辑后可调整筛选" : undefined}
      className="flex flex-wrap items-center gap-1.5 pt-2"
      role="group"
    >
      <ListToolGroup variant="framed" label="组织与时点" ref={filterGroup}>
        <FilterButton
          anchor={filterGroup}
          disabled={editing}
          label="组织"
          popupLabel="筛选组织"
          onClear={() => onChange({ ...viewport, org: null })}
          value={organization}
        >
          <div className="w-72 max-w-full">
            {!sources?.length ? (
              <p className="text-secondary text-xs">
                {sources
                  ? "当前看板没有可按组织筛选的视图"
                  : "部分视图暂时无法解析，当前无法更改组织范围"}
              </p>
            ) : (
              <>
                {!orgSupportsDepartments(sources) ? (
                  <p className="mb-3 text-secondary text-xs">
                    看板中有视图仅支持按组织筛选，无法按部门筛选。
                  </p>
                ) : null}
                <OrgTree
                  sources={sources}
                  directory={directory.data}
                  error={errorText(directory.error) ?? undefined}
                  isLoading={directory.isPending}
                  maxHeightClassName="max-h-72"
                  onChange={(next) => {
                    const org = { kind: "scoped" as const, ...next };
                    onChange({ ...viewport, org: orgScopeSize(org) > 0 ? org : null });
                  }}
                  value={{
                    organizations: selection.organizations,
                    department_ids: selection.department_ids,
                  }}
                />
              </>
            )}
          </div>
        </FilterButton>
        <FilterButton
          anchor={filterGroup}
          disabled={editing}
          label="时点"
          popupLabel="观察月份"
          open={monthOpen}
          onOpenChange={setMonthOpen}
          onClear={() => onChange({ ...viewport, month: null })}
          value={month}
        >
          <div className="w-60 max-w-full">
            <MonthPicker
              latest={asOf ?? undefined}
              onValueChange={(month) => {
                onChange({ ...viewport, month: month || null });
                setMonthOpen(false);
              }}
              value={viewport.month ?? ""}
            />
          </div>
        </FilterButton>
      </ListToolGroup>
      {/* biome-ignore lint/a11y/useSemanticElements: 同筛选栏，本组是切换按钮而非表单控件 */}
      <div aria-label="对比" className="inline-flex items-center gap-0.5" role="group">
        {COMPARE_OPTIONS.map(({ value, label }, index) => {
          const active = viewport.compare === value;
          return (
            <Button
              key={value}
              unavailable={editing}
              ref={index === 0 ? comparisonTrigger : undefined}
              aria-pressed={active}
              icon={active ? <CheckIcon /> : <DiffIcon />}
              onClick={() => onChange({ ...viewport, compare: active ? undefined : value })}
              variant={active ? "secondary" : "tertiary"}
              size="xs"
            >
              {label}
            </Button>
          );
        })}
      </div>
      {offersLatest ? (
        <Button
          unavailable={editing}
          aria-pressed={viewport.latest}
          icon={viewport.latest ? <CheckIcon /> : <HistoryIcon />}
          onClick={() => onChange({ ...viewport, latest: !viewport.latest })}
          variant="tertiary"
          size="xs"
        >
          预览最新数据
        </Button>
      ) : null}
      {viewportSize(viewport) > 1 ? (
        <Button
          disabled={editing}
          onClick={() => {
            comparisonTrigger.current?.focus({ preventScroll: true });
            onChange(EMPTY_VIEWPORT);
          }}
          size="xs"
          variant="tertiary-subtle"
        >
          全部清除
        </Button>
      ) : null}
      {viewport.compare && keepsComparison ? (
        <span className="text-micro text-secondary">已有对照的视图保留原对照</span>
      ) : null}
    </div>
  );
}

import { columnDisplayTitle, dimensionDisplayTitle } from "#/lib/query_history";
import {
  tableAxisKey,
  type CatalogDto,
  type Diagnostic,
  type Presentation,
  type TableAxis,
} from "@pa/semantic";
import {
  ArrowDownWideNarrowIcon,
  ArrowLeftRightIcon,
  ArrowUpDownIcon,
  ArrowUpNarrowWideIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  MinusIcon,
  XIcon,
} from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  DimensionIcon,
  Input,
  InspectorAxisBox,
  InspectorAxisRow,
  InspectorRow,
  InspectorSection,
  Popover,
  POPUP_LIST_PADDING,
  PopoverPopup,
  PopoverTrigger,
  PopupSection,
  PopupSeparator,
  PopupTitle,
  Select,
  SelectButton,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import {
  addDimension,
  columnKeyTitle,
  dimensionCandidateReason,
  removeDimension,
  replaceDimension,
  setDraftSort,
  type WorkbenchDraft,
} from "./draft";
import { buildDimensionGroups, MemberPopover } from "./MemberPicker";
import type { PresentationModel } from "./use_presentation_model";

const DEFAULT_SORT = "__default__";
const ALL_GROUPS = "__rows__";

type QuerySort = NonNullable<WorkbenchDraft["query"]["sort"]>;
type ColumnSort = Extract<QuerySort, { kind: "column" }>;

function sortKeyOf(sort: QuerySort | undefined): string {
  if (!sort) return DEFAULT_SORT;
  return sort.kind === "dimension" ? `dimension:${sort.dimension}` : `column:${sort.column}`;
}

function SortPopover({
  catalog,
  draft,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const query = draft.query;
  const sort = query.sort;
  const columns = query.columns;
  const dims = query.dimensions ?? [];
  const count = sort?.limit?.count;
  const [ranking, setRanking] = useState<{ column: string; level: string } | null>(null);
  const topN =
    dims.length > 1 && sort?.kind === "column" && sort.limit ? { sort, limit: sort.limit } : null;

  const sortLabel = !sort
    ? "默认顺序"
    : sort.kind === "dimension"
      ? dimensionDisplayTitle(catalog, sort.dimension)
      : columnKeyTitle(columns, sort.column, catalog);
  const triggerLabel = !sort
    ? "排序"
    : count
      ? `前 ${count}`
      : sort.direction === "desc"
        ? "降序"
        : "升序";
  const triggerIcon = !sort ? (
    <ArrowUpDownIcon />
  ) : sort.direction === "desc" ? (
    <ArrowDownWideNarrowIcon />
  ) : (
    <ArrowUpNarrowWideIcon />
  );

  const pickSort = (next: unknown) => {
    if (typeof next !== "string") return;
    setRanking(null);
    if (next === DEFAULT_SORT) {
      onChange(setDraftSort(draft, undefined));
      return;
    }
    const direction = sort?.direction ?? "desc";
    const [kind, key] = next.split(":");
    if (kind === "dimension") {
      onChange(
        setDraftSort(draft, {
          kind: "dimension",
          dimension: key,
          direction,
          ...(count && { limit: { count } }),
        }),
      );
      return;
    }
    const limit = sort?.kind === "column" ? sort.limit : count ? { count } : undefined;
    onChange(
      setDraftSort(draft, { kind: "column", column: key, direction, ...(limit && { limit }) }),
    );
  };

  const setColumnLimit = (columnSort: ColumnSort, next: ColumnSort["limit"]) => {
    const { limit: _limit, ...rest } = columnSort;
    onChange(setDraftSort(draft, next ? { ...rest, limit: next } : rest));
  };

  const setLimit = (raw: string) => {
    if (!sort) return;
    const text = raw.trim();
    const next = text === "" ? undefined : Number(text);
    if (next !== undefined && (!Number.isInteger(next) || next < 1)) return;
    if (sort.kind === "dimension") {
      const { limit: _limit, ...rest } = sort;
      onChange(setDraftSort(draft, next ? { ...rest, limit: { count: next } } : rest));
      return;
    }
    const level = sort.limit?.level;
    if (next === undefined && level) setRanking({ column: sort.column, level });
    const remembered =
      ranking?.column === sort.column && dims.includes(ranking.level) ? ranking.level : undefined;
    const nextLevel = level ?? remembered;
    setColumnLimit(
      sort,
      next === undefined ? undefined : { count: next, ...(nextLevel && { level: nextLevel }) },
    );
  };

  return (
    <Popover>
      <PopoverTrigger
        render={
          <SelectButton
            aria-label={`排序与数量：${triggerLabel}`}
            className="w-auto shrink-0"
            icon={triggerIcon}
            size="sm"
          />
        }
      >
        {triggerLabel}
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        aria-label="排序与数量"
        className={POPUP_LIST_PADDING}
        width="medium"
      >
        <PopupTitle>排序依据</PopupTitle>
        <div className="flex gap-1.5 px-2 py-1 md:px-1.5">
          <div className="min-w-0 flex-1">
            <Select onValueChange={pickSort} value={sortKeyOf(sort)}>
              <SelectTrigger aria-label="排序依据">
                <SelectValue>{sortLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={DEFAULT_SORT}>默认顺序</SelectItem>
                {columns.map((col) => (
                  <SelectItem key={col.key} value={`column:${col.key}`}>
                    {columnDisplayTitle(col, catalog)}
                  </SelectItem>
                ))}
                {dims.map((dimId) => (
                  <SelectItem key={`dimension:${dimId}`} value={`dimension:${dimId}`}>
                    {dimensionDisplayTitle(catalog, dimId)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-label={sort?.direction === "asc" ? "改为降序" : "改为升序"}
                  disabled={!sort}
                  onClick={() => {
                    if (sort) {
                      onChange(
                        setDraftSort(draft, {
                          ...sort,
                          direction: sort.direction === "desc" ? "asc" : "desc",
                        }),
                      );
                    }
                  }}
                  size="icon"
                  variant="secondary"
                />
              }
            >
              {sort?.direction === "asc" ? <ArrowUpNarrowWideIcon /> : <ArrowDownWideNarrowIcon />}
            </TooltipTrigger>
            <TooltipPopup>{sort?.direction === "asc" ? "当前升序" : "当前降序"}</TooltipPopup>
          </Tooltip>
        </div>
        <PopupSeparator />
        <PopupTitle
          blocked={sort ? undefined : "请先选择排序依据"}
          description="按排序结果保留前 N 项"
        >
          最多显示
        </PopupTitle>
        <div className="p-2 pt-1 md:px-1.5">
          <Input
            aria-label="Top N 数量"
            disabled={!sort}
            inputMode="numeric"
            min={1}
            onChange={(event) => setLimit(event.target.value)}
            placeholder="不限"
            type="number"
            value={count ?? ""}
          />
        </div>
        {topN ? (
          <PopupSection label="Top N 对象">
            <div className="px-2 pb-1 md:px-1.5">
              <Select
                onValueChange={(level) => {
                  if (typeof level !== "string") return;
                  setRanking(null);
                  setColumnLimit(topN.sort, {
                    count: topN.limit.count,
                    ...(level !== ALL_GROUPS && { level }),
                  });
                }}
                value={topN.limit.level ?? ALL_GROUPS}
              >
                <SelectTrigger aria-label="Top N 对象" size="sm">
                  <SelectValue>
                    {topN.limit.level
                      ? dimensionDisplayTitle(catalog, topN.limit.level)
                      : "按组合行"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ALL_GROUPS}>按组合行</SelectItem>
                  {dims.map((dim) => (
                    <SelectItem key={dim} value={dim}>
                      {dimensionDisplayTitle(catalog, dim)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </PopupSection>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

const METRICS_AXIS: TableAxis = { kind: "metrics" };
const TIME_AXIS: TableAxis = { kind: "time" };

function axisLabelOf(titleOf: (key: string) => string) {
  return (axis: TableAxis) =>
    axis.kind === "metrics" ? "指标" : axis.kind === "time" ? "期间" : titleOf(axis.dimension);
}

// 透视表的行列：两个轴位都打开同一个布局编辑器，交换按钮对调行列上的维度与期间。
function PivotAxes({
  model,
  view,
}: {
  model: PresentationModel;
  view: Extract<Presentation, { type: "table" }>;
}): React.ReactElement | null {
  const { pool, tablePlan, includeTotals, multiYearMonthly, titleOf } = model;
  const hasTime = pool.timeShape !== "single";
  const dimensionAxes = pool.dimensions.map(
    (dimension): TableAxis => ({ kind: "dimension", dimension }),
  );
  const defaultMonthPivot =
    view.columns === undefined &&
    (tablePlan
      ? tablePlan.kind === "pivot" && tablePlan.columnAxes.some((axis) => axis.kind === "year")
      : multiYearMonthly);
  const tableColumns =
    view.columns ??
    (tablePlan?.kind === "pivot"
      ? tablePlan.columnAxes.map((axis) =>
          axis.kind === "year" || axis.kind === "month" ? TIME_AXIS : axis,
        )
      : tablePlan
        ? []
        : hasTime && dimensionAxes.length
          ? [METRICS_AXIS, TIME_AXIS]
          : [METRICS_AXIS]);
  const selected = new Set(tableColumns.map(tableAxisKey));
  const candidates = [
    ...(pool.measures.length > 0 ? [METRICS_AXIS] : []),
    ...(hasTime ? [TIME_AXIS] : []),
    ...dimensionAxes,
  ];
  const setColumns = (columns: TableAxis[] | undefined) =>
    model.updatePresentation({ ...view, columns });
  // 只剩一个轴位时没有可排的行列，仍保留指定过的布局的恢复入口。
  if (candidates.length < 2) {
    return view.columns === undefined ? null : (
      <InspectorRow label="恢复自动布局" onClick={() => setColumns(undefined)} />
    );
  }
  const remaining = candidates.filter((axis) => !selected.has(tableAxisKey(axis)));
  const rowAxes = [
    ...dimensionAxes.filter((axis) => !selected.has(tableAxisKey(axis))),
    ...(hasTime && !selected.has(tableAxisKey(TIME_AXIS)) ? [TIME_AXIS] : []),
  ];
  const labelOf = axisLabelOf(titleOf);

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= tableColumns.length) return;
    const next = [...tableColumns];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setColumns(next);
  };
  const add = (axis: TableAxis) => {
    const metricsIdx = tableColumns.findIndex((item) => item.kind === "metrics");
    if (metricsIdx < 0) return setColumns([...tableColumns, axis]);
    const next = [...tableColumns];
    next.splice(axis.kind === "time" ? metricsIdx + 1 : metricsIdx, 0, axis);
    setColumns(next);
  };
  const swapped = [...(selected.has(tableAxisKey(METRICS_AXIS)) ? [METRICS_AXIS] : []), ...rowAxes];
  const swapReason = defaultMonthPivot
    ? "按年份分列的月度表不支持交换行列"
    : includeTotals && rowAxes.some((axis) => axis.kind === "dimension")
      ? "开启总计时，维度仅支持留在行轴"
      : rowAxes.length === 0 && tableColumns.every((axis) => axis.kind === "metrics")
        ? "没有可交换的行列"
        : undefined;

  const editor = (
    <PopoverPopup align="end" className={POPUP_LIST_PADDING} width="medium">
      <PopupTitle>表格布局</PopupTitle>
      {tableColumns.length > 0 ? (
        <InspectorRow label="使用明细表" onClick={() => setColumns([])} />
      ) : null}
      {defaultMonthPivot ? (
        <InspectorRow label="年份" onClick={() => setColumns([METRICS_AXIS])}>
          改用完整期间作行轴
        </InspectorRow>
      ) : null}
      {view.columns !== undefined ? (
        <InspectorRow
          label={multiYearMonthly ? "恢复按年份分列" : "恢复自动布局"}
          onClick={() => setColumns(undefined)}
        />
      ) : null}
      <PopupSection label="列轴">
        {tableColumns.map((axis, index) => (
          <InspectorRow
            actions={
              <>
                <Button
                  aria-label={`上移${labelOf(axis)}`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                  size="icon-xs"
                  variant="tertiary-subtle"
                >
                  <ChevronUpIcon />
                </Button>
                <Button
                  aria-label={`下移${labelOf(axis)}`}
                  disabled={index === tableColumns.length - 1}
                  onClick={() => move(index, 1)}
                  size="icon-xs"
                  variant="tertiary-subtle"
                >
                  <ChevronDownIcon />
                </Button>
                {axis.kind === "metrics" ? (
                  <span aria-hidden="true" className="size-6 shrink-0" />
                ) : (
                  <Button
                    aria-label={`将${labelOf(axis)}移到行轴`}
                    onClick={() =>
                      setColumns(tableColumns.filter((_, position) => position !== index))
                    }
                    size="icon-xs"
                    variant="tertiary-subtle"
                  >
                    <XIcon />
                  </Button>
                )}
              </>
            }
            key={tableAxisKey(axis)}
            label={labelOf(axis)}
          />
        ))}
      </PopupSection>
      {remaining.length > 0 ? (
        <PopupSection label="加入列轴">
          {remaining.map((axis) => {
            const blocked = includeTotals && axis.kind === "dimension";
            return (
              <InspectorRow
                blocked={blocked ? "开启总计时，维度仅支持留在行轴" : undefined}
                key={tableAxisKey(axis)}
                label={labelOf(axis)}
                onClick={blocked ? undefined : () => add(axis)}
              />
            );
          })}
        </PopupSection>
      ) : null}
    </PopoverPopup>
  );

  const axisRow = (label: string, value: string) => (
    <InspectorAxisRow label={label}>
      <Popover>
        <PopoverTrigger render={<SelectButton aria-label={label} size="sm" variant="highlight" />}>
          {value}
        </PopoverTrigger>
        {editor}
      </Popover>
    </InspectorAxisRow>
  );

  return (
    <div className="flex items-center gap-2 pt-1 pb-2 pl-0.5" data-slot="pivot-axes">
      <InspectorAxisBox>
        {axisRow("行", defaultMonthPivot ? "月份" : rowAxes.map(labelOf).join(" · ") || "无")}
        {axisRow(
          "列",
          defaultMonthPivot ? "指标 · 年份" : tableColumns.map(labelOf).join(" · ") || "明细表",
        )}
      </InspectorAxisBox>
      <Tooltip>
        <TooltipTrigger render={<span className="inline-flex" />}>
          <Button
            aria-label="交换行列"
            disabled={Boolean(swapReason)}
            onClick={() => setColumns(swapped)}
            size="icon-sm"
            variant="tertiary-subtle"
          >
            <ArrowLeftRightIcon />
          </Button>
        </TooltipTrigger>
        <TooltipPopup>{swapReason ?? "交换行列"}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

// 分组分区：维度行（替换、移除）与行内排序/Top N；透视表时追加行列轴位。
export function BreakdownSection({
  catalog,
  draft,
  model,
  diagnostics,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  model: PresentationModel;
  diagnostics: readonly Diagnostic[];
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const query = draft.query;
  const dims = query.dimensions ?? [];
  const sortDiagnostic = diagnostics.find((item) => item.code === "invalid_sort");
  const addGroups = useMemo(
    () => buildDimensionGroups(catalog, (dimId) => dimensionCandidateReason(catalog, query, dimId)),
    [catalog, query],
  );
  const pivot =
    model.presentation.type === "table" ? (
      <PivotAxes model={model} view={model.presentation} />
    ) : null;
  const strandedSort =
    dims.length === 0 && query.sort
      ? query.sort.kind === "dimension"
        ? "分组维度"
        : columnKeyTitle(query.columns, query.sort.column, catalog)
      : null;
  const hasContent = dims.length > 0 || strandedSort || sortDiagnostic || pivot;

  return (
    <InspectorSection
      icon={<DimensionIcon />}
      title="分组"
      trigger={(button) => (
        <MemberPopover
          groups={addGroups}
          onPick={(member) => onChange(addDimension(draft, member.id))}
          placeholder="搜索分组维度"
          selected={dims}
          trigger={button}
        />
      )}
    >
      {hasContent ? (
        <>
          {dims.map((dimId, index) => {
            const title = dimensionDisplayTitle(catalog, dimId);
            const replaceGroups = buildDimensionGroups(catalog, (candidateId) =>
              candidateId === dimId
                ? undefined
                : dimensionCandidateReason(catalog, query, candidateId, dimId),
            );
            return (
              <div className="mt-1 mb-1.5 flex items-center gap-2.5" key={dimId}>
                <div className="min-w-0 grow">
                  <MemberPopover
                    groups={replaceGroups}
                    onPick={(picked) => onChange(replaceDimension(draft, dimId, picked.id))}
                    placeholder="替换为其他分组维度"
                    selected={dims}
                    trigger={
                      <SelectButton aria-label={`分组维度：${title}`} size="sm">
                        {title}
                      </SelectButton>
                    }
                  />
                </div>
                {index === 0 ? (
                  <SortPopover catalog={catalog} draft={draft} onChange={onChange} />
                ) : null}
                <Button
                  aria-label={`移除分组 ${title}`}
                  onClick={() => onChange(removeDimension(draft, dimId))}
                  size="icon-sm"
                  variant="tertiary-more-subtle"
                >
                  <MinusIcon />
                </Button>
              </div>
            );
          })}
          {strandedSort ? (
            <InspectorRow
              actions={
                <Button
                  aria-label="清除排序"
                  onClick={() => onChange(setDraftSort(draft, undefined))}
                  size="icon-sm"
                  variant="tertiary-more-subtle"
                >
                  <MinusIcon />
                </Button>
              }
              label={`按${strandedSort}${query.sort?.direction === "asc" ? "升序" : "降序"}`}
            />
          ) : null}
          {sortDiagnostic ? (
            <Alert className="my-1.5" variant="warning">
              <AlertDescription>
                {sortDiagnostic.message} {sortDiagnostic.suggestion}
              </AlertDescription>
            </Alert>
          ) : null}
          {pivot}
        </>
      ) : undefined}
    </InspectorSection>
  );
}

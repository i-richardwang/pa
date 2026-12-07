import { columnDisplayTitle, dimensionDisplayTitle } from "#/lib/query_history";
import type { CatalogDto, Diagnostic } from "@pa/semantic";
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

function sortKeyOf(sort: WorkbenchDraft["query"]["sort"]): string {
  if (!sort) return DEFAULT_SORT;
  return sort.by === "dimension" && sort.dimension ? `dim:${sort.dimension}` : sort.by;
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
  const [ranking, setRanking] = useState<{ by: string; dimension: string } | null>(null);
  const topNSort = dims.length > 1 && sort && sort.by !== "dimension" && sort.limit ? sort : null;

  const sortLabel = !sort
    ? "默认顺序"
    : sort.by === "dimension" && sort.dimension
      ? dimensionDisplayTitle(catalog, sort.dimension)
      : columnKeyTitle(columns, sort.by, catalog);
  const triggerLabel = !sort
    ? "排序"
    : sort.limit
      ? `前 ${sort.limit}`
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
    const isDim = next.startsWith("dim:");
    onChange(
      setDraftSort(draft, {
        by: isDim ? "dimension" : next,
        ...(isDim
          ? { dimension: next.slice(4) }
          : topNSort?.dimension
            ? { dimension: topNSort.dimension }
            : {}),
        direction: sort?.direction ?? "desc",
        ...(sort?.limit ? { limit: sort.limit } : {}),
      }),
    );
  };

  const setLimit = (raw: string) => {
    if (!sort) return;
    const text = raw.trim();
    const limit = text === "" ? undefined : Number(text);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) return;
    if (limit === undefined && sort.by !== "dimension" && sort.dimension) {
      setRanking({ by: sort.by, dimension: sort.dimension });
    }
    const remembered =
      ranking?.by === sort.by && dims.includes(ranking.dimension) ? ranking.dimension : undefined;
    onChange(
      setDraftSort(draft, {
        ...sort,
        limit,
        dimension: sort.dimension ?? (limit ? remembered : undefined),
      }),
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
                  <SelectItem key={col.key} value={col.key}>
                    {columnDisplayTitle(col, catalog)}
                  </SelectItem>
                ))}
                {dims.map((dimId) => (
                  <SelectItem key={`dim:${dimId}`} value={`dim:${dimId}`}>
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
            value={sort?.limit ?? ""}
          />
        </div>
        {topNSort ? (
          <PopupSection label="Top N 对象">
            <div className="px-2 pb-1 md:px-1.5">
              <Select
                onValueChange={(dimension) => {
                  if (typeof dimension !== "string") return;
                  setRanking(null);
                  onChange(
                    setDraftSort(draft, {
                      ...topNSort,
                      dimension: dimension === "__rows__" ? undefined : dimension,
                    }),
                  );
                }}
                value={topNSort.dimension ?? "__rows__"}
              >
                <SelectTrigger aria-label="Top N 对象" size="sm">
                  <SelectValue>
                    {topNSort.dimension
                      ? dimensionDisplayTitle(catalog, topNSort.dimension)
                      : "按组合行"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="__rows__">按组合行</SelectItem>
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

function axisLabelOf(titleOf: (key: string) => string) {
  return (axis: string) => (axis === "metrics" ? "指标" : axis === "time" ? "期间" : titleOf(axis));
}

// 透视表的行列：两个轴位都打开同一个布局编辑器，交换按钮对调行列上的维度与期间。
function PivotAxes({ model }: { model: PresentationModel }): React.ReactElement | null {
  const { presentation, pool, tablePlan, includeTotals, multiYearMonthly, titleOf } = model;
  const hasTime = pool.timeShape !== "single";
  const dimensions = pool.dimensions;
  const defaultMonthPivot =
    presentation.columns === undefined &&
    (tablePlan
      ? tablePlan.kind === "pivot" &&
        tablePlan.columnAxes.some((axis) => axis.kind === "time" && axis.level === "year")
      : multiYearMonthly);
  const tableColumns =
    presentation.columns ??
    (tablePlan?.kind === "pivot"
      ? tablePlan.columnAxes.map((axis) => (axis.kind === "field" ? axis.column.key : axis.kind))
      : tablePlan
        ? []
        : hasTime && dimensions.length
          ? ["metrics", "time"]
          : ["metrics"]);
  const candidates = [
    ...(pool.measures.length > 0 ? ["metrics"] : []),
    ...(hasTime ? ["time"] : []),
    ...dimensions,
  ];
  if (candidates.length < 2) return null;
  const remaining = candidates.filter((axis) => !tableColumns.includes(axis));
  const rowAxes = [
    ...dimensions.filter((dim) => !tableColumns.includes(dim)),
    ...(hasTime && !tableColumns.includes("time") ? ["time"] : []),
  ];
  const labelOf = axisLabelOf(titleOf);
  const setColumns = (columns: string[] | undefined) =>
    model.updatePresentation({ ...presentation, type: "table", columns });

  const move = (axis: string, delta: -1 | 1) => {
    const idx = tableColumns.indexOf(axis);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= tableColumns.length) return;
    const next = [...tableColumns];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    setColumns(next);
  };
  const add = (axis: string) => {
    if (tableColumns.includes(axis)) return;
    const metricsIdx = tableColumns.indexOf("metrics");
    if (metricsIdx < 0) return setColumns([...tableColumns, axis]);
    const next = [...tableColumns];
    next.splice(axis === "time" ? metricsIdx + 1 : metricsIdx, 0, axis);
    setColumns(next);
  };
  const swapped = [...(tableColumns.includes("metrics") ? ["metrics"] : []), ...rowAxes];
  const swapReason = defaultMonthPivot
    ? "按年份分列的月度表不支持交换行列"
    : includeTotals && rowAxes.some((axis) => axis !== "time")
      ? "开启总计时，维度仅支持留在行轴"
      : rowAxes.length === 0 && tableColumns.every((axis) => axis === "metrics")
        ? "没有可交换的行列"
        : undefined;

  const editor = (
    <PopoverPopup align="end" className={POPUP_LIST_PADDING} width="medium">
      <PopupTitle>表格布局</PopupTitle>
      {tableColumns.length > 0 ? (
        <InspectorRow label="使用明细表" onClick={() => setColumns([])} />
      ) : null}
      {defaultMonthPivot ? (
        <InspectorRow label="年份" onClick={() => setColumns(["metrics"])}>
          改用完整期间作行轴
        </InspectorRow>
      ) : null}
      {presentation.columns !== undefined ? (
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
                  onClick={() => move(axis, -1)}
                  size="icon-xs"
                  variant="tertiary-subtle"
                >
                  <ChevronUpIcon />
                </Button>
                <Button
                  aria-label={`下移${labelOf(axis)}`}
                  disabled={index === tableColumns.length - 1}
                  onClick={() => move(axis, 1)}
                  size="icon-xs"
                  variant="tertiary-subtle"
                >
                  <ChevronDownIcon />
                </Button>
                {axis === "metrics" ? (
                  <span aria-hidden="true" className="size-6 shrink-0" />
                ) : (
                  <Button
                    aria-label={`将${labelOf(axis)}移到行轴`}
                    onClick={() => setColumns(tableColumns.filter((item) => item !== axis))}
                    size="icon-xs"
                    variant="tertiary-subtle"
                  >
                    <XIcon />
                  </Button>
                )}
              </>
            }
            key={axis}
            label={labelOf(axis)}
          />
        ))}
      </PopupSection>
      {remaining.length > 0 ? (
        <PopupSection label="加入列轴">
          {remaining.map((axis) => {
            const blocked = includeTotals && axis !== "metrics" && axis !== "time";
            return (
              <InspectorRow
                blocked={blocked ? "开启总计时，维度仅支持留在行轴" : undefined}
                key={axis}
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
    <div className="flex justify-between py-1.5 md:py-1">
      <div className="mt-1.75 mb-0.5 w-[27%] pl-1 text-secondary md:mt-1.25 md:pl-0">{label}</div>
      <div className="-mr-1.5 max-w-[72%] flex-1 md:-mr-2 md:max-w-41.5 lg:max-w-45">
        <Popover>
          <PopoverTrigger
            render={<SelectButton aria-label={label} size="sm" variant="highlight" />}
          >
            {value}
          </PopoverTrigger>
          {editor}
        </Popover>
      </div>
    </div>
  );

  return (
    <div className="flex items-center gap-2 pt-1 pb-2 pl-0.5" data-slot="pivot-axes">
      <div className="grow divide-y divide-trans-10 rounded-xl border border-trans-10 bg-surface-primary px-3 md:rounded-lg">
        {axisRow("行", defaultMonthPivot ? "月份" : rowAxes.map(labelOf).join(" · ") || "无")}
        {axisRow(
          "列",
          defaultMonthPivot ? "指标 · 年份" : tableColumns.map(labelOf).join(" · ") || "明细表",
        )}
      </div>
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
  const pivot = model.presentation.type === "table" ? <PivotAxes model={model} /> : null;
  const strandedSort =
    dims.length === 0 && query.sort
      ? query.sort.by === "dimension"
        ? "分组维度"
        : columnKeyTitle(query.columns, query.sort.by, catalog)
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

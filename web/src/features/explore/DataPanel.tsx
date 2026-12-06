import { columnDisplayTitle, dimensionDisplayTitle } from "#/lib/query_history";
import type { CatalogDto, Diagnostic } from "@pa/semantic";
import {
  CalculatorIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  ListFilterIcon,
  MinusIcon,
  PercentIcon,
  SigmaIcon,
  SlidersHorizontalIcon,
  TagIcon,
} from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import { Badge, InspectorBody, InspectorRow, InspectorSection, SelectButton } from "#/ui/index";
import { type ColumnDialogState, ColumnEditorDialog } from "./ColumnEditorDialog";
import { RowIconAction, SectionAddButton } from "./DataPanelControls";
import { DataPanelSortSection } from "./DataPanelSortSection";
import {
  addDimension,
  addGlobalFilter,
  addMetricColumn,
  dimensionCandidateReason,
  filterDimensionCandidateReason,
  metricCandidateReason,
  type QueryColumn,
  removeColumn,
  removeDimension,
  reorderColumn,
  replaceDimension,
  setGlobalFilters,
  type WorkbenchDraft,
} from "./draft";
import { FilterEditor } from "./FilterEditor";
import {
  buildDimensionGroups,
  buildMeasureGroups,
  MemberPopover,
  type PickableMember,
} from "./MemberPicker";

const ADD_PERCENT_PICK_ID = "__add_percent_of_total__";
const ADD_CALC_PICK_ID = "__add_calc_column__";

export function DataPanel({
  catalog,
  draft,
  onChange,
  diagnostics,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  onChange: (next: WorkbenchDraft) => void;
  diagnostics: readonly Diagnostic[];
}): React.ReactElement {
  const [columnDialog, setColumnDialog] = useState<ColumnDialogState>(null);

  const query = draft.query;
  const filters = query.filters ?? [];
  const columns = query.columns;
  const dims = query.dimensions ?? [];

  const filterDimGroups = useMemo(
    () =>
      buildDimensionGroups(catalog, (dimId) =>
        filterDimensionCandidateReason(catalog, query, dimId),
      ),
    [catalog, query],
  );

  const measureGroups = useMemo(
    () =>
      buildMeasureGroups(catalog, (metricId) => metricCandidateReason(catalog, query, metricId)),
    [catalog, query],
  );

  const breakdownDimGroups = useMemo(
    () => buildDimensionGroups(catalog, (dimId) => dimensionCandidateReason(catalog, query, dimId)),
    [catalog, query],
  );

  const hasEligiblePercentMetric = useMemo(
    () =>
      columns.some(
        (col) =>
          col.kind === "metric" &&
          catalog.measures.find((m) => m.id === col.metric)?.capabilities.percent_of_total,
      ),
    [catalog.measures, columns],
  );

  const metricExtras = useMemo(() => {
    const percentReason = !hasEligiblePercentMetric
      ? "请先添加一个支持占比的指标"
      : dims.length === 0
        ? "请先添加一个分组维度"
        : undefined;
    const calcReason = columns.length === 0 ? "请先至少添加一个指标列" : undefined;

    const items: PickableMember[] = [
      {
        id: ADD_PERCENT_PICK_ID,
        kind: "measure",
        title: "分组占比",
        description: "按指定分组维度计算指标占比（各组加总 100%）",
        groupLabel: "派生与计算",
        incompatible: Boolean(percentReason),
        ...(percentReason ? { incompatibleReason: percentReason } : {}),
        icon: <PercentIcon aria-hidden="true" className="size-4 shrink-0 text-pa-faint" />,
      },
      {
        id: ADD_CALC_PICK_ID,
        kind: "measure",
        title: "计算列（加减乘除 / 变化率）",
        description: "使用结果列与常量计算四则运算或变化率",
        groupLabel: "派生与计算",
        incompatible: Boolean(calcReason),
        ...(calcReason ? { incompatibleReason: calcReason } : {}),
        icon: <CalculatorIcon aria-hidden="true" className="size-4 shrink-0 text-pa-faint" />,
      },
    ];
    return { label: "派生与计算", items };
  }, [columns.length, dims.length, hasEligiblePercentMetric]);

  return (
    <>
      <InspectorBody face="settings">
        <InspectorSection
          actions={
            <MemberPopover
              groups={filterDimGroups}
              onPick={(member) =>
                onChange(addGlobalFilter(draft, { dimension: member.id, op: "one_of", value: [] }))
              }
              placeholder="搜索筛选维度"
              trigger={<SectionAddButton label="添加筛选维度" />}
            />
          }
          contentClassName="px-0 pt-0 md:px-0"
          icon={<ListFilterIcon />}
          title="筛选"
        >
          {filters.length > 0 ? (
            <FilterEditor
              catalog={catalog}
              filters={filters}
              onChange={(next) => onChange(setGlobalFilters(draft, next))}
            />
          ) : undefined}
        </InspectorSection>

        <InspectorSection
          actions={
            <MemberPopover
              extras={metricExtras}
              groups={measureGroups}
              onPick={(member) => {
                if (member.id === ADD_PERCENT_PICK_ID) {
                  setColumnDialog({ mode: "create_percent" });
                  return;
                }
                if (member.id === ADD_CALC_PICK_ID) {
                  setColumnDialog({ mode: "create_calc" });
                  return;
                }
                onChange(addMetricColumn(draft, member.id, catalog));
              }}
              placeholder="搜索指标或计算列"
              trigger={<SectionAddButton label="添加指标" />}
            />
          }
          contentClassName="px-0 pt-0 md:px-0"
          icon={<SigmaIcon />}
          title="指标"
        >
          {columns.length > 0
            ? columns.map((col: QueryColumn, index) => {
                const title = columnDisplayTitle(col, catalog);
                const badges: React.ReactNode[] = [];
                if (col.kind === "metric" && col.time) {
                  badges.push(
                    <Badge key="time">
                      <ClockIcon aria-hidden="true" />
                      独立期间
                    </Badge>,
                  );
                }
                if (col.kind === "metric" && col.filters?.length) {
                  badges.push(<Badge key="filters">筛选 {col.filters.length}</Badge>);
                }
                if (col.kind === "percent_of_total") {
                  badges.push(<Badge key="pct">占比</Badge>);
                }
                if (col.kind === "calc") {
                  badges.push(<Badge key="calc">计算</Badge>);
                }
                return (
                  <InspectorRow
                    actions={
                      <>
                        <RowIconAction
                          icon={<SlidersHorizontalIcon />}
                          label={`编辑 ${title}`}
                          onClick={() => setColumnDialog({ mode: "edit", columnKey: col.key })}
                          tip="编辑标题、独立期间、局部筛选或计算表达式"
                        />
                        <RowIconAction
                          disabled={index === 0}
                          icon={<ChevronUpIcon />}
                          label={`上移 ${title}`}
                          onClick={() => onChange(reorderColumn(draft, index, -1))}
                          tip="上移"
                        />
                        <RowIconAction
                          disabled={index === columns.length - 1}
                          icon={<ChevronDownIcon />}
                          label={`下移 ${title}`}
                          onClick={() => onChange(reorderColumn(draft, index, 1))}
                          tip="下移"
                        />
                        <RowIconAction
                          icon={<MinusIcon />}
                          label={`移除 ${title}`}
                          onClick={() => onChange(removeColumn(draft, col.key))}
                          tip="移除该列"
                        />
                      </>
                    }
                    indent
                    key={col.key}
                    label={title}
                    onClick={() => setColumnDialog({ mode: "edit", columnKey: col.key })}
                  >
                    {badges.length > 0 ? (
                      <span className="flex flex-wrap justify-end gap-1">{badges}</span>
                    ) : null}
                  </InspectorRow>
                );
              })
            : undefined}
        </InspectorSection>

        <InspectorSection
          actions={
            <MemberPopover
              groups={breakdownDimGroups}
              onPick={(member) => onChange(addDimension(draft, member.id))}
              placeholder="搜索分组维度"
              selected={dims}
              trigger={<SectionAddButton label="添加分组维度" />}
            />
          }
          contentClassName="px-0 pt-0 md:px-0"
          icon={<TagIcon />}
          title="分组"
        >
          {dims.length > 0
            ? dims.map((dimId) => {
                const dimTitle = dimensionDisplayTitle(catalog, dimId);
                const replaceGroups = buildDimensionGroups(catalog, (candidateId) =>
                  candidateId === dimId
                    ? undefined
                    : dimensionCandidateReason(catalog, query, candidateId, dimId),
                );
                return (
                  <InspectorRow
                    actions={
                      <RowIconAction
                        icon={<MinusIcon />}
                        label={`移除分组 ${dimTitle}`}
                        onClick={() => onChange(removeDimension(draft, dimId))}
                        tip="移除该分组维度"
                      />
                    }
                    indent
                    key={dimId}
                    label={
                      <MemberPopover
                        groups={replaceGroups}
                        onPick={(picked) => onChange(replaceDimension(draft, dimId, picked.id))}
                        placeholder="替换为其他分组维度"
                        selected={dims}
                        trigger={
                          <SelectButton className="w-full" size="sm" variant="ghost">
                            {dimTitle}
                          </SelectButton>
                        }
                      />
                    }
                  />
                );
              })
            : undefined}
        </InspectorSection>

        <DataPanelSortSection
          catalog={catalog}
          diagnostics={diagnostics}
          draft={draft}
          onChange={onChange}
        />
      </InspectorBody>

      <ColumnEditorDialog
        catalog={catalog}
        draft={draft}
        onChange={onChange}
        onClose={() => setColumnDialog(null)}
        state={columnDialog}
      />
    </>
  );
}

import type { CatalogDto } from "@pa/semantic";
import { ArrowUpDownIcon, MinusIcon, PlusIcon } from "lucide-react";
import type * as React from "react";
import {
  Button,
  Hint,
  Input,
  InspectorRow,
  InspectorSection,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SwitchField,
  ToggleGroup,
  ToggleGroupItem,
} from "#/ui/index";
import { RowIconAction } from "./DataPanelControls";
import {
  columnDisplayTitle,
  columnKeyTitle,
  dimensionDisplayTitle,
  HAVING_OP_LABELS,
  type HavingOperator,
  setDraftHaving,
  setDraftSort,
  setIncludeTotals,
  type WorkbenchDraft,
} from "./draft";

const HAVING_OPERATORS: readonly HavingOperator[] = ["gt", "gte", "lt", "lte", "eq"];

export function DataPanelSortSection({
  catalog,
  draft,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const query = draft.query;
  const columns = query.columns;
  const dims = query.dimensions ?? [];
  const having = query.having ?? [];

  const sortValue = query.sort
    ? query.sort.by === "dimension" && query.sort.dimension
      ? `dim:${query.sort.dimension}`
      : query.sort.by
    : "__default__";

  const sortLabel = (() => {
    if (!query.sort) return "默认顺序";
    if (query.sort.by === "dimension" && query.sort.dimension) {
      return dimensionDisplayTitle(catalog, query.sort.dimension);
    }
    return columnKeyTitle(columns, query.sort.by, catalog);
  })();

  const hasAdvanced = Boolean(having.length > 0 || query.sort || query.summary);

  return (
    <InspectorSection
      collapsible
      contentClassName="flex flex-col gap-2 px-0 pt-1 md:px-0"
      defaultExpanded={hasAdvanced}
      icon={<ArrowUpDownIcon />}
      title="排序与汇总"
    >
      <SwitchField
        checked={query.summary === "grand_total"}
        indent
        label="显示总计"
        onCheckedChange={(checked) => onChange(setIncludeTotals(draft, checked))}
        tooltip="沿用当前筛选与期间计算跨分组总计行；开启后表格列轴将自动移除业务维度。"
      />

      <InspectorRow indent label="排序依据">
        <Select
          onValueChange={(next) => {
            if (typeof next !== "string") return;
            if (next === "__default__") {
              onChange(setDraftSort(draft, undefined));
              return;
            }
            const isDim = next.startsWith("dim:");
            onChange(
              setDraftSort(draft, {
                by: isDim ? "dimension" : next,
                ...(isDim ? { dimension: next.slice(4) } : {}),
                direction: query.sort?.direction ?? "desc",
                ...(query.sort?.limit ? { limit: query.sort.limit } : {}),
              }),
            );
          }}
          value={sortValue}
        >
          <SelectTrigger
            aria-label="排序依据"
            className="w-auto justify-end"
            size="sm"
            variant="ghost"
          >
            <SelectValue>{sortLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="__default__">默认顺序</SelectItem>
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
      </InspectorRow>

      {query.sort ? (
        <>
          <InspectorRow indent label="排序方向">
            <ToggleGroup
              aria-label="排序方向"
              bordered
              columns={2}
              onValueChange={(vals) => {
                const dir = vals[0];
                if ((dir === "desc" || dir === "asc") && query.sort) {
                  onChange(setDraftSort(draft, { ...query.sort, direction: dir }));
                }
              }}
              value={[query.sort.direction]}
            >
              <ToggleGroupItem className="h-7 px-2.5 text-xs" value="desc">
                降序
              </ToggleGroupItem>
              <ToggleGroupItem className="h-7 px-2.5 text-xs" value="asc">
                升序
              </ToggleGroupItem>
            </ToggleGroup>
          </InspectorRow>

          <InspectorRow indent label="Top N 限制">
            <Input
              aria-label="Top N 数量"
              className="w-20"
              inputMode="numeric"
              min={1}
              onChange={(event) => {
                if (!query.sort) return;
                const raw = event.target.value.trim();
                const parsed = raw === "" ? undefined : Number.parseInt(raw, 10);
                onChange(
                  setDraftSort(draft, {
                    ...query.sort,
                    limit:
                      parsed !== undefined && Number.isFinite(parsed) && parsed > 0
                        ? parsed
                        : undefined,
                  }),
                );
              }}
              placeholder="不限"
              size="sm"
              type="number"
              value={query.sort.limit ?? ""}
            />
          </InspectorRow>
        </>
      ) : null}

      <div className="px-2 pt-1">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-pa-muted text-xs">结果条件（聚合后筛选）</span>
          <Button
            disabled={columns.length === 0}
            onClick={() => {
              const firstCol = columns[0];
              if (!firstCol) return;
              onChange(
                setDraftHaving(draft, [...having, { column: firstCol.key, op: "gt", value: 0 }]),
              );
            }}
            size="compact"
            variant="subtle"
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
            添加条件
          </Button>
        </div>
        {having.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {(() => {
              const counts = new Map<string, number>();
              return having.map((rule, index) => {
                const seq = (counts.get(rule.column) ?? 0) + 1;
                counts.set(rule.column, seq);
                return (
                  <div
                    className="flex items-center gap-1 rounded-md border border-pa-line p-1.5"
                    key={`${rule.column}#${seq}`}
                  >
                    <Select
                      onValueChange={(next) => {
                        if (typeof next !== "string" || !next) return;
                        onChange(
                          setDraftHaving(
                            draft,
                            having.map((item, at) =>
                              at === index ? { ...item, column: next } : item,
                            ),
                          ),
                        );
                      }}
                      value={rule.column}
                    >
                      <SelectTrigger
                        aria-label="结果条件列"
                        className="min-w-0 flex-1"
                        size="sm"
                        variant="ghost"
                      >
                        <SelectValue>{columnKeyTitle(columns, rule.column, catalog)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {columns.map((col) => (
                          <SelectItem key={col.key} value={col.key}>
                            {columnDisplayTitle(col, catalog)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>

                    <Select
                      onValueChange={(next) => {
                        if (typeof next === "string" && next in HAVING_OP_LABELS) {
                          onChange(
                            setDraftHaving(
                              draft,
                              having.map((item, at) =>
                                at === index ? { ...item, op: next as HavingOperator } : item,
                              ),
                            ),
                          );
                        }
                      }}
                      value={rule.op}
                    >
                      <SelectTrigger
                        aria-label="结果条件运算符"
                        className="w-auto"
                        size="sm"
                        variant="ghost"
                      >
                        <SelectValue>{HAVING_OP_LABELS[rule.op]}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {HAVING_OPERATORS.map((op) => (
                          <SelectItem key={op} value={op}>
                            {HAVING_OP_LABELS[op]}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>

                    <Input
                      aria-label="结果条件数值"
                      className="w-18"
                      inputMode="decimal"
                      onChange={(event) => {
                        const num = Number(event.target.value);
                        if (!Number.isFinite(num)) return;
                        onChange(
                          setDraftHaving(
                            draft,
                            having.map((item, at) =>
                              at === index ? { ...item, value: num } : item,
                            ),
                          ),
                        );
                      }}
                      size="sm"
                      type="number"
                      value={rule.value}
                    />

                    <RowIconAction
                      icon={<MinusIcon />}
                      label="删除结果条件"
                      onClick={() =>
                        onChange(
                          setDraftHaving(
                            draft,
                            having.filter((_, at) => at !== index),
                          ),
                        )
                      }
                      tip="删除条件"
                    />
                  </div>
                );
              });
            })()}
          </div>
        ) : (
          <Hint>可对聚合结果数值设置阈值过滤。</Hint>
        )}
      </div>
    </InspectorSection>
  );
}

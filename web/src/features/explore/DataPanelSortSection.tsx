import { columnDisplayTitle, dimensionDisplayTitle } from "#/lib/query_history";
import type { CatalogDto, Diagnostic } from "@pa/semantic";
import { ArrowUpDownIcon, MinusIcon, PlusIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import {
  Alert,
  AlertDescription,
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
  columnKeyTitle,
  HAVING_OP_LABELS,
  type HavingOperator,
  setDraftHaving,
  setDraftSort,
  setIncludeTotals,
  type WorkbenchDraft,
} from "./draft";

const HAVING_OPERATORS = [
  "gt",
  "gte",
  "lt",
  "lte",
  "eq",
  "ne",
  "is_not_null",
  "is_null",
] satisfies HavingOperator[];

function HavingNumberInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <Input
      aria-label="结果条件数值"
      className="w-18"
      inputMode="decimal"
      onBlur={() => setEditing(null)}
      onChange={(event) => {
        const text = event.target.value;
        setEditing(text);
        if (text.trim() && Number.isFinite(Number(text))) onChange(Number(text));
      }}
      size="sm"
      step="any"
      type="number"
      value={editing ?? value}
    />
  );
}

export function DataPanelSortSection({
  catalog,
  diagnostics,
  draft,
  onChange,
}: {
  catalog: CatalogDto;
  diagnostics: readonly Diagnostic[];
  draft: WorkbenchDraft;
  onChange: (next: WorkbenchDraft) => void;
}): ReactElement {
  const query = draft.query;
  const diagnostic = diagnostics.find((item) => item.code === "invalid_sort");
  const [ranking, setRanking] = useState<{ by: string; dimension: string } | null>(null);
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

  const topNSort =
    dims.length > 1 && query.sort && query.sort.by !== "dimension" && query.sort.limit
      ? query.sort
      : null;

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
        onCheckedChange={(checked) => onChange(setIncludeTotals(draft, checked, catalog))}
        tooltip="沿用当前筛选与期间计算跨分组总计行；开启后表格列轴将自动移除业务维度。"
      />

      <InspectorRow indent label="排序依据">
        <Select
          onValueChange={(next) => {
            if (typeof next !== "string") return;
            setRanking(null);
            if (next === "__default__") {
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
                const limit = raw === "" ? undefined : Number(raw);
                if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) return;
                const sort = query.sort;
                if (limit === undefined && sort.by !== "dimension" && sort.dimension) {
                  setRanking({ by: sort.by, dimension: sort.dimension });
                }
                const remembered =
                  ranking?.by === sort.by && dims.includes(ranking.dimension)
                    ? ranking.dimension
                    : undefined;
                onChange(
                  setDraftSort(draft, {
                    ...sort,
                    limit,
                    dimension: sort.dimension ?? (limit ? remembered : undefined),
                  }),
                );
              }}
              placeholder="不限"
              size="sm"
              type="number"
              value={query.sort.limit ?? ""}
            />
          </InspectorRow>
          {topNSort ? (
            <InspectorRow indent label="Top N 对象">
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
                <SelectTrigger aria-label="Top N 对象" size="sm" variant="ghost">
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
            </InspectorRow>
          ) : null}
        </>
      ) : null}

      {diagnostic ? (
        <Alert className="mx-2" variant="warning">
          <AlertDescription>
            {diagnostic.message} {diagnostic.suggestion}
          </AlertDescription>
        </Alert>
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
                        const op = HAVING_OPERATORS.find((operator) => operator === next);
                        if (!op) return;
                        const updated =
                          op === "is_null" || op === "is_not_null"
                            ? { column: rule.column, op }
                            : { column: rule.column, op, value: "value" in rule ? rule.value : 0 };
                        onChange(
                          setDraftHaving(
                            draft,
                            having.map((item, at) => (at === index ? updated : item)),
                          ),
                        );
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

                    {"value" in rule ? (
                      <HavingNumberInput
                        onChange={(value) =>
                          onChange(
                            setDraftHaving(
                              draft,
                              having.map((item, at) => (at === index ? { ...rule, value } : item)),
                            ),
                          )
                        }
                        value={rule.value}
                      />
                    ) : null}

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
          <Hint>按聚合后的结果数值或空值筛选。</Hint>
        )}
      </div>
    </InspectorSection>
  );
}

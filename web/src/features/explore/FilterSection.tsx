import { orgSelectionLabels } from "#/lib/org_labels";
import { columnDisplayTitle } from "#/lib/query_history";
import type { CatalogDto } from "@pa/semantic";
import { Building2Icon, ListFilterIcon, MinusIcon, SigmaIcon } from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import {
  Button,
  Input,
  InspectorRow,
  InspectorSection,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "#/ui/index";
import { RowIconAction } from "./RowIconAction";
import {
  addGlobalFilter,
  clearDraftOrgFilter,
  columnKeyTitle,
  filterDimensionCandidateReason,
  HAVING_OP_LABELS,
  type HavingOperator,
  setDraftHaving,
  setGlobalFilters,
  type WorkbenchDraft,
} from "./draft";
import { FilterEditor } from "./FilterEditor";
import { buildDimensionGroups, MemberPopover, type PickableMember } from "./MemberPicker";

const ADD_HAVING_PICK_ID = "__add_having_rule__";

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
}): React.ReactElement {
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

function HavingRules({
  catalog,
  draft,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const columns = draft.query.columns;
  const having = draft.query.having ?? [];
  const write = (next: typeof having) => onChange(setDraftHaving(draft, next));
  const counts = new Map<string, number>();
  return (
    <div className="mt-1 mb-1.5 flex flex-col gap-1.5" data-slot="having-rules">
      {having.map((rule, index) => {
        const seq = (counts.get(rule.column) ?? 0) + 1;
        counts.set(rule.column, seq);
        return (
          <div
            className="flex items-center gap-1 rounded-md border border-trans-10 p-1.5"
            key={`${rule.column}#${seq}`}
          >
            <Select
              onValueChange={(next) => {
                if (typeof next !== "string" || !next) return;
                write(having.map((item, at) => (at === index ? { ...item, column: next } : item)));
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
              <SelectPopup width="flexible">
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
                write(having.map((item, at) => (at === index ? updated : item)));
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
              <SelectPopup width="flexible">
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
                  write(having.map((item, at) => (at === index ? { ...rule, value } : item)))
                }
                value={rule.value}
              />
            ) : null}
            <RowIconAction
              icon={<MinusIcon />}
              label="删除结果条件"
              onClick={() => write(having.filter((_, at) => at !== index))}
              tip="删除条件"
            />
          </div>
        );
      })}
    </div>
  );
}

// 筛选分区：组织范围、维度筛选与按结果数值筛选（结果条件）。
export function FilterSection({
  catalog,
  draft,
  onChange,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement {
  const query = draft.query;
  const filters = query.filters ?? [];
  const having = query.having ?? [];
  const orgFilter = query.org_filter;
  const orgScope = orgFilter
    ? orgSelectionLabels(orgFilter, catalog.org_directory, () => "未列出的部门").join("、")
    : "";

  const groups = useMemo(
    () =>
      buildDimensionGroups(catalog, (dimId) =>
        filterDimensionCandidateReason(catalog, query, dimId),
      ),
    [catalog, query],
  );
  const extras = useMemo(() => {
    const reason = query.columns.length === 0 ? "请先添加指标" : undefined;
    const items: PickableMember[] = [
      {
        id: ADD_HAVING_PICK_ID,
        kind: "measure",
        title: "按结果数值筛选",
        description: "保留指标结果满足条件的行",
        groupLabel: "结果条件",
        incompatible: Boolean(reason),
        ...(reason ? { incompatibleReason: reason } : {}),
        icon: <SigmaIcon aria-hidden="true" className="size-5 shrink-0 md:size-4" />,
      },
    ];
    return { label: "结果条件", items };
  }, [query.columns.length]);

  const hasContent = Boolean(orgScope) || filters.length > 0 || having.length > 0;

  return (
    <InspectorSection
      icon={<ListFilterIcon />}
      title="筛选"
      trigger={(button) => (
        <MemberPopover
          extras={extras}
          groups={groups}
          onPick={(member) => {
            if (member.id === ADD_HAVING_PICK_ID) {
              const first = query.columns[0];
              if (first) {
                onChange(
                  setDraftHaving(draft, [...having, { column: first.key, op: "gt", value: 0 }]),
                );
              }
              return;
            }
            onChange(addGlobalFilter(draft, { dimension: member.id, op: "one_of", value: [] }));
          }}
          placeholder="搜索筛选维度"
          trigger={button}
        />
      )}
    >
      {hasContent ? (
        <>
          {orgScope ? (
            <InspectorRow
              actions={
                <Button
                  aria-label={`清除组织筛选：${orgScope}`}
                  onClick={() => onChange(clearDraftOrgFilter(draft))}
                  size="icon-sm"
                  variant="tertiary-more-subtle"
                >
                  <MinusIcon />
                </Button>
              }
              icon={<Building2Icon />}
              label={`组织范围：${orgScope}`}
            />
          ) : null}
          {filters.length > 0 ? (
            <FilterEditor
              catalog={catalog}
              filters={filters}
              onChange={(next) => onChange(setGlobalFilters(draft, next))}
            />
          ) : null}
          {having.length > 0 ? (
            <HavingRules catalog={catalog} draft={draft} onChange={onChange} />
          ) : null}
        </>
      ) : undefined}
    </InspectorSection>
  );
}

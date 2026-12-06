import { metricDisplayTitle } from "#/lib/query_history";
import type { CatalogDto } from "@pa/semantic";
import { PlusIcon } from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldLabel,
  Hint,
  Input,
  SwitchField,
} from "#/ui/index";
import { CalcColumnDialog, PercentColumnDialog } from "./DerivedColumnDialogs";
import {
  addCalcColumn,
  addPercentOfTotalColumn,
  defaultCalcTitle,
  type MetricColumn,
  type QueryFilter,
  updateColumn,
  wavesForMetrics,
  type WorkbenchDraft,
} from "./draft";
import { FilterEditor } from "./FilterEditor";
import { buildDimensionGroups, MemberPopover } from "./MemberPicker";
import { TimeBar } from "./TimeBar";

export type ColumnDialogState =
  | { mode: "edit"; columnKey: string }
  | { mode: "create_calc" }
  | { mode: "create_percent" }
  | null;

function MetricColumnDialog({
  column,
  draft,
  catalog,
  onChange,
  onClose,
}: {
  column: MetricColumn;
  draft: WorkbenchDraft;
  catalog: CatalogDto;
  onChange: (next: WorkbenchDraft) => void;
  onClose: () => void;
}): React.ReactElement {
  const defaultTitle = metricDisplayTitle(catalog, column.metric);
  const [title, setTitle] = useState(column.title ?? "");
  const [time, setTime] = useState<MetricColumn["time"]>(column.time);
  const [filters, setFilters] = useState<QueryFilter[]>(column.filters ?? []);

  const metricObj = catalog.measures.find((item) => item.id === column.metric);
  const waves = useMemo(() => wavesForMetrics(catalog, [column.metric]), [catalog, column.metric]);

  const filterDimGroups = useMemo(
    () =>
      buildDimensionGroups(catalog, (dimId) => {
        if (!metricObj) return undefined;
        const incompatible = metricObj.feasibility.incompatible_dimensions.find(
          (item) => item.dimension === dimId,
        );
        if (incompatible) return incompatible.reason;
        if (!metricObj.feasibility.dimensions.includes(dimId)) {
          return `${metricObj.title}不支持按此维度筛选`;
        }
        return undefined;
      }),
    [catalog, metricObj],
  );

  const toggleLocalTime = (enabled: boolean) => {
    if (!enabled) {
      setTime(undefined);
      return;
    }
    if (waves?.length && metricObj && !metricObj.feasibility.calendar) {
      setTime({ kind: "observation", selection: { kind: "latest" } });
    } else {
      setTime({ kind: "month", month: catalog.as_of_month });
    }
  };

  const commit = () => {
    onChange(
      updateColumn(draft, column.key, () => ({
        kind: "metric",
        key: column.key,
        metric: column.metric,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(time ? { time } : {}),
        ...(filters.length > 0 ? { filters } : {}),
      })),
    );
    onClose();
  };

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>编辑列设置 · {defaultTitle}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="col-custom-title">自定义列标题（留空使用指标默认名称）</FieldLabel>
            <Input
              id="col-custom-title"
              maxLength={80}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={defaultTitle}
              value={title}
            />
          </Field>

          <div className="rounded-lg border border-pa-line p-2">
            <SwitchField
              checked={Boolean(time)}
              label="列级独立期间覆盖"
              onCheckedChange={toggleLocalTime}
              tooltip="开启后本列不再跟随底部共享期间，仅按所选单个期间计算。"
            />
            {time ? (
              <div className="px-2 pt-2 pb-1">
                <TimeBar
                  anchor={catalog.as_of_month}
                  catalog={catalog}
                  columnMetricId={column.metric}
                  compact
                  onChange={setTime}
                  query={draft.query}
                  single
                  value={time}
                  waves={waves}
                />
              </div>
            ) : null}
          </div>

          <div className="rounded-lg border border-pa-line p-2">
            <div className="flex items-center justify-between px-2 py-1">
              <span className="font-medium text-pa-ink text-sm">列级局部筛选</span>
              <MemberPopover
                groups={filterDimGroups}
                onPick={(member) =>
                  setFilters((prev) => [...prev, { dimension: member.id, op: "one_of", value: [] }])
                }
                placeholder="搜索列级筛选维度"
                trigger={
                  <Button size="compact" variant="subtle">
                    <PlusIcon aria-hidden="true" className="size-3.5" />
                    添加筛选
                  </Button>
                }
              />
            </div>
            {filters.length > 0 ? (
              <div className="mt-1">
                <FilterEditor catalog={catalog} filters={filters} onChange={setFilters} />
              </div>
            ) : (
              <Hint className="px-2 py-1.5">未设置局部筛选，本列沿用全局筛选条件。</Hint>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="subtle" />}>取消</DialogClose>
          <Button onClick={commit} variant="filled">
            应用列设置
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ColumnEditorDialog({
  state,
  draft,
  catalog,
  onClose,
  onChange,
}: {
  state: ColumnDialogState;
  draft: WorkbenchDraft;
  catalog: CatalogDto;
  onClose: () => void;
  onChange: (next: WorkbenchDraft) => void;
}): React.ReactElement | null {
  if (!state) return null;
  if (state.mode === "create_calc") {
    return (
      <CalcColumnDialog
        catalog={catalog}
        draft={draft}
        onClose={onClose}
        onSave={(payload) => {
          onChange(addCalcColumn(draft, payload, catalog));
          onClose();
        }}
      />
    );
  }
  if (state.mode === "create_percent") {
    return (
      <PercentColumnDialog
        catalog={catalog}
        draft={draft}
        onClose={onClose}
        onSave={(payload) => {
          onChange(
            addPercentOfTotalColumn(
              draft,
              payload.metric,
              payload.overDimension,
              catalog,
              payload.title,
            ),
          );
          onClose();
        }}
      />
    );
  }

  const column = draft.query.columns.find((col) => col.key === state.columnKey);
  if (!column) return null;

  if (column.kind === "calc") {
    return (
      <CalcColumnDialog
        catalog={catalog}
        draft={draft}
        existing={column}
        onClose={onClose}
        onSave={(payload) => {
          onChange(
            updateColumn(draft, column.key, () => ({
              kind: "calc",
              key: column.key,
              title:
                payload.title?.trim() ||
                defaultCalcTitle(
                  payload.op,
                  payload.left,
                  payload.right,
                  draft.query.columns,
                  catalog,
                ),
              expr: { op: payload.op, left: payload.left, right: payload.right },
              format: payload.format,
              ...(payload.decimals !== undefined ? { decimals: payload.decimals } : {}),
            })),
          );
          onClose();
        }}
      />
    );
  }

  if (column.kind === "percent_of_total") {
    return (
      <PercentColumnDialog
        catalog={catalog}
        draft={draft}
        existing={column}
        onClose={onClose}
        onSave={(payload) => {
          onChange(
            updateColumn(draft, column.key, () => ({
              kind: "percent_of_total",
              key: column.key,
              metric: payload.metric,
              over_dimension: payload.overDimension,
              ...(payload.title?.trim() ? { title: payload.title.trim() } : {}),
            })),
          );
          onClose();
        }}
      />
    );
  }

  return (
    <MetricColumnDialog
      catalog={catalog}
      column={column}
      draft={draft}
      onChange={onChange}
      onClose={onClose}
    />
  );
}

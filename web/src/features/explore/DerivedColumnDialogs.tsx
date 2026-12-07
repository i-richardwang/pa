import { columnDisplayTitle, dimensionDisplayTitle, metricDisplayTitle } from "#/lib/query_history";
import { formatLabels } from "@pa/result-view";
import { valueFormat, type CatalogDto, type ValueFormat } from "@pa/semantic";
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
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "#/ui/index";
import {
  CALC_OP_LABELS,
  type CalcColumn,
  type CalcOperand,
  type CalcOperator,
  type QueryColumn,
  defaultCalcFormat,
  defaultCalcTitle,
  type MetricColumn,
  type PercentOfTotalColumn,
  type WorkbenchDraft,
} from "./draft";

const CALC_OPERATORS: readonly CalcOperator[] = ["+", "-", "*", "/", "pct_diff"];
type OperandDraft = { kind: "column" | "literal"; column: string; literal: string };

function operandDraft(operand: CalcOperand): OperandDraft {
  return typeof operand === "string"
    ? { kind: "column", column: operand, literal: "" }
    : { kind: "literal", column: "", literal: String(operand.literal) };
}

function buildOperand(value: OperandDraft, candidates: QueryColumn[]): CalcOperand | null {
  if (value.kind === "column") {
    return candidates.some((column) => column.key === value.column) ? value.column : null;
  }
  const literal = Number(value.literal);
  return value.literal.trim() && Number.isFinite(literal) ? { literal } : null;
}

function CalcOperandField({
  candidates,
  catalog,
  label,
  onChange,
  value,
}: {
  candidates: QueryColumn[];
  catalog: CatalogDto;
  label: string;
  onChange: (next: OperandDraft) => void;
  value: OperandDraft;
}): React.ReactElement {
  const column = candidates.find((candidate) => candidate.key === value.column);
  return (
    <div className="grid grid-cols-2 gap-3">
      <Select
        onValueChange={(kind) => {
          if (kind === "column" || kind === "literal") {
            onChange({ ...value, kind, column: value.column || candidates[0]?.key || "" });
          }
        }}
        value={value.kind}
      >
        <SelectTrigger label={label}>
          <SelectValue>{value.kind === "column" ? "选择列" : "常量数值"}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value="column">选择列</SelectItem>
          <SelectItem value="literal">常量数值</SelectItem>
        </SelectPopup>
      </Select>
      {value.kind === "column" ? (
        <Select
          onValueChange={(key) => typeof key === "string" && onChange({ ...value, column: key })}
          value={value.column}
        >
          <SelectTrigger aria-label={`${label}列`} label="结果列">
            <SelectValue>{column ? columnDisplayTitle(column, catalog) : "选择列"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.key} value={candidate.key}>
                {columnDisplayTitle(candidate, catalog)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : (
        <Field>
          <FieldLabel htmlFor={`calc-literal-${label}`}>数值</FieldLabel>
          <Input
            aria-label={`${label}常量数值`}
            id={`calc-literal-${label}`}
            onChange={(event) => onChange({ ...value, literal: event.target.value })}
            step="any"
            type="number"
            value={value.literal}
          />
        </Field>
      )}
    </div>
  );
}

export function CalcColumnDialog({
  draft,
  catalog,
  existing,
  onSave,
  onClose,
}: {
  draft: WorkbenchDraft;
  catalog: CatalogDto;
  existing?: CalcColumn;
  onSave: (payload: {
    op: CalcOperator;
    left: CalcOperand;
    right: CalcOperand;
    title: string;
    format: ValueFormat;
    decimals?: number;
  }) => void;
  onClose: () => void;
}): React.ReactElement {
  const candidates = draft.query.columns.filter((col) => col.key !== existing?.key);
  const [op, setOp] = useState<CalcOperator>(existing?.expr.op ?? "-");
  const [leftDraft, setLeft] = useState(() =>
    operandDraft(existing?.expr.left ?? candidates[0]?.key ?? ""),
  );
  const [rightDraft, setRight] = useState(() =>
    operandDraft(existing?.expr.right ?? candidates[1]?.key ?? candidates[0]?.key ?? ""),
  );
  const left = buildOperand(leftDraft, candidates);
  const right = buildOperand(rightDraft, candidates);
  const bothConstants = leftDraft.kind === "literal" && rightDraft.kind === "literal";
  const [title, setTitle] = useState<string>(existing?.title ?? "");
  const [format, setFormat] = useState<ValueFormat>(existing?.format ?? defaultCalcFormat(op));
  const [decimalsText, setDecimalsText] = useState<string>(
    existing?.decimals !== undefined ? String(existing.decimals) : "",
  );

  const canSubmit = left !== null && right !== null && !bothConstants;

  const handleOpChange = (nextOp: CalcOperator) => {
    setOp(nextOp);
    if (!existing) {
      setFormat(defaultCalcFormat(nextOp));
    }
  };

  const submit = () => {
    if (!canSubmit) return;
    const trimmedDecimals = decimalsText.trim();
    const parsedDecimals =
      trimmedDecimals === "" ? undefined : Number.parseInt(trimmedDecimals, 10);
    const validDecimals =
      parsedDecimals !== undefined &&
      Number.isInteger(parsedDecimals) &&
      parsedDecimals >= 0 &&
      parsedDecimals <= 6
        ? parsedDecimals
        : undefined;
    onSave({
      op,
      left,
      right,
      title: title.trim() || defaultCalcTitle(op, left, right, draft.query.columns, catalog),
      format,
      decimals: validDecimals,
    });
  };

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{existing ? "编辑计算列" : "新建计算列"}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3.5">
          <Field>
            <FieldLabel htmlFor="calc-col-title">列名称</FieldLabel>
            <Input
              id="calc-col-title"
              maxLength={80}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={
                left && right
                  ? defaultCalcTitle(op, left, right, draft.query.columns, catalog)
                  : "输入计算列名称"
              }
              value={title}
            />
          </Field>

          <div className="grid grid-cols-1 gap-3">
            <Select
              onValueChange={(next) => {
                const operator = CALC_OPERATORS.find((item) => item === next);
                if (operator) handleOpChange(operator);
              }}
              value={op}
            >
              <SelectTrigger label="运算方式">
                <SelectValue>{CALC_OP_LABELS[op]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {CALC_OPERATORS.map((item) => (
                  <SelectItem key={item} value={item}>
                    {CALC_OP_LABELS[item]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            <CalcOperandField
              candidates={candidates}
              catalog={catalog}
              label="左项"
              onChange={setLeft}
              value={leftDraft}
            />
            <CalcOperandField
              candidates={candidates}
              catalog={catalog}
              label="右项"
              onChange={setRight}
              value={rightDraft}
            />
            {bothConstants ? <Hint>计算列至少引用一个结果列。</Hint> : null}

            <div className="grid grid-cols-2 gap-3">
              <Select
                onValueChange={(next) => {
                  if (typeof next === "string" && next in formatLabels) {
                    setFormat(next as ValueFormat);
                  }
                }}
                value={format}
              >
                <SelectTrigger label="数值格式">
                  <SelectValue>{formatLabels[format]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {valueFormat.options.map((fmt) => (
                    <SelectItem key={fmt} value={fmt}>
                      {formatLabels[fmt]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>

              <Field>
                <FieldLabel htmlFor="calc-col-decimals">小数位（0–6）</FieldLabel>
                <Input
                  id="calc-col-decimals"
                  inputMode="numeric"
                  max={6}
                  min={0}
                  onChange={(event) => setDecimalsText(event.target.value)}
                  placeholder="默认"
                  type="number"
                  value={decimalsText}
                />
              </Field>
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button disabled={!canSubmit} onClick={submit} variant="primary">
            {existing ? "保存修改" : "添加计算列"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function PercentColumnDialog({
  draft,
  catalog,
  existing,
  onSave,
  onClose,
}: {
  draft: WorkbenchDraft;
  catalog: CatalogDto;
  existing?: PercentOfTotalColumn;
  onSave: (payload: { metric: string; overDimension: string; title?: string }) => void;
  onClose: () => void;
}): React.ReactElement {
  const dims = draft.query.dimensions ?? [];
  const eligibleMetrics = useMemo(() => {
    const fromQuery = draft.query.columns
      .filter((col): col is MetricColumn => col.kind === "metric")
      .map((col) => col.metric);
    const unique = [...new Set(fromQuery)];
    return unique
      .map((id) => catalog.measures.find((m) => m.id === id))
      .filter((m): m is CatalogDto["measures"][number] =>
        Boolean(m?.capabilities.percent_of_total),
      );
  }, [catalog.measures, draft.query.columns]);

  const [metric, setMetric] = useState(existing?.metric ?? eligibleMetrics[0]?.id ?? "");
  const [overDimension, setOverDimension] = useState(existing?.over_dimension ?? dims[0] ?? "");
  const [title, setTitle] = useState(existing?.title ?? "");

  const canSubmit = Boolean(metric && overDimension);

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{existing ? "编辑分组占比列" : "添加分组占比列"}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3.5">
          <Field>
            <FieldLabel htmlFor="pct-col-title">列标题（可选）</FieldLabel>
            <Input
              id="pct-col-title"
              maxLength={80}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={metric ? `${metricDisplayTitle(catalog, metric)}占比` : "占比"}
              value={title}
            />
          </Field>

          <Select
            onValueChange={(next) => {
              if (typeof next === "string" && next) setMetric(next);
            }}
            value={metric}
          >
            <SelectTrigger label="基于指标">
              <SelectValue>{metric ? metricDisplayTitle(catalog, metric) : "选择指标"}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {eligibleMetrics.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>

          <Select
            onValueChange={(next) => {
              if (typeof next === "string" && next) setOverDimension(next);
            }}
            value={overDimension}
          >
            <SelectTrigger label="分母维度">
              <SelectValue>
                {overDimension ? dimensionDisplayTitle(catalog, overDimension) : "选择分组维度"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {dims.map((dimId) => (
                <SelectItem key={dimId} value={dimId}>
                  {dimensionDisplayTitle(catalog, dimId)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button
            disabled={!canSubmit}
            onClick={() =>
              canSubmit && onSave({ metric, overDimension, title: title.trim() || undefined })
            }
            variant="primary"
          >
            {existing ? "保存修改" : "添加占比列"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type * as React from "react";
import { useEffect, useState } from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";
import { Dialog, DialogPopup } from "#/ui/primitives/dialog";
import { Field, FieldLabel } from "#/ui/primitives/field";
import { Input } from "#/ui/primitives/input";

const YEAR_MONTH_PATTERN = /^([1-9]\d{3})-(0[1-9]|1[0-2])$/;

type YearMonth = { year: number; month: number };

function parseYearMonth(value: string | undefined): YearMonth | null {
  const match = value?.match(YEAR_MONTH_PATTERN);
  return match ? { year: Number(match[1]), month: Number(match[2]) } : null;
}

function isYearMonth(value: string | undefined): value is string {
  return parseYearMonth(value) !== null;
}

function formatYearMonth({ year, month }: YearMonth): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

const MONTH_LABELS = Array.from({ length: 12 }, (_, index) => `${index + 1}月`);

function MonthCell({
  label,
  selected,
  current,
  onSelect,
}: {
  label: string;
  selected: boolean;
  current: boolean;
  onSelect: () => void;
}): React.ReactElement {
  return (
    <button
      aria-pressed={selected}
      className={cn(
        "pa-focus h-10 w-full cursor-pointer rounded-full border-2 border-transparent text-base transition-colors duration-150",
        "text-secondary hover:bg-trans-5",
        current && "text-highlight",
        selected && "border-highlight-surface bg-highlight-surface text-highlight",
      )}
      onClick={onSelect}
      type="button"
    >
      {label}
    </button>
  );
}

function MonthGrid({
  year,
  onYearChange,
  selected,
  current,
  onSelect,
}: {
  year: number;
  onYearChange: (year: number) => void;
  selected: YearMonth | null;
  current: YearMonth | null;
  onSelect: (month: number) => void;
}): React.ReactElement {
  const arrow =
    "pa-focus grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-primary hover:bg-trans-5 [&_svg]:size-4";
  return (
    <div className="w-[280px]">
      <div className="flex h-11 items-center justify-between">
        <button
          aria-label="上一年"
          className={arrow}
          onClick={() => onYearChange(year - 1)}
          type="button"
        >
          <ChevronLeftIcon />
        </button>
        <span aria-live="polite" className="font-medium text-lg text-primary" role="status">
          {year}年
        </span>
        <button
          aria-label="下一年"
          className={arrow}
          onClick={() => onYearChange(year + 1)}
          type="button"
        >
          <ChevronRightIcon />
        </button>
      </div>
      <div className="grid grid-cols-3">
        {MONTH_LABELS.map((label, index) => (
          <MonthCell
            current={current?.year === year && current.month === index + 1}
            key={label}
            label={label}
            onSelect={() => onSelect(index + 1)}
            selected={selected?.year === year && selected.month === index + 1}
          />
        ))}
      </div>
    </div>
  );
}

function MonthInput({
  label,
  value,
  onValueChange,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
}): React.ReactElement {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = (next: string) => {
    setDraft(next);
    if (isYearMonth(next)) onValueChange(next);
  };
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        aria-invalid={draft.length > 0 && !isYearMonth(draft) ? true : undefined}
        onBlur={() => setDraft(value)}
        onChange={(event) => commit(event.target.value)}
        placeholder="2026-08"
        value={draft}
      />
    </Field>
  );
}

/** Picks one month. `current` marks the month shown by default; an empty value stands for it. */
export function MonthPickerDialog({
  open,
  onOpenChange,
  label,
  value,
  onValueChange,
  current,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  current?: string;
}): React.ReactElement {
  const selected = parseYearMonth(value);
  const defaultMonth = parseYearMonth(current);
  const shownYear = (selected ?? defaultMonth)?.year ?? new Date().getFullYear();
  const [year, setYear] = useState(shownYear);
  useEffect(() => {
    if (open) setYear(shownYear);
  }, [open, shownYear]);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup aria-label={label} className="max-w-[640px] p-4" showCloseButton={false}>
        <div className="mb-8">
          <MonthInput label={label} onValueChange={onValueChange} value={value} />
        </div>
        <div className="flex justify-center">
          <MonthGrid
            current={defaultMonth}
            onSelect={(month) => {
              onValueChange(formatYearMonth({ year, month }));
              onOpenChange(false);
            }}
            onYearChange={setYear}
            selected={selected}
            year={year}
          />
        </div>
        {value ? (
          <div className="mt-4 flex justify-center">
            <Button
              onClick={() => {
                onValueChange("");
                onOpenChange(false);
              }}
              size="xs"
              variant="tertiary"
            >
              恢复默认时点
            </Button>
          </div>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

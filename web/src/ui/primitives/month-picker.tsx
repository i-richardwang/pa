import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";

const YEAR_MONTH_PATTERN = /^([1-9]\d{3})-(0[1-9]|1[0-2])$/;

type YearMonth = { year: number; month: number };

function parseYearMonth(value: string | undefined): YearMonth | null {
  const match = value?.match(YEAR_MONTH_PATTERN);
  return match ? { year: Number(match[1]), month: Number(match[2]) } : null;
}

function formatYearMonth({ year, month }: YearMonth): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

const isAfter = (a: YearMonth, b: YearMonth | null): boolean =>
  b !== null && (a.year > b.year || (a.year === b.year && a.month > b.month));

const MONTH_LABELS = Array.from({ length: 12 }, (_, index) => `${index + 1}月`);

function MonthCell({
  label,
  selected,
  current,
  disabled,
  onSelect,
}: {
  label: string;
  selected: boolean;
  current: boolean;
  disabled: boolean;
  onSelect: () => void;
}): React.ReactElement {
  return (
    <button
      aria-pressed={selected}
      className={cn(
        "pa-focus h-11 w-full cursor-pointer rounded-lg text-sm transition-colors duration-150 disabled:pointer-events-none disabled:text-disabled md:h-9",
        selected
          ? "bg-blue-weaker font-medium text-blue-strong"
          : cn("hover:bg-trans-5", current ? "font-medium text-blue-strong" : "text-primary"),
      )}
      disabled={disabled}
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
  latest,
  onSelect,
}: {
  year: number;
  onYearChange: (year: number) => void;
  selected: YearMonth | null;
  latest: YearMonth | null;
  onSelect: (month: number) => void;
}): React.ReactElement {
  const arrow =
    "pa-focus grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg text-secondary hover:bg-trans-5 hover:text-primary disabled:pointer-events-none disabled:text-disabled md:size-8 [&_svg]:size-4";
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <button
          aria-label="上一年"
          className={arrow}
          onClick={() => onYearChange(year - 1)}
          type="button"
        >
          <ChevronLeftIcon />
        </button>
        <span
          aria-live="polite"
          className="font-medium text-primary text-sm tabular-nums"
          role="status"
        >
          {year}年
        </span>
        <button
          aria-label="下一年"
          className={arrow}
          disabled={isAfter({ year: year + 1, month: 1 }, latest)}
          onClick={() => onYearChange(year + 1)}
          type="button"
        >
          <ChevronRightIcon />
        </button>
      </div>
      <div className="grid grid-cols-3 gap-0.5">
        {MONTH_LABELS.map((label, index) => (
          <MonthCell
            current={latest?.year === year && latest.month === index + 1}
            disabled={isAfter({ year, month: index + 1 }, latest)}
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

/** Picks one month up to `latest`, which has the newest data and stands while none is picked. */
export function MonthPicker({
  value,
  onValueChange,
  latest,
}: {
  /** Empty while the latest month stands. */
  value: string;
  onValueChange: (value: string) => void;
  latest?: string;
}): React.ReactElement {
  const selected = parseYearMonth(value);
  const newest = parseYearMonth(latest);
  const [year, setYear] = useState(() => (selected ?? newest)?.year ?? new Date().getFullYear());
  return (
    <div>
      <MonthGrid
        latest={newest}
        onSelect={(month) => onValueChange(formatYearMonth({ year, month }))}
        onYearChange={setYear}
        selected={selected}
        year={year}
      />
      {value ? (
        <Button
          className="mt-1 w-full"
          onClick={() => onValueChange("")}
          size="xs"
          variant="tertiary-subtle"
        >
          恢复默认时点
        </Button>
      ) : null}
    </div>
  );
}

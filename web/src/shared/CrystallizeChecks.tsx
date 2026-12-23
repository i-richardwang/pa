import { type ReactElement, useState } from "react";
import { Button, CheckboxField, Hint, Input, SheetSection } from "#/ui/index";
import {
  type AssertionDraft,
  type CheckedValues,
  type FailedChecks,
  isNumber,
} from "./crystallize";

const FIRST_SHOWN = 5;

/** The numbers publishing has to reproduce: ticked ones can be corrected to what they should be. */
export function CrystallizeChecks({
  cells,
  labels,
  checked,
  failed,
  onChecked,
}: {
  cells: readonly AssertionDraft[];
  labels: readonly string[];
  checked: CheckedValues;
  /** What the last attempt found instead; a corrected number is no longer marked. */
  failed: FailedChecks;
  onChecked: (checked: CheckedValues) => void;
}): ReactElement {
  const [all, setAll] = useState(false);
  const rest = cells.length - FIRST_SHOWN;
  return (
    <SheetSection title="校验用例">
      <Hint className="-mt-2">至少选一个你确认正确的数值，全部对上才会发布。</Hint>
      <ul className="flex flex-col">
        {(all ? cells : cells.slice(0, FIRST_SHOWN)).map((cell, i) => {
          const expected = checked[i];
          const failure =
            expected !== undefined && Number(expected) === failed[i]?.expected ? failed[i] : null;
          return (
            <li
              className="flex h-9 items-center justify-between gap-3 text-xs"
              key={cell.id + JSON.stringify(cell.row_where)}
            >
              <CheckboxField
                checked={expected !== undefined}
                className="min-w-0 [&>label]:truncate"
                label={labels[i]}
                onCheckedChange={(on) => {
                  const { [i]: _, ...others } = checked;
                  onChecked(on ? { ...others, [i]: String(cell.expect) } : others);
                }}
              />
              {expected === undefined ? (
                <span
                  className="shrink-0 pr-2 text-secondary tabular-nums"
                  title={String(cell.expect)}
                >
                  {Number(cell.expect.toPrecision(6))}
                </span>
              ) : (
                <span className="flex shrink-0 items-center gap-2">
                  {failure ? <span className="text-negative">{failure.found}</span> : null}
                  <Input
                    aria-invalid={failure || !isNumber(expected) ? true : undefined}
                    aria-label={`${labels[i]}的正确数值`}
                    className="w-28 tabular-nums sm:w-44 [&_input]:text-right"
                    inputMode="decimal"
                    onChange={(event) => onChecked({ ...checked, [i]: event.target.value })}
                    size="sm"
                    value={expected}
                  />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {rest > 0 && !all ? (
        <Button
          className="-ml-3 self-start md:-ml-2.5"
          onClick={() => setAll(true)}
          size="xs"
          type="button"
          variant="tertiary-subtle"
        >
          显示另外 {rest} 个
        </Button>
      ) : null}
    </SheetSection>
  );
}

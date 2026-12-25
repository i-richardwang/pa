import { unitLabel } from "@pa/kernel/protocol";
import { paramPlaceholder } from "@pa/result-view";
import { PlusIcon, XIcon } from "lucide-react";
import { type ReactElement, useId } from "react";
import {
  Button,
  CheckboxField,
  Field,
  FieldLabel,
  Hint,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SheetSection,
} from "#/ui/index";
import {
  attestedText,
  type CheckDraft,
  type CheckFrame,
  groupText,
  MAX_CHECKS,
  sourceUnit,
  typedGroup,
  typedValue,
} from "./certify";

type Row = CheckDraft["row"];
type Group = { label: string; row: Row };

const OVERALL = "overall";
const CUSTOM = "custom";
const sameRow = (a: Row, b: Row) => JSON.stringify(a) === JSON.stringify(b);

interface ChecksFrame extends CheckFrame {
  /** Extra groupable dimensions the metric allows adding beyond its fixed axes. */
  selectable: readonly Pick<CheckFrame["dimensions"][number], "key" | "title">[];
  /** Keys required to identify a row, even without optional groups. */
  fixed: readonly string[];
  /** The groups of the card at hand, offered as they stand there. */
  groups: readonly Group[];
  /** The columns the metric is grouped by unless told otherwise. */
  grouping: readonly string[];
}

/**
 * Figures an administrator knows from elsewhere. Nothing is filled in for them: a value taken from
 * the metric itself would only prove that it agrees with itself.
 */
export function CertifyChecks({
  drafts,
  blank,
  refused,
  frame,
  onDrafts,
}: {
  drafts: readonly CheckDraft[];
  /** What a figure starts out as. */
  blank: Omit<CheckDraft, "key">;
  /** Positions of the drafts that the data, as it is now, does not bear out. */
  refused: readonly number[];
  frame: ChecksFrame;
  onDrafts: (drafts: readonly CheckDraft[]) => void;
}): ReactElement {
  return (
    <SheetSection title="外部核对（可选）">
      <Hint className="-mt-2">
        手上有其他来源已核实的数值时可以填在这里，须与计算结果一致才能发布。
      </Hint>
      {drafts.length > 0 ? (
        <ol className="flex flex-col gap-3">
          {drafts.map((draft, at) => (
            <Check
              draft={draft}
              frame={frame}
              key={draft.key}
              name={`第 ${at + 1} 项核对`}
              onChange={(next) => onDrafts(drafts.map((d) => (d === draft ? next : d)))}
              onRemove={() => onDrafts(drafts.filter((d) => d !== draft))}
              refused={refused.includes(at)}
            />
          ))}
        </ol>
      ) : null}
      {drafts.length < MAX_CHECKS ? (
        <Button
          className="-ml-3 self-start md:-ml-2.5"
          onClick={() => onDrafts([...drafts, { ...blank, key: (drafts.at(-1)?.key ?? 0) + 1 }])}
          size="xs"
          type="button"
          variant="tertiary"
        >
          <PlusIcon aria-hidden="true" />
          添加核对数值
        </Button>
      ) : null}
    </SheetSection>
  );
}

function Check({
  draft,
  frame,
  name,
  refused,
  onChange,
  onRemove,
}: {
  draft: CheckDraft;
  frame: ChecksFrame;
  name: string;
  refused: boolean;
  onChange: (draft: CheckDraft) => void;
  onRemove: () => void;
}): ReactElement {
  const fieldId = useId();
  const { measures, dimensions, selectable, fixed, groups, grouping, params } = frame;
  const fixedSet = new Set(fixed);
  const options = measures.map((measure) => {
    const unit = unitLabel(measure);
    return { value: measure.key, label: unit ? `${measure.title}（${unit}）` : measure.title };
  });
  const selected = measures.find(({ key }) => key === draft.column);
  const unit = selected && sourceUnit(selected, draft.scale);
  const scales =
    typeof unit === "object"
      ? (["", "万", "亿"] as const).map((value) => ({ value, label: value + unit.symbol }))
      : [];
  const known = typedValue(draft.value, unit, draft.rounded);
  const reading = selected && known && attestedText(known, selected);
  const whole =
    (known?.decimals === 0 || known?.decimals === "units") &&
    !(typeof unit === "object" && unit.scale);
  const patch = (changed: Partial<CheckDraft>) => onChange({ ...draft, ...changed });
  const titleOf = (column: string) => dimensions.find(({ key }) => key === column)?.title ?? column;
  const free = selectable.filter(({ key }) => !draft.row.some(({ column }) => column === key));
  const picked = groups.findIndex(({ row }) => sameRow(row, draft.row));
  const written = fixed.length
    ? [...fixed, ...grouping]
    : grouping.length > 0
      ? grouping
      : selectable.slice(0, 1).map(({ key }) => key);
  const whom = [
    ...(fixed.length === 0 ? [{ value: OVERALL, label: "整体" }] : []),
    ...groups.map(({ label }, at) => ({ value: String(at), label })),
    ...(written.length > 0 ? [{ value: CUSTOM, label: "自己填写分组" }] : []),
  ];
  function pick(value: string | null): void {
    if (value === OVERALL) patch({ row: [] });
    else if (value === CUSTOM) patch({ row: written.map((column) => ({ column, value: "" })) });
    else patch({ row: groups[Number(value)]?.row ?? [] });
  }
  return (
    <li
      aria-label={name}
      className="flex flex-col gap-2.5 rounded-lg bg-trans-2 p-3"
      data-certify-check=""
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-secondary text-xs">{name}</span>
        <Button
          aria-label={`移除${name}`}
          className="-my-1 -mr-1 text-secondary"
          onClick={onRemove}
          size="icon-xs"
          type="button"
          variant="tertiary"
        >
          <XIcon aria-hidden="true" className="size-3" />
        </Button>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <Select
          items={options}
          onValueChange={(column) =>
            column &&
            column !== draft.column &&
            patch({ column, scale: undefined, value: "", rounded: false })
          }
          value={draft.column}
        >
          <SelectTrigger label="数值">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {options.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Field>
          <FieldLabel htmlFor={`${fieldId}-clock`}>时点</FieldLabel>
          <Input
            autoComplete="off"
            id={`${fieldId}-clock`}
            onChange={(event) => patch({ clock: event.target.value })}
            placeholder="如 2026-11"
            value={draft.clock}
          />
        </Field>
        <Select
          items={whom}
          onValueChange={pick}
          value={draft.row.length === 0 ? OVERALL : picked < 0 ? CUSTOM : String(picked)}
        >
          <SelectTrigger label="核对对象">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {whom.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <div className="flex min-w-0 gap-1">
          <Field className="min-w-0">
            <FieldLabel htmlFor={`${fieldId}-value`}>
              {unit === "percent" ? "已核实的值（%）" : "已核实的值"}
            </FieldLabel>
            <Input
              aria-describedby={reading ? `${fieldId}-reading` : undefined}
              aria-invalid={refused ? true : undefined}
              autoComplete="off"
              id={`${fieldId}-value`}
              onChange={(event) => patch({ value: event.target.value, rounded: false })}
              placeholder={unit === "percent" ? "如 3.2 或 3.2%" : "如 2246"}
              value={draft.value}
            />
          </Field>
          {typeof unit === "object" && (
            <Select<NonNullable<CheckDraft["scale"]>>
              items={scales}
              onValueChange={(scale) => scale !== null && patch({ scale, rounded: false })}
              value={unit.scale ?? ""}
            >
              <SelectTrigger className="w-auto max-w-1/2 shrink-0" label="来源单位">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {scales.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
        </div>
        {reading && (
          <div className="col-span-full flex flex-wrap items-center justify-between gap-2">
            <Hint id={`${fieldId}-reading`}>
              按 {reading.text}
              {typeof unit === "object" ? ` ${unit.symbol}` : ""} 核对，{reading.precision}
            </Hint>
            {whole && (
              <CheckboxField
                checked={draft.rounded ?? false}
                className="text-xs"
                label="来源已四舍五入到个位"
                onCheckedChange={(rounded) => patch({ rounded })}
              />
            )}
          </div>
        )}
        {params.map((def) =>
          def.type === "dimensions" ? null : (
            <Field key={def.name}>
              <FieldLabel htmlFor={`${fieldId}-param-${def.name}`}>{def.title}</FieldLabel>
              <Input
                autoComplete="off"
                id={`${fieldId}-param-${def.name}`}
                onChange={(event) =>
                  patch({ params: { ...draft.params, [def.name]: event.target.value } })
                }
                placeholder={paramPlaceholder(def)}
                value={draft.params[def.name] ?? ""}
              />
            </Field>
          ),
        )}
      </div>
      {draft.row.length > 0 && picked < 0 ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {draft.row.map(({ column, value }) => (
            <div className="flex items-center gap-1" key={column}>
              <Field>
                <FieldLabel htmlFor={`${fieldId}-row-${column}`}>{titleOf(column)}</FieldLabel>
                <Input
                  autoComplete="off"
                  id={`${fieldId}-row-${column}`}
                  onChange={(event) => {
                    const typed = typedGroup(event.target.value);
                    patch({
                      row: draft.row.map((group) =>
                        group.column === column ? { column, value: typed } : group,
                      ),
                    });
                  }}
                  placeholder="分组的取值"
                  value={groupText(value)}
                />
              </Field>
              {!fixedSet.has(column) ? (
                <Button
                  aria-label={`不按${titleOf(column)}分组`}
                  className="shrink-0 text-secondary"
                  onClick={() =>
                    patch({ row: draft.row.filter((group) => group.column !== column) })
                  }
                  size="icon-xs"
                  type="button"
                  variant="tertiary"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </Button>
              ) : null}
            </div>
          ))}
          {free.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    className="-ml-3 self-center justify-self-start md:-ml-2.5"
                    size="xs"
                    type="button"
                    variant="tertiary-subtle"
                  />
                }
              >
                <PlusIcon aria-hidden="true" />
                再加一个分组
              </MenuTrigger>
              <MenuPopup align="start">
                {free.map(({ key, title }) => (
                  <MenuItem
                    key={key}
                    onClick={() => patch({ row: [...draft.row, { column: key, value: "" }] })}
                  >
                    {title}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

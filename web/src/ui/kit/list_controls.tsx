import type * as React from "react";
import { createContext, useContext } from "react";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { CategorySelect } from "#/ui/primitives/category_select";
import { SearchInput } from "./search_input";

export const ListSearchTarget = createContext<React.RefObject<HTMLInputElement | null> | null>(
  null,
);
const InToolGroup = createContext(false);

/** Filters and actions share a row until the pane needs the search on its own line. */
export function ListControlBar({
  left,
  right,
}: {
  left?: React.ReactNode;
  right?: React.ReactNode;
}): React.ReactElement | null {
  if (!left && !right) return null;
  return (
    <nav
      className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 @max-2xl/page:justify-start @max-sm/page:gap-x-1"
      data-slot="list-control-bar"
    >
      {left ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 @max-2xl/page:contents">
          {left}
        </div>
      ) : null}
      {right ? (
        <div className="ml-auto flex min-w-0 items-center gap-2 @max-2xl/page:contents @max-2xl/page:[&>:not([data-slot=list-search])]:ml-auto">
          {right}
        </div>
      ) : null}
    </nav>
  );
}

export function ListToolGroup({
  label,
  variant,
  children,
  ref,
}: {
  label: string;
  variant: "quiet" | "framed";
  children: React.ReactNode;
  /** A popup can align to the whole group, including the rim around its trigger. */
  ref?: React.Ref<HTMLFieldSetElement>;
}) {
  return (
    <fieldset ref={ref} aria-label={label} data-slot="list-tool-group" data-variant={variant}>
      <InToolGroup value>{children}</InToolGroup>
    </fieldset>
  );
}

export function ListControlCategory<T extends string>({
  value,
  onValueChange,
  options,
  icon,
  iconOnly,
  active,
  ref,
  "aria-label": ariaLabel = "分类",
}: {
  icon?: React.ReactNode;
  iconOnly?: boolean;
  active?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  "aria-label"?: string;
}): React.ReactElement {
  const grouped = useContext(InToolGroup);
  const select = (
    <CategorySelect<T>
      ref={ref}
      label={ariaLabel}
      options={options}
      value={value}
      onValueChange={onValueChange}
      // The key is inset by 3px. Measure the 8px popup gap from the group's outer edge.
      sideOffset={grouped ? 11 : 5}
    />
  );
  if (!icon) return select;
  return (
    <span
      data-slot="category-key"
      data-icon-only={iconOnly || undefined}
      data-active={active || undefined}
      title={
        iconOnly
          ? `${ariaLabel} · ${options.find((item) => item.value === value)?.label ?? ""}`
          : undefined
      }
    >
      {select}
      <span aria-hidden="true">{icon}</span>
    </span>
  );
}

/** When the empty result disappears its button disappears too. Keep the next keystroke
 * in this list's own search, even when a second list is open beside it. */
export function ListReset({
  searched,
  filtered,
  onReset,
}: {
  searched: boolean;
  filtered?: boolean;
  onReset: () => void;
}): React.ReactElement | null {
  const search = useContext(ListSearchTarget);
  if (!searched && !filtered) return null;
  return (
    <Magpie.Button
      variant="secondary"
      onClick={() => {
        search?.current?.focus({ preventScroll: true });
        onReset();
      }}
    >
      {searched ? (filtered ? "清除搜索和筛选" : "清空搜索") : "清除筛选"}
    </Magpie.Button>
  );
}

export function ListCount({
  shown,
  total,
  unit = "项",
}: {
  shown: number;
  total?: number;
  unit?: string;
}) {
  return (
    <span
      aria-live="polite"
      className="px-1.5 text-secondary text-caption tabular-nums whitespace-nowrap"
    >
      {total !== undefined && shown !== total ? `${shown} / ${total}` : shown} {unit}
    </span>
  );
}

export function ListControlSearch({
  inputRef,
  searching,
  value,
  onValueChange,
  placeholder = "搜索",
  "aria-label": ariaLabel = "搜索",
}: {
  value: string;
  onValueChange: (value: string) => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  searching?: boolean;
  placeholder?: string;
  "aria-label"?: string;
}): React.ReactElement {
  const search = useContext(ListSearchTarget);
  return (
    <div
      data-slot="list-search"
      className="w-[236px] max-w-full @max-2xl/page:order-first @max-2xl/page:basis-full"
    >
      <SearchInput
        ref={(node) => {
          if (search) search.current = node;
          if (inputRef) inputRef.current = node;
        }}
        searching={searching}
        aria-label={ariaLabel}
        value={value}
        placeholder={placeholder}
        onValueChange={onValueChange}
      />
    </div>
  );
}

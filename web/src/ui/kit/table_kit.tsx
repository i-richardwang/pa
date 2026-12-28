import { ChevronDownIcon, ChevronUpIcon, EllipsisIcon } from "lucide-react";
import * as React from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { isComposingKey } from "#/ui/primitives/index";
import { FOCUS_RING } from "#/ui/primitives/button";
import { TableHead } from "#/ui/primitives/table";

const ROW_MENU_REVEAL = {
  row: "opacity-0 group-hover/row:opacity-100",
  group: "opacity-0 group-hover:opacity-100",
  always: "",
} as const;

/** 菜单随哪个悬停容器显现：表格行、无名 `group` 容器，或常显。 */
export type RowMenuReveal = keyof typeof ROW_MENU_REVEAL;

// 行操作菜单在所属容器悬停、键盘聚焦或菜单展开时显示；粗指针设备上常显。
export function RowMenu({
  label = "更多操作",
  reveal = "row",
  className,
  children,
}: {
  label?: string;
  reveal?: RowMenuReveal;
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  // Base UI opens on the frame after mousedown. Escape may cancel that same press.
  const press = React.useRef<{ event: MouseEvent; cancelled: boolean } | null>(null);
  return (
    <div
      className={cn(
        "flex justify-end focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100 @max-xl/page:opacity-100",
        ROW_MENU_REVEAL[reveal],
        className,
      )}
      data-reveal={reveal}
      data-slot="row-menu"
    >
      <Magpie.Menu
        align="end"
        open={open}
        onOpenChange={(next, details) => {
          const pending = press.current;
          press.current = null;
          if (next && pending?.cancelled && pending.event === details.event) {
            details.cancel();
            return;
          }
          setOpen(next);
        }}
        trigger={
          <Magpie.IconButton
            label={label}
            icon={<EllipsisIcon />}
            side="bottom"
            onMouseDownCapture={(event) => {
              if (!open && event.button === 0)
                press.current = { event: event.nativeEvent, cancelled: false };
            }}
            onKeyDownCapture={(event) => {
              if ((!open && !press.current) || event.key !== "Escape" || isComposingKey(event))
                return;
              if (press.current) press.current.cancelled = true;
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }}
          />
        }
      >
        {children}
      </Magpie.Menu>
    </div>
  );
}

type SortDir = "asc" | "desc";
export type SortState<K extends string> = { key: K; dir: SortDir } | null;

export function SortableHead<K extends string>({
  label,
  k,
  sort,
  onToggle,
  className,
}: {
  label: string;
  k: K;
  sort: SortState<K>;
  onToggle: (key: K) => void;
  className?: string;
}): React.ReactElement {
  const active = sort?.key === k;
  return (
    <TableHead
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
      className={cn("group/head pr-1", className)}
    >
      <button
        className={cn(
          "flex w-full cursor-pointer items-center px-0 py-1 gap-0.5 text-left",
          FOCUS_RING,
        )}
        onClick={() => onToggle(k)}
        type="button"
      >
        <span className="truncate group-hover/head:text-primary">{label}</span>
        <span aria-hidden="true" className="flex size-3 shrink-0 items-center">
          {active ? (
            sort.dir === "desc" ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronUpIcon className="size-3" />
            )
          ) : (
            <ChevronUpIcon className="size-3 opacity-0 group-hover/head:opacity-60 group-focus-within/head:opacity-60" />
          )}
        </span>
      </button>
    </TableHead>
  );
}

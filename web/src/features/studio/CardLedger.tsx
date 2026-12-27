import { clockSummary } from "@pa/result-view";
import { CheckIcon, SquareChartGanttIcon } from "lucide-react";
import type { ReactElement } from "react";
import { HeaderTextAction, Menu, MenuItem, MenuPopup, MenuTrigger, PopupSection } from "#/ui/index";
import type { LedgerItem } from "./studio_model";

interface LedgerProps {
  items: readonly LedgerItem[];
  onOpen: (runId: string) => void;
}

function LedgerGroup({
  label,
  items,
  current,
  onOpen,
}: LedgerProps & { label: string; current?: string }): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <PopupSection label={label}>
      {items.map(({ run_id, base_run_id, title, point }) => (
        <MenuItem
          aria-current={run_id === current || undefined}
          key={run_id}
          onClick={() => onOpen(base_run_id ?? run_id)}
        >
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-caption" title={title}>
              {title}
            </span>
            {run_id === current ? <CheckIcon aria-hidden="true" /> : null}
            {point ? (
              <span className="shrink-0 text-micro text-ink-2 tabular-nums">
                {clockSummary({ kind: "point", at: point }, [])}
              </span>
            ) : null}
          </span>
        </MenuItem>
      ))}
    </PopupSection>
  );
}

function LedgerPopup({
  items,
  align,
  ...group
}: LedgerProps & { current?: string; align: "start" | "end" }): ReactElement {
  return (
    <MenuPopup align={align} aria-label="用到的卡片" width="large">
      <LedgerGroup {...group} items={items.filter((i) => i.shown)} label="对话引用" />
      <LedgerGroup {...group} items={items.filter((i) => !i.shown)} label="手动打开" />
    </MenuPopup>
  );
}

/** The same collection beside the conversation and the history of the open card. */
export function LedgerMenu({
  items,
  onOpen,
  current,
}: LedgerProps & { current?: Pick<LedgerItem, "run_id" | "title"> }): ReactElement {
  return (
    <Menu>
      <MenuTrigger
        render={
          <HeaderTextAction
            icon={<SquareChartGanttIcon />}
            aria-label={
              current ? `切换卡片，当前为${current.title}` : `用到的卡片（${items.length}）`
            }
            title={current ? "切换卡片" : "用到的卡片"}
            className="@max-lg/page:px-2"
            variant="ghost"
          />
        }
      >
        <span className="tabular-nums">
          <span className="@max-xl/page:hidden">{current ? "切换卡片 " : "卡片 "}</span>
          {items.length}
        </span>
      </MenuTrigger>
      <LedgerPopup
        align={current ? "start" : "end"}
        current={current?.run_id}
        items={items}
        onOpen={onOpen}
      />
    </Menu>
  );
}

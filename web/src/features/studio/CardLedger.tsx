import { clockSummary } from "@pa/result-view";
import { CheckIcon, ChevronDownIcon, SquareChartGanttIcon } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "#/lib/cn";
import { EVIDENCE_MARK } from "#/shared/agent/EvidenceBadge";
import { Button, Menu, MenuItem, MenuPopup, MenuTrigger, PopupSection } from "#/ui/index";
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
      {items.map(({ run_id, base_run_id, title, evidence_id, point }) => (
        <MenuItem
          aria-current={run_id === current || undefined}
          key={run_id}
          onClick={() => onOpen(base_run_id ?? run_id)}
        >
          <span className="min-w-0 flex-1 truncate text-xs">{title}</span>
          {run_id === current ? <CheckIcon aria-hidden="true" /> : null}
          {evidence_id ? (
            <span className={EVIDENCE_MARK}>{evidence_id}</span>
          ) : point ? (
            <span className="shrink-0 text-2xs text-tertiary tabular-nums">
              {clockSummary({ kind: "point", at: point }, [])}
            </span>
          ) : null}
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
      <LedgerGroup {...group} items={items.filter((i) => i.evidence_id)} label="对话引用" />
      <LedgerGroup {...group} items={items.filter((i) => !i.evidence_id)} label="手动打开" />
    </MenuPopup>
  );
}

/** Every card of the workspace, for a reader in the conversation. */
export function LedgerMenu({ items, onOpen }: LedgerProps): ReactElement {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={`用到的卡片（${items.length}）`}
            title="用到的卡片"
            variant="tertiary"
          />
        }
      >
        <SquareChartGanttIcon aria-hidden="true" />
        <span className="tabular-nums">
          <span className="max-md:hidden">卡片 </span>
          {items.length}
        </span>
      </MenuTrigger>
      <LedgerPopup align="end" items={items} onOpen={onOpen} />
    </Menu>
  );
}

/** The card on screen by name, and the other cards of the workspace to go to from it. */
export function CardSwitcher({
  title,
  current,
  ...ledger
}: LedgerProps & { title: string; current: string }): ReactElement {
  const name = "truncate font-medium text-sm";
  if (ledger.items.length < 2) return <span className={cn(name, "px-2")}>{title}</span>;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            className="min-w-0 max-w-full rounded-lg px-2 md:px-2"
            title="切换卡片"
            variant="tertiary"
          />
        }
      >
        <span className={name}>{title}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3.5 text-tertiary" />
      </MenuTrigger>
      <LedgerPopup align="start" current={current} {...ledger} />
    </Menu>
  );
}

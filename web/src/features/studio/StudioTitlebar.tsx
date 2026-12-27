import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  ArrowLeftIcon,
  LayoutDashboardIcon,
  LibraryIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { HeaderTextAction, MenuItem, RowMenu } from "#/ui/index";
import { LedgerMenu } from "./CardLedger";
import type { LedgerItem } from "./studio_model";

/** An action of the title bar: named where there is room, an icon on a phone. */
function BarAction({
  label,
  compact = true,
  icon,
  onClick,
}: {
  label: string;
  compact?: boolean;
  icon: ReactNode;
  onClick: () => void;
}): ReactElement {
  return (
    <HeaderTextAction
      icon={icon}
      compact={compact}
      aria-label={label}
      title={label}
      onClick={onClick}
      variant="ghost"
    >
      {label}
    </HeaderTextAction>
  );
}

/** Title of the page while a card has the canvas: the way back, and the card among the others. */
export function CardTitle({
  card,
  ledger,
  backLabel,
  onLeave,
  onOpenRun,
}: {
  /** Absent while the card is on its way. */
  card: CrystalBoxPayload | undefined;
  ledger: readonly LedgerItem[];
  backLabel: string;
  onLeave: () => void;
  onOpenRun: (runId: string) => void;
}): ReactElement {
  const compact = ledger.length > 1;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      <HeaderTextAction
        icon={<ArrowLeftIcon />}
        compact={compact}
        aria-label={backLabel}
        className="-ml-2"
        onClick={onLeave}
        title={backLabel}
        variant="ghost"
      >
        {backLabel}
      </HeaderTextAction>
      {card ? <h1 className="sr-only">{card.title}</h1> : null}
      {card && ledger.length > 1 ? (
        <LedgerMenu current={card} items={ledger} onOpen={onOpenRun} />
      ) : null}
    </div>
  );
}

/** What the page offers beside its title; each action is there only while it can do something. */
export function StudioActions({
  ledger,
  onOpenRun,
  onCatalog,
  onNewSession,
  onSaveAsBoard,
  onDeleteSession,
}: {
  /** Cards to go to; none while one of them is on screen, whose title already leads to them. */
  ledger: readonly LedgerItem[];
  onOpenRun: (runId: string) => void;
  onCatalog: () => void;
  onNewSession: (() => void) | undefined;
  onSaveAsBoard: (() => void) | undefined;
  onDeleteSession: (() => void) | undefined;
}): ReactElement {
  const hasMenu = onSaveAsBoard !== undefined || onDeleteSession !== undefined;
  return (
    <>
      {ledger.length > 0 ? <LedgerMenu items={ledger} onOpen={onOpenRun} /> : null}
      <BarAction
        compact={hasMenu || ledger.length > 0 || !!onNewSession}
        icon={<LibraryIcon aria-hidden="true" />}
        label="指标目录"
        onClick={onCatalog}
      />
      {onNewSession ? (
        <BarAction
          icon={<SquarePenIcon aria-hidden="true" />}
          label="新对话"
          onClick={onNewSession}
        />
      ) : null}
      {hasMenu ? (
        <RowMenu label="对话操作" reveal="always">
          {onSaveAsBoard ? (
            <MenuItem onClick={onSaveAsBoard} icon={<LayoutDashboardIcon />}>
              存为看板
            </MenuItem>
          ) : null}
          {onDeleteSession ? (
            <MenuItem variant="danger" onClick={onDeleteSession} icon={<Trash2Icon />}>
              删除对话
            </MenuItem>
          ) : null}
        </RowMenu>
      ) : null}
    </>
  );
}

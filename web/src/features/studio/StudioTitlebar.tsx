import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ResolvedPins } from "@pa/server/console-protocol";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LayoutDashboardIcon,
  LibraryIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button, MenuItem, RowMenu } from "#/ui/index";
import { LedgerMenu } from "./CardLedger";
import { PinsLine } from "./PinsLine";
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
    <Button
      aria-label={label}
      className={compact ? "@max-2xl/page:w-8 @max-2xl/page:px-0" : undefined}
      onClick={onClick}
      title={label}
      variant="tertiary"
    >
      {icon}
      <span className={compact ? "@max-2xl/page:hidden" : undefined}>{label}</span>
    </Button>
  );
}

/** Title of the page while a card has the canvas: the way back, and the card among the others. */
export function CardTitle({
  card,
  pins,
  ledger,
  backLabel,
  onLeave,
  onBack,
  onForward,
  onOpenRun,
}: {
  /** Absent while the card is on its way. */
  card: CrystalBoxPayload | undefined;
  pins: ResolvedPins | null;
  ledger: readonly LedgerItem[];
  backLabel: string;
  onLeave: () => void;
  /** Absent where there is no earlier card, or no later one. */
  onBack: (() => void) | undefined;
  onForward: (() => void) | undefined;
  onOpenRun: (runId: string) => void;
}): ReactElement {
  const compact = ledger.length > 1 || Boolean(onBack || onForward || pins);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      <Button
        aria-label={backLabel}
        className={compact ? "-ml-2 @max-lg/page:w-8 @max-lg/page:px-0" : "-ml-2"}
        onClick={onLeave}
        title={backLabel}
        variant="tertiary-subtle"
      >
        <ArrowLeftIcon aria-hidden="true" />
        <span className={compact ? "@max-lg/page:hidden" : undefined}>{backLabel}</span>
      </Button>
      {card ? <h1 className="sr-only">{card.title}</h1> : null}
      {card && ledger.length > 1 ? (
        <LedgerMenu current={card} items={ledger} onOpen={onOpenRun} />
      ) : null}
      {onBack || onForward ? (
        <>
          <Button
            aria-label="后退"
            className="text-secondary"
            disabled={!onBack}
            onClick={onBack}
            size="icon-sm"
            title="上一张卡片"
            variant="tertiary"
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
          <Button
            aria-label="前进"
            className="text-secondary"
            disabled={!onForward}
            onClick={onForward}
            size="icon-sm"
            title="下一张卡片"
            variant="tertiary"
          >
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </>
      ) : null}
      {card && pins ? <PinsLine card={card} pins={pins} /> : null}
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
            <MenuItem onClick={onSaveAsBoard}>
              <LayoutDashboardIcon aria-hidden="true" />
              存为看板
            </MenuItem>
          ) : null}
          {onDeleteSession ? (
            <MenuItem onClick={onDeleteSession}>
              <Trash2Icon aria-hidden="true" />
              删除对话
            </MenuItem>
          ) : null}
        </RowMenu>
      ) : null}
    </>
  );
}

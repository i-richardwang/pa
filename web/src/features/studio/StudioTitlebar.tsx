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
import { cn } from "#/lib/cn";
import { Button, MenuItem, RowMenu } from "#/ui/index";
import { CardSwitcher, LedgerMenu } from "./CardLedger";
import { PinsLine } from "./PinsLine";
import type { LedgerItem } from "./studio_model";

/** An action of the title bar: named where there is room, an icon on a phone. */
function BarAction({
  label,
  icon,
  onClick,
  className,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  className?: string;
}): ReactElement {
  return (
    <Button
      aria-label={label}
      className={cn("max-md:w-10 max-md:px-0", className)}
      onClick={onClick}
      title={label}
      variant="tertiary"
    >
      {icon}
      <span className="max-md:hidden">{label}</span>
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
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      <Button
        aria-label={backLabel}
        className="-ml-2 text-secondary"
        onClick={onLeave}
        title={backLabel}
        variant="tertiary"
      >
        <ArrowLeftIcon aria-hidden="true" />
        <span className="max-md:hidden">{backLabel}</span>
      </Button>
      {card ? (
        <>
          <span aria-hidden="true" className="shrink-0 px-1 text-trans-15 max-md:hidden">
            /
          </span>
          <h1 className="flex min-w-0 items-center">
            <CardSwitcher
              current={card.run_id}
              items={ledger}
              onOpen={onOpenRun}
              title={card.title}
            />
          </h1>
        </>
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
  // On a phone the title needs the room more than these do, so more than one of them folds away.
  const folds = hasMenu || onNewSession !== undefined;
  return (
    <>
      {ledger.length > 0 ? <LedgerMenu items={ledger} onOpen={onOpenRun} /> : null}
      <BarAction
        className={folds ? "max-md:hidden" : undefined}
        icon={<LibraryIcon aria-hidden="true" />}
        label="指标目录"
        onClick={onCatalog}
      />
      {onNewSession ? (
        <BarAction
          className={folds ? "max-md:hidden" : undefined}
          icon={<SquarePenIcon aria-hidden="true" />}
          label="新对话"
          onClick={onNewSession}
        />
      ) : null}
      {folds ? (
        <RowMenu
          className={hasMenu ? undefined : "md:hidden"}
          label={hasMenu ? "对话操作" : "页面操作"}
          reveal="always"
        >
          {onNewSession ? (
            <MenuItem className="md:hidden" onClick={onNewSession}>
              <SquarePenIcon aria-hidden="true" />
              新对话
            </MenuItem>
          ) : null}
          <MenuItem className="md:hidden" onClick={onCatalog}>
            <LibraryIcon aria-hidden="true" />
            指标目录
          </MenuItem>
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

import { InfoIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "#/lib/cn";
import { Button, Magpie } from "#/ui/index";
import { matchedDescription } from "./catalog";

export interface ChoiceDetails {
  expanded: boolean;
  toggle: () => void;
}

/** An entry can leave the filtered list and return without losing the reader's place. */
export function useChoiceDetails() {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  return (key: string): ChoiceDetails => ({
    expanded: open.has(key),
    toggle: () =>
      setOpen((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
  });
}

/** Action and selection are separate targets. A pending choice keeps keyboard focus. */
export function CatalogChoice({
  title,
  details: { expanded, toggle },
  description,
  keyword,
  context,
  note,
  control,
  mark,
  blocked,
  disabled,
  pending,
  busy,
  onPick,
}: {
  title: string;
  details: ChoiceDetails;
  description?: string;
  keyword: string;
  context?: string;
  note?: string;
  control?: ReactNode;
  mark?: ReactNode;
  blocked?: string | null;
  disabled?: boolean;
  pending?: boolean;
  busy?: boolean;
  onPick: () => void;
}) {
  const id = useId();
  const summary = description !== title ? description : undefined;
  const hit = matchedDescription(keyword, summary, title, note);
  const detail = blocked || (expanded ? summary : (hit ?? context));
  const canExpand = summary && !blocked && (expanded || detail !== summary);
  const unavailable = disabled || !!blocked;
  return (
    <Magpie.Row control={control} inline>
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <Magpie.RowButton
            aria-busy={busy}
            aria-describedby={
              [note && !blocked && `${id}-note`, detail && id].filter(Boolean).join(" ") ||
              undefined
            }
            aria-disabled={pending || unavailable || undefined}
            disabled={unavailable}
            onClick={pending || unavailable ? undefined : onPick}
          >
            <span className={cn("wrap-anywhere font-medium", unavailable && "text-ink-3")}>
              {title}
            </span>
          </Magpie.RowButton>
          {note && !blocked && (
            <span id={`${id}-note`} className="wrap-anywhere text-micro text-secondary">
              {note}
            </span>
          )}
        </div>
        {canExpand && (
          <Button
            type="button"
            size="icon-xs"
            variant="tertiary-subtle"
            aria-label={expanded ? "收起说明" : "展开说明"}
            aria-description={title}
            aria-expanded={expanded}
            aria-controls={detail ? id : undefined}
            className="relative z-1 -my-1.5 text-secondary pointer-coarse:size-9"
            onClick={toggle}
          >
            <InfoIcon aria-hidden className="size-3.5" />
          </Button>
        )}
        {mark}
      </div>
      {detail && (
        <p id={id} className="mt-1 text-caption text-ink-2 whitespace-pre-wrap wrap-anywhere">
          {detail}
        </p>
      )}
    </Magpie.Row>
  );
}

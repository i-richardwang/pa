import { ChevronDownIcon } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { Button, Magpie } from "#/ui/index";

/** Measure the same two-line preview even when its disclosure is visible. */
function Summary({ text, title, id }: { text: string; title: string; id: string }) {
  const [clipped, setClipped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const preview = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = preview.current;
    if (!node || expanded) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded]);
  return (
    <div className="mt-0.5 flex items-start gap-1 text-caption text-ink-2">
      <span
        id={id}
        className={cn("min-w-0 flex-1 wrap-anywhere", !expanded && "line-clamp-2")}
        ref={preview}
      >
        {text}
      </span>
      {clipped && (
        <Button
          aria-controls={id}
          aria-expanded={expanded}
          aria-label={expanded ? "收起说明" : "展开说明"}
          aria-description={title}
          className="relative z-1 -mr-1"
          size="icon-xs"
          variant="tertiary-subtle"
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDownIcon aria-hidden className={cn("size-3.5", expanded && "rotate-180")} />
        </Button>
      )}
    </div>
  );
}

/** Action and selection are separate targets. A pending choice keeps keyboard focus. */
export function CatalogChoice({
  title,
  description,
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
  description?: string;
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
  const unavailable = disabled || !!blocked;
  return (
    <Magpie.Row control={control} inline>
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <Magpie.RowButton
            aria-busy={busy}
            aria-describedby={
              [note && !blocked && `${id}-note`, (blocked || summary) && id]
                .filter(Boolean)
                .join(" ") || undefined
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
        {mark}
      </div>
      {blocked ? (
        <p id={id} className="mt-0.5 text-caption text-ink-2">
          {blocked}
        </p>
      ) : summary ? (
        <Summary key={summary} id={id} text={summary} title={title} />
      ) : null}
    </Magpie.Row>
  );
}

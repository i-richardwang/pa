import { useSyncExternalStore } from "react";
import type * as React from "react";
import { formatExactTime, formatTime } from "#/lib/format_time";

const NEVER_CHANGES = () => () => {};
/** False on the server and while its markup is taken over, true from then on. */
const useOnClient = () =>
  useSyncExternalStore(
    NEVER_CHANGES,
    () => true,
    () => false,
  );

/** A timestamp in everyday words; the exact time is one hover away. */
export function TimeText({
  value,
  emptyLabel = "—",
  className,
}: {
  value: string | null | undefined;
  emptyLabel?: string;
  className?: string;
}): React.ReactElement {
  const onClient = useOnClient();
  const text = formatTime(value, emptyLabel);
  if (!value || text === emptyLabel) return <span className={className}>{emptyLabel}</span>;
  // The server does not know the reader's clock, and React keeps the text it wrote while taking the
  // page over; the key replaces the element, so that the reader's own time shows.
  return (
    <time
      className={className}
      dateTime={value}
      key={onClient ? "client" : "server"}
      suppressHydrationWarning
      title={formatExactTime(value)}
    >
      {text}
    </time>
  );
}

import { type ReactElement, type ReactNode, useId } from "react";
import { Avatar } from "#/ui/index";

/**
 * A page outside the workspace: one card under the product mark. It hangs from a fixed height, so
 * what appears inside never moves what is already there. A phone drops the card's edge.
 */
export function AuthFrame({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}): ReactElement {
  const headingId = useId();
  return (
    <main className="flex min-h-svh w-full flex-col items-center bg-surface-primary px-6 pt-20 pb-10 text-primary sm:bg-app-background sm:pt-[max(--spacing(10),16svh)]">
      <section
        aria-labelledby={headingId}
        className="w-full max-w-[420px] sm:rounded-3xl sm:border-0.5 sm:border-trans-10 sm:bg-surface-primary sm:p-10 sm:shadow-app-section"
      >
        <Avatar
          aria-hidden="true"
          className="mb-8 size-10 rounded-[10px] font-semibold text-sm"
          shape="square"
          tone="ink"
        >
          PA
        </Avatar>
        <h1 className="font-medium text-2xl leading-8 [overflow-wrap:anywhere]" id={headingId}>
          {title}
        </h1>
        {description ? (
          <p className="mt-1.5 text-secondary text-sm leading-6 [overflow-wrap:anywhere]">
            {description}
          </p>
        ) : null}
        {children}
      </section>
    </main>
  );
}

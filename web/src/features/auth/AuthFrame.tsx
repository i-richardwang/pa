import { type ReactElement, type ReactNode, useId } from "react";
import { ProductMark } from "#/ui/index";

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
    <main className="flex min-h-dvh w-full flex-col items-center bg-canvas px-1.5 py-1.5 text-ink sm:pt-[max(2.5rem,16svh)] sm:pb-12">
      <section
        aria-labelledby={headingId}
        className="w-full max-w-[420px] flex-1 rounded-3xl bg-page px-6 py-10 sm:flex-none sm:px-10"
      >
        <div className="mb-8">
          <ProductMark />
        </div>
        <h1 className="text-balance break-all font-medium text-hero" id={headingId}>
          {title}
        </h1>
        {description ? (
          <p className="mt-1.5 text-balance break-all text-secondary text-sm leading-6">
            {description}
          </p>
        ) : null}
        {children}
      </section>
    </main>
  );
}

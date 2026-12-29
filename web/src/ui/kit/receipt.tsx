import type { ReactNode } from "react";
import { TORN, TORN_PIECE, TornPieces } from "#/ui/primitives/magpie/components/ui/cromma/torn";

/** Context, result and optional analysis remain separate pieces of the same sheet. */
export function Receipt({
  heading,
  children,
  supplement,
  footer,
}: {
  heading: ReactNode;
  children: ReactNode;
  supplement?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className={TORN}>
      <TornPieces>
        <div className={TORN_PIECE} data-slot="receipt-heading">
          {heading}
        </div>
        <div className={TORN_PIECE} data-slot="receipt-body">
          {children}
          {footer}
        </div>
        {supplement && (
          <div className={TORN_PIECE} data-slot="receipt-analysis">
            {supplement}
          </div>
        )}
      </TornPieces>
    </div>
  );
}

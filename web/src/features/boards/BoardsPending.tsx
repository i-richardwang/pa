import { type ReactElement, useEffect } from "react";
import { pageTitle } from "#/lib/page_title";
import { Spinner } from "#/ui/index";

/** Names the browser tab until a board is there to name it. */
export const BOARDS_TAB_TITLE = pageTitle("看板");

/**
 * Stands in for a boards page whose data is late, so that a click is never left without an answer.
 * The router applies a route's own title only once its data has arrived.
 */
export function BoardsPending(): ReactElement {
  useEffect(() => {
    document.title = BOARDS_TAB_TITLE;
  }, []);
  return (
    <div className="flex h-full items-center justify-center py-24">
      <Spinner aria-label="正在打开看板" size="lg" />
    </div>
  );
}

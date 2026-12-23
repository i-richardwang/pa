import { LoadingMark } from "@pa/result-view";
import { type ReactElement, useEffect } from "react";

/** Names the browser tab until a board is there to name it. */
export const BOARDS_TAB_TITLE = "看板 · PA 人员分析";

/**
 * Stands in for a boards page whose data is late, so that a click is never left without an answer.
 * The router applies a route's own title only once its data has arrived.
 */
export function BoardsPending(): ReactElement {
  useEffect(() => {
    document.title = BOARDS_TAB_TITLE;
  }, []);
  return <LoadingMark className="py-24" />;
}

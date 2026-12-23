import { useEffect, useRef } from "react";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { type StudioSearch, studioTarget } from "./studio_model";

/**
 * Keeps the address and the conversation, which every page shares, on the same session. An address
 * changed from outside decides which one is open, unless it only names a card; otherwise the
 * address follows the conversation.
 */
export function useSessionAddress(
  search: StudioSearch,
  onSearchChange: (update: (current: StudioSearch) => StudioSearch) => void,
): void {
  const { enabled, sessionId, selectSession } = useAgentCopilot();
  const last = useRef<string>(undefined);
  /** The conversation the page itself last put in its address, or found there. */
  const addressed = useRef<string>(undefined);
  const sync = useRef(() => {});
  sync.current = () => {
    const moved = last.current !== search.session;
    last.current = search.session;
    if (
      moved &&
      search.session !== addressed.current &&
      (search.session || !studioTarget(search))
    ) {
      addressed.current = search.session;
      if (search.session !== sessionId) selectSession(search.session);
    } else if (enabled && search.session !== sessionId) {
      addressed.current = sessionId;
      onSearchChange((prev) => ({ ...prev, session: sessionId }));
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: 地址与会话的变化就是对齐的时机
  useEffect(() => sync.current(), [search.session, sessionId, enabled]);
}

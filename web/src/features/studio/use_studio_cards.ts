import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { type CardVisit, cardVisit } from "@pa/result-view";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import { orgDirectoryQueryOptions, useOpenCardMutation } from "#/queries";
import {
  cardLaunch,
  inheritableOrgScope,
  type ChangeStudioSearch,
  type StudioSearch,
  type StudioTarget,
  studioTarget,
  targetKey,
  targetSearch,
} from "./studio_model";

/** One card visit Studio has shown. Visits edited from one another share a `lineage`. */
type Entry = {
  visit: CardVisit;
  pins: ResolvedPins | null;
  lineage: number;
  /** Unique monotonic visit instance id distinguishing even A→B→A or same-run revisits (L1). */
  visitId: number;
  /** Authoritative address key that loaded this entry. */
  addressKey: string;
  at: number;
};

const HISTORY_LIMIT = 30;

/**
 * The cards of the page: its history, the launch in flight and the address that names the card on
 * screen. An address changed from outside opens what it names.
 */
export function useStudioCards({
  search,
  onSearchChange,
  ready,
  onForked,
  handedOff,
  onClearHandedOff,
}: {
  search: StudioSearch;
  onSearchChange: ChangeStudioSearch;
  /** Whether it is known if there is an agent to hand a forked card to. */
  ready: boolean;
  onForked: (payload: CrystalBoxPayload) => void;
  /** Declarative one-shot `CardVisit` handed off from an outside surface (e.g. GlobalCopilotDrawer). */
  handedOff?: CardVisit;
  onClearHandedOff?: () => void;
}) {
  const orgDirectory = useQuery(orgDirectoryQueryOptions);
  const open = useOpenCardMutation();
  const [launches] = useState(createRequestCoordinator);
  const target = studioTarget(search);
  const addressKey = target ? targetKey(target) : null;
  const initialVisit =
    target?.kind === "run" && handedOff?.payload.run_id === target.id ? handedOff : undefined;
  // The page is its history: the card on screen is the entry at `index`.
  const [history, setHistory] = useState<{ entries: Entry[]; index: number }>(() =>
    initialVisit && addressKey
      ? {
          entries: [
            {
              visit: initialVisit,
              pins: null,
              lineage: 1,
              visitId: 1,
              addressKey,
              at: Date.now(),
            },
          ],
          index: 0,
        }
      : { entries: [], index: -1 },
  );
  const current = history.entries[history.index];
  const lineages = useRef(initialVisit ? 1 : 0);
  const visits = useRef(initialVisit ? 1 : 0);
  /** Key of the target on screen, so that the page's own address changes launch nothing. */
  const shown = useRef<string | null>(initialVisit && addressKey ? addressKey : null);
  /** True only while a `launch` request is in flight for `shown.current`. */
  const launching = useRef(false);

  useEffect(() => {
    if (handedOff) onClearHandedOff?.();
  }, [handedOff, onClearHandedOff]);

  function address(next: StudioTarget, historyMode?: "push"): void {
    shown.current = targetKey(next);
    onSearchChange((prev) => targetSearch(next, prev.session), historyMode);
  }
  function show(entry: Omit<Entry, "at" | "visitId">): void {
    const visitId = ++visits.current;
    setHistory((h) => {
      const entries = [
        ...h.entries.slice(0, h.index + 1),
        { ...entry, visitId, at: Date.now() },
      ].slice(-HISTORY_LIMIT);
      return { entries, index: entries.length - 1 };
    });
  }
  /** Whatever else comes on screen abandons the launch in flight, whose answer is then dropped. */
  function abandonLaunch(): void {
    launching.current = false;
    launches.invalidate();
    open.reset();
  }
  /** Shows a card visit as the newest entry and points the address at its run. */
  function record(
    entry: Pick<Entry, "visit" | "pins">,
    { lineage = ++lineages.current, historyMode }: { lineage?: number; historyMode?: "push" } = {},
  ): void {
    abandonLaunch();
    const nextTarget: StudioTarget = { kind: "run", id: entry.visit.payload.run_id };
    show({ ...entry, lineage, addressKey: targetKey(nextTarget) });
    address(nextTarget, historyMode);
  }
  function launch(next: StudioTarget, then?: (payload: CrystalBoxPayload) => void): void {
    const handle = launches.begin();
    if (!handle) return;
    launching.current = true;
    const requestedKey = targetKey(next);
    const org = inheritableOrgScope(current?.visit.payload.view_spec.org_scope, orgDirectory.data);
    open.mutate(
      { launch: cardLaunch(next, org), signal: handle.signal },
      {
        onSuccess: ({ payload, pins }) => {
          if (!launches.isCurrent(handle)) return;
          launching.current = false;
          show({
            visit: cardVisit(payload),
            pins,
            lineage: ++lineages.current,
            addressKey: requestedKey,
          });
          then?.(payload);
        },
        onError: () => {
          if (launches.isCurrent(handle)) launching.current = false;
        },
      },
    );
  }
  function start(next: StudioTarget): void {
    address(next);
    launch(next);
  }
  function go(index: number): void {
    const entry = history.entries[index];
    if (!entry) return;
    abandonLaunch();
    const nextTarget: StudioTarget = { kind: "run", id: entry.visit.payload.run_id };
    const nextKey = targetKey(nextTarget);
    const visitId = ++visits.current;
    setHistory((h) => ({
      entries: h.entries.map((item, i) =>
        i === index ? { ...item, visitId, addressKey: nextKey } : item,
      ),
      index,
    }));
    address(nextTarget);
  }

  // An address the page did not write itself (a link, the launcher of another page, the browser's
  // history) names a target to open.
  const followAddress = useRef<(key: string | null, ready: boolean) => void>(() => {});
  followAddress.current = (key, agentKnown) => {
    if (!target) shown.current = null;
    if (!target || key === shown.current) return;
    if (target.kind === "fork" && !agentKnown) return;
    shown.current = key;
    launch(target, target.kind === "fork" ? onForked : undefined);
  };
  useEffect(() => followAddress.current(addressKey, ready), [addressKey, ready]);
  // Leaving the page abandons any launch in flight; if StrictMode replays mount, forget `shown`
  // only when an in-flight launch was actually aborted so a pre-loaded handed-off visit stays put.
  useEffect(
    () => () => {
      launches.invalidate();
      if (launching.current) {
        launching.current = false;
        shown.current = null;
      }
    },
    [launches],
  );

  // Authoritative loaded-card match (L1): true ONLY when the loaded visit answers the current route
  // address and no launch is pending or failed.
  const settled =
    current !== undefined &&
    addressKey !== null &&
    !open.isPending &&
    !open.error &&
    (current.addressKey === addressKey ||
      (target?.kind === "run" && current.visit.payload.run_id === target.id));

  return {
    /** Whether the address names a card, which then has the canvas. */
    addressed: target !== null,
    addressKey,
    settled,
    entries: history.entries,
    current,
    opening: open.isPending,
    /** Why the target of the address could not be shown. */
    failure: open.error,
    retry: () => target && launch(target),
    start,
    // Extraction creates a new asset. Browser Back should still reach the source card.
    openSavedMetric: (payload: CrystalBoxPayload) =>
      record({ visit: cardVisit(payload), pins: null }, { historyMode: "push" }),
    /** Shows the card visit an edit of the one on screen produced. */
    amend: (visit: CardVisit) =>
      current && record({ visit, pins: current.pins }, { lineage: current.lineage }),
    /**
     * Opens a run. A handed-off `CardVisit` is matched by visit identity (or recorded verbatim).
     * Opening by bare `run_id` reuses the latest stateless visit in history or records a fresh
     * stateless visit without guessing drill history.
     */
    openRun: (runId: string, handedOff?: CardVisit) => {
      if (handedOff) {
        const same = history.entries.findLastIndex((entry) => entry.visit === handedOff);
        if (same >= 0) go(same);
        else record({ visit: handedOff, pins: null });
        return;
      }
      const stateless = history.entries.findLastIndex(
        (entry) => entry.visit.payload.run_id === runId && entry.visit.drillPath.length === 0,
      );
      if (stateless >= 0) {
        go(stateless);
        return;
      }
      const index = history.entries.findLastIndex((entry) => entry.visit.payload.run_id === runId);
      if (index >= 0) {
        const existing = history.entries[index]!;
        record({ visit: cardVisit(existing.visit.payload), pins: existing.pins });
      } else {
        start({ kind: "run", id: runId });
      }
    },
    back: history.index > 0 ? () => go(history.index - 1) : undefined,
    forward: history.index + 1 < history.entries.length ? () => go(history.index + 1) : undefined,
    /** Gives the canvas back to a conversation, or to none. */
    leave: (session: string | undefined) => {
      abandonLaunch();
      onSearchChange(() => (session ? { session } : {}));
    },
  };
}

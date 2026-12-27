import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { type CardVisit, cardVisit } from "@pa/result-view";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { useEffect, useRef, useState } from "react";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import { useOpenCardMutation } from "#/queries";
import {
  cardLaunch,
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

const LEDGER_LIMIT = 30;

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
  const open = useOpenCardMutation();
  const [launches] = useState(createRequestCoordinator);
  const target = studioTarget(search);
  const addressKey = target ? targetKey(target) : null;
  const initialVisit =
    target?.kind === "run" && handedOff?.payload.run_id === target.id ? handedOff : undefined;
  const [entries, setEntries] = useState<Entry[]>(() =>
    initialVisit && addressKey
      ? [{ visit: initialVisit, pins: null, lineage: 1, visitId: 1, addressKey, at: Date.now() }]
      : [],
  );
  const current = entries.at(-1);
  const lineages = useRef(initialVisit ? 1 : 0);
  const visits = useRef(initialVisit ? 1 : 0);
  /** Key of the target on screen, so that the page's own address changes launch nothing. */
  const shown = useRef<string | null>(initialVisit && addressKey ? addressKey : null);
  /** True only while a `launch` request is in flight for `shown.current`. */
  const launching = useRef(false);

  useEffect(() => {
    if (handedOff) onClearHandedOff?.();
  }, [handedOff, onClearHandedOff]);

  function address(next: StudioTarget): void {
    shown.current = targetKey(next);
    onSearchChange((prev) => targetSearch(next, prev.session));
  }
  function show(entry: Omit<Entry, "at" | "visitId">): void {
    const visitId = ++visits.current;
    const next = { ...entry, visitId, at: Date.now() };
    setEntries((items) =>
      [
        ...items.filter((item) => item.visit.payload.run_id !== entry.visit.payload.run_id),
        next,
      ].slice(-LEDGER_LIMIT),
    );
  }
  /** Whatever else comes on screen abandons the launch in flight, whose answer is then dropped. */
  function abandonLaunch(): void {
    launching.current = false;
    launches.invalidate();
    open.reset();
  }
  /** Shows a card visit as the newest entry and points the address at its run. */
  function record(entry: Pick<Entry, "visit" | "pins">, lineage = ++lineages.current): void {
    abandonLaunch();
    const nextTarget: StudioTarget = { kind: "run", id: entry.visit.payload.run_id };
    show({ ...entry, lineage, addressKey: targetKey(nextTarget) });
    address(nextTarget);
  }
  function launch(next: StudioTarget, then?: (payload: CrystalBoxPayload) => void): void {
    const handle = launches.begin();
    if (!handle) return;
    launching.current = true;
    const requestedKey = targetKey(next);
    open.mutate(
      { launch: cardLaunch(next), signal: handle.signal },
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
  // An address the page did not write itself (a link, the launcher of another page, the browser's
  // history) names a target to open.
  const followAddress = useRef<(key: string | null, ready: boolean) => void>(() => {});
  followAddress.current = (key, agentKnown) => {
    if (key === shown.current) return;
    if (!target) {
      shown.current = null;
      abandonLaunch();
      return;
    }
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
    entries,
    current,
    opening: open.isPending,
    /** Why the target of the address could not be shown. */
    failure: open.error,
    retry: () => target && launch(target),
    start,
    openSavedMetric: (payload: CrystalBoxPayload) =>
      record({ visit: cardVisit(payload), pins: null }),
    /** Shows the card visit an edit of the one on screen produced. */
    amend: (visit: CardVisit) => current && record({ visit, pins: current.pins }, current.lineage),
    // Only an explicit handoff carries a drill path. A run ID alone names the result.
    openRun: (runId: string, handedOff?: CardVisit) => {
      const existing = entries.find((entry) => entry.visit.payload.run_id === runId);
      if (handedOff)
        record({ visit: handedOff, pins: existing?.visit === handedOff ? existing.pins : null });
      else if (existing) record({ visit: cardVisit(existing.visit.payload), pins: existing.pins });
      else start({ kind: "run", id: runId });
    },
    /** Gives the canvas back to a conversation, or to none. */
    leave: (session: string | undefined) => {
      abandonLaunch();
      onSearchChange(() => (session ? { session } : {}));
    },
  };
}

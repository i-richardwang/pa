import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { type CardVisit, cardVisit } from "@pa/result-view";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  artifactsQueryOptions,
  officialViewsQueryOptions,
  queryKeys,
  useOpenCardMutation,
} from "#/queries";
import {
  cardLaunch,
  rememberRun,
  type RecentRun,
  type ChangeExploreSearch,
  type ExploreSearch,
  type ExploreTarget,
  exploreTarget,
  targetKey,
  targetSearch,
} from "./explore_model";

/** One card visit Explore has shown. Visits edited from one another share a `lineage`. */
export type ExploreEntry = {
  visit: CardVisit;
  pins: ResolvedPins | null;
  lineage: number;
  original?: { run: string; artifact: string };
  /** Authoritative address key that loaded this entry. */
  addressKey: string;
};

export function useExploreCards({
  search,
  onSearchChange,
}: {
  search: ExploreSearch;
  onSearchChange: ChangeExploreSearch;
}) {
  const client = useQueryClient();
  const { data: recent } = useQuery<RecentRun[]>({
    queryKey: queryKeys.recentRuns,
    queryFn: skipToken,
    initialData: [],
    gcTime: Infinity,
  });
  const open = useOpenCardMutation();
  const [launches] = useState(createRequestCoordinator);
  const target = exploreTarget(search);
  const addressKey = target ? targetKey(target) : null;
  const [current, setCurrent] = useState<ExploreEntry>();
  const lineages = useRef(0);
  const shown = useRef<string | null>(null);

  function address(next: ExploreTarget, newVisit = false): void {
    shown.current = targetKey(next);
    onSearchChange(targetSearch(next), { newVisit });
  }
  function show(entry: ExploreEntry): void {
    setCurrent(entry);
    client.setQueryData<RecentRun[]>(queryKeys.recentRuns, (items) =>
      rememberRun(items ?? [], entry.visit.payload),
    );
  }
  /** Whatever else comes on screen abandons the launch in flight, whose answer is then dropped. */
  function abandonLaunch(): void {
    launches.invalidate();
    open.reset();
  }
  /** Shows a card visit as the newest entry and points the address at its run. */
  function record(
    entry: Pick<ExploreEntry, "visit" | "pins" | "original">,
    lineage?: number,
  ): void {
    abandonLaunch();
    const nextTarget: ExploreTarget = { kind: "run", id: entry.visit.payload.run_id };
    show({ ...entry, lineage: lineage ?? ++lineages.current, addressKey: targetKey(nextTarget) });
    address(nextTarget, lineage === undefined);
  }
  function launch(next: ExploreTarget): void {
    const handle = launches.begin();
    if (!handle) return;
    const requestedKey = targetKey(next);
    open.mutate(
      { launch: cardLaunch(next), signal: handle.signal },
      {
        onSuccess: ({ payload, pins }) => {
          if (!launches.isCurrent(handle)) return;
          show({
            visit: cardVisit(payload),
            pins,
            original:
              next.kind === "artifact" ? { run: payload.run_id, artifact: next.id } : undefined,
            lineage: ++lineages.current,
            addressKey: requestedKey,
          });
        },
      },
    );
  }
  function start(next: ExploreTarget, newVisit = true): void {
    address(next, newVisit);
    launch(next);
  }
  // Edits supply the visit before the router commits its address.
  const followAddress = useEffectEvent((key: string | null) => {
    if (key === shown.current) return;
    shown.current = key;
    if (target) launch(target);
    else {
      abandonLaunch();
      setCurrent(undefined);
    }
  });
  useEffect(() => followAddress(addressKey), [addressKey]);
  useEffect(
    () => () => {
      launches.invalidate();
      shown.current = null;
    },
    [launches],
  );

  const settled =
    current !== undefined &&
    addressKey !== null &&
    !open.isPending &&
    !open.error &&
    (current.addressKey === addressKey ||
      (target?.kind === "run" && current.visit.payload.run_id === target.id));

  // Use only the title already known for this address. A deep link needs no extra lookup.
  function openingTitle() {
    if (current || !target) return;
    if (target.kind === "run") return recent?.find((run) => run.run_id === target.id)?.title;
    if (target.kind === "view" || target.kind === "artifact") {
      const list =
        target.kind === "view"
          ? client.getQueryData(officialViewsQueryOptions.queryKey)
          : client.getQueryData(artifactsQueryOptions.queryKey);
      return list?.find((item) => item.id === target.id)?.title;
    }
  }

  return {
    /** Whether the address names a card, which then has the canvas. */
    addressed: target !== null,
    addressKey,
    settled,
    recent: recent ?? [],
    current,
    opening: open.isPending,
    openingTitle: openingTitle(),
    /** Why the target of the address could not be shown. */
    failure: open.error,
    retry: () => target && launch(target),
    start,
    restoreOriginal: (id: string) => start({ kind: "artifact", id }, false),
    openSavedMetric: (payload: CrystalBoxPayload) =>
      record({ visit: cardVisit(payload), pins: null }),
    /** Shows the card visit an edit of the one on screen produced. */
    amend: (visit: CardVisit) =>
      current && record({ visit, pins: current.pins, original: current.original }, current.lineage),
    openRun: (id: string) => start({ kind: "run", id }),
    leave: (next: ExploreSearch = {}) => {
      onSearchChange(next);
    },
  };
}

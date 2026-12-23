import type { ArtifactView, BoardView, WorkspaceUnit } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  usePinRunMutation,
  useRunQueryMutation,
} from "#/queries";
import { filterMetrics, filterOfficialViews, groupByDomain } from "#/shared/catalog";
import { LoadFailure } from "#/shared/LoadFailure";
import { boardPin, filterArtifacts } from "#/shared/saved_view";
import {
  Alert,
  AlertTitle,
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Hint,
  SearchInput,
  RowTitle,
  ScrollArea,
  TextTab,
  TextTabs,
  TextTabsList,
  useDetachedTabs,
} from "#/ui/index";
import { artifactBlockReason, isArtifactFullyLocked } from "./board_model";

type PickerTab = "views" | "metrics" | "personal" | "saved";
type RunQueryInput = Parameters<ReturnType<typeof useRunQueryMutation>["mutateAsync"]>[0];

const TABS: Record<PickerTab, { label: string; empty: { text: string; description?: string } }> = {
  views: { label: "官方视图", empty: { text: "还没有官方视图" } },
  metrics: { label: "官方指标", empty: { text: "还没有官方指标" } },
  personal: {
    label: "我的指标",
    empty: {
      text: "还没有自己的指标",
      description: "在探索中调整官方指标后，可以存为自己的指标。",
    },
  },
  saved: { label: "已存视图", empty: { text: "还没有存过视图" } },
};
const TAB_IDS = Object.keys(TABS) as PickerTab[];

function PickRow({
  title,
  description,
  trailing,
  busy,
  disabled,
  onPick,
}: {
  title: string;
  description?: string;
  trailing?: ReactNode;
  busy: boolean;
  disabled: boolean;
  onPick: () => void;
}): ReactElement {
  return (
    <button
      aria-busy={busy}
      className="group/pick pa-focus flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-trans-5 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent aria-busy:opacity-100"
      disabled={disabled}
      onClick={onPick}
      type="button"
    >
      <RowTitle className="flex-1" description={description} title={title} />
      {trailing ? <span className="shrink-0 text-2xs text-tertiary">{trailing}</span> : null}
      <span className="flex size-4 shrink-0 items-center justify-center text-tertiary group-hover/pick:text-primary">
        {busy ? (
          <LoadingMark className="scale-75" decorative />
        ) : (
          <PlusIcon aria-hidden="true" className="size-4" />
        )}
      </span>
    </button>
  );
}

/**
 * Adds a view to a board directly: pick an official view, an official metric or one of the
 * caller's own metrics (run, saved with pins and visibility matching the board, and sized to
 * its result), or an existing saved view.
 */
export function AddArtifactDialog({
  board,
  open,
  onOpenChange,
  pending,
  error,
  onAdd,
  onPinned,
}: {
  board: BoardView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  error: string | null;
  /** Adds a view that is already saved. */
  onAdd: (artifactId: string) => void;
  /** The board after a new view was saved and shown on it. */
  onPinned: (board: BoardView) => void;
}): ReactElement {
  const sharedBoard = board.visibility === "shared";
  const reportBoard = board.preset === "report";
  const [tab, setTab] = useState<PickerTab>("views");
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { tabProps, panelProps } = useDetachedTabs(tab);

  const views = useQuery({ ...officialViewsQueryOptions, enabled: open });
  const units = useQuery({ ...certifiedUnitsQueryOptions, enabled: open });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled: open });
  const artifacts = useQuery({ ...artifactsQueryOptions, enabled: open });
  const source = { views, metrics: units, personal, saved: artifacts }[tab];

  const query = useRunQueryMutation();
  const pin = usePinRunMutation();
  const busy = pending || busyId !== null;
  const problem = error ?? actionError;
  const search = useRef<HTMLInputElement>(null);

  const visibleViews = useMemo(
    () => filterOfficialViews(views.data ?? [], keyword),
    [views.data, keyword],
  );
  const metricGroups = useMemo(() => {
    const list: readonly WorkspaceUnit[] = (tab === "personal" ? personal.data : units.data) ?? [];
    return groupByDomain(filterMetrics(list, keyword));
  }, [tab, units.data, personal.data, keyword]);
  const visibleArtifacts = useMemo(
    () => filterArtifacts(artifacts.data ?? [], keyword),
    [artifacts.data, keyword],
  );

  /** Runs the pick, then saves its card as a view matching the board and shows it there. */
  async function pick(key: string, title: string, launch: RunQueryInput): Promise<void> {
    if (busy) return;
    setBusyId(key);
    setActionError(null);
    try {
      const payload = await query.mutateAsync(launch);
      const intent = reportBoard ? "snapshot" : "live";
      const updated = await pin.mutateAsync({
        ...boardPin(payload, { title, visibility: board.visibility, intent }),
        board: { kind: "existing", id: board.id, revision: board.revision },
      });
      onPinned(updated);
    } catch (reason) {
      setActionError(errorText(reason) ?? `添加「${title}」失败`);
    } finally {
      setBusyId(null);
    }
  }

  const shown = new Set(
    board.tiles.flatMap((tile) =>
      tile.kind === "artifact" && tile.available ? [tile.artifact_id] : [],
    ),
  );

  function savedRow(artifact: ArtifactView): ReactElement {
    const blocked = artifactBlockReason(artifact, { sharedBoard, reportBoard });
    return (
      <PickRow
        busy={false}
        description={blocked ?? undefined}
        disabled={blocked !== null || busy}
        key={artifact.id}
        onPick={() => onAdd(artifact.id)}
        title={artifact.title}
        trailing={
          shown.has(artifact.id)
            ? "已在看板上"
            : isArtifactFullyLocked(artifact)
              ? "固定不变"
              : "随数据更新"
        }
      />
    );
  }

  const rows =
    tab === "views"
      ? visibleViews.map((view) => (
          <PickRow
            busy={busyId === view.id}
            description={view.description}
            disabled={busy}
            key={view.id}
            onPick={() => void pick(view.id, view.title, { from: view.id })}
            title={view.title}
            trailing={view.domain}
          />
        ))
      : tab === "saved"
        ? visibleArtifacts.map(savedRow)
        : metricGroups.map((group) => (
            <section aria-label={group.domain} key={group.domain}>
              <h3 className="px-2.5 pt-3 pb-1 text-2xs text-tertiary">{group.domain}</h3>
              {group.items.map((unit) => (
                <PickRow
                  busy={busyId === unit.id}
                  description={unit.description}
                  disabled={busy}
                  key={unit.id}
                  onPick={() => void pick(unit.id, unit.title, { metrics: [unit.id] })}
                  title={unit.title}
                />
              ))}
            </section>
          ));

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup
        className="sm:max-w-xl"
        // 触屏上一打开就聚焦会弹出键盘，盖住要挑选的列表。
        initialFocus={(opened) => (opened === "touch" ? true : search.current)}
      >
        <DialogHeader>
          <DialogTitle>添加视图</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3 pt-2">
          <TextTabs onValueChange={(next: PickerTab) => setTab(next)} value={tab}>
            <TextTabsList
              aria-label="视图来源"
              className="max-md:h-11 max-md:space-x-5 max-md:px-0 max-md:text-sm md:h-10"
            >
              {TAB_IDS.map((id) => (
                <TextTab key={id} value={id} {...tabProps(id)}>
                  {TABS[id].label}
                </TextTab>
              ))}
            </TextTabsList>
          </TextTabs>
          <SearchInput
            aria-label="搜索视图或指标"
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索"
            ref={search}
            value={keyword}
          />
          {problem ? (
            <Alert variant="error">
              <AlertTitle>{problem}</AlertTitle>
            </Alert>
          ) : null}
          <div className="-mx-2.5 h-[min(24rem,50vh)]" {...panelProps}>
            <ScrollArea scrollFade>
              {source.isPending ? (
                <LoadingMark className="py-16" />
              ) : rows.length > 0 ? (
                rows
              ) : source.error ? (
                <div className="px-2.5">
                  <LoadFailure error={source.error} retry={() => void source.refetch()} />
                </div>
              ) : (
                <EmptyPanel {...(keyword.trim() ? { text: "没有匹配的内容" } : TABS[tab].empty)} />
              )}
            </ScrollArea>
          </div>
          {reportBoard ? (
            <Hint>加入汇报的视图会固定在当前数据，不再更新。</Hint>
          ) : sharedBoard ? (
            <Hint>新加入的视图会共享给团队。</Hint>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

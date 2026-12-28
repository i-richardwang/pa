import type { ArtifactView, BoardView, WorkspaceUnit } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { LockIcon, PlusIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  useRunQueryMutation,
} from "#/queries";
import {
  duplicateTitles,
  filterMetrics,
  filterOfficialViews,
  groupByDomain,
} from "#/shared/catalog";
import { CatalogChoice, type ChoiceDetails, useChoiceDetails } from "#/shared/CatalogChoice";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  savedViewContexts,
  artifactModeBadge,
  boardPin,
  filterArtifacts,
} from "#/shared/saved_view";
import {
  EmptyPanel,
  focusDialogInput,
  Hint,
  Magpie,
  SearchInput,
  ScrollArea,
  TextTab,
  TextTabs,
  TextTabsList,
  useDetachedTabs,
} from "#/ui/index";
import { artifactBlockReason } from "./board_model";

export type ViewChoice = { artifact_id: string } | ReturnType<typeof boardPin>;

type PickerTab = "views" | "metrics" | "personal" | "saved";
type RunQueryInput = Parameters<ReturnType<typeof useRunQueryMutation>["mutateAsync"]>[0];

const TABS: Record<PickerTab, { label: string; empty: { text: string; description?: string } }> = {
  views: { label: "官方视图", empty: { text: "还没有官方视图" } },
  metrics: { label: "官方指标", empty: { text: "还没有官方指标" } },
  personal: {
    label: "我的指标",
    empty: {
      text: "还没有自己的指标",
      description: "在 AI 助手中派生或新建指标后，可在这里选用。",
    },
  },
  saved: { label: "已存视图", empty: { text: "还没有存过视图" } },
};
const TAB_IDS = Object.keys(TABS) as PickerTab[];

function PickRow({
  details,
  title,
  description,
  keyword,
  context,
  trailing,
  busy,
  blocked,
  disabled,
  onPick,
}: {
  details: ChoiceDetails;
  title: string;
  description?: string;
  keyword: string;
  context?: string;
  trailing?: string;
  busy: boolean;
  blocked?: string | null;
  disabled: boolean;
  onPick: () => void;
}): ReactElement {
  return (
    <CatalogChoice
      details={details}
      title={title}
      description={description}
      keyword={keyword}
      context={context}
      note={trailing}
      blocked={blocked}
      pending={disabled}
      busy={busy}
      onPick={onPick}
      mark={
        <span className="pointer-events-none flex size-4 shrink-0 items-center justify-center text-secondary">
          {busy ? (
            <Magpie.Spinner />
          ) : blocked ? (
            <LockIcon aria-hidden className="size-3.5" />
          ) : !disabled ? (
            <PlusIcon aria-hidden className="size-4" />
          ) : null}
        </span>
      }
    />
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
  disabled,
  error,
  onPick,
}: {
  board: BoardView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  disabled?: boolean;
  error: string | null;
  onPick: (choice: ViewChoice) => void;
}): ReactElement {
  const sharedBoard = board.visibility === "shared";
  const reportBoard = board.preset === "report";
  const [tab, setTab] = useState<PickerTab>("views");
  const detailsFor = useChoiceDetails();
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { tabProps, panelProps } = useDetachedTabs(tab);

  const views = useQuery({ ...officialViewsQueryOptions, enabled: open });
  const units = useQuery({ ...certifiedUnitsQueryOptions, enabled: open });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled: open });
  const artifacts = useQuery({ ...artifactsQueryOptions, enabled: open });
  const source = { views, metrics: units, personal, saved: artifacts }[tab];

  const query = useRunQueryMutation();
  // A dismissed query must not add a view when it finishes, even if the picker has reopened.
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );
  const busy = !!disabled || pending || busyId !== null;
  const problem = tab === "saved" ? error : (actionError ?? error);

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
    const request = ++run.current;
    setBusyId(key);
    setActionError(null);
    try {
      const payload = await query.mutateAsync(launch);
      if (request !== run.current) return;
      const intent = reportBoard ? "snapshot" : "live";
      setAddingId(key);
      onPick(boardPin(payload, { title, visibility: board.visibility, intent }));
    } catch (reason) {
      if (request === run.current) setActionError(errorText(reason) ?? `添加「${title}」失败`);
    } finally {
      if (request === run.current) setBusyId(null);
    }
  }

  const shown = new Set(
    board.tiles.flatMap((tile) =>
      tile.kind === "artifact" && tile.available ? [tile.artifact_id] : [],
    ),
  );

  const savedContexts = useMemo(() => savedViewContexts(artifacts.data ?? []), [artifacts.data]);
  const duplicates = duplicateTitles(
    tab === "views"
      ? (views.data ?? [])
      : ((tab === "personal" ? personal.data : units.data) ?? []),
  );
  function savedRow(artifact: ArtifactView): ReactElement {
    const blocked = artifactBlockReason(artifact, { sharedBoard, reportBoard });
    return (
      <PickRow
        busy={pending && addingId === artifact.id}
        blocked={blocked}
        disabled={busy}
        key={artifact.id}
        details={detailsFor(`${tab}:${artifact.id}`)}
        keyword={keyword}
        description={artifact.description ?? undefined}
        context={savedContexts.get(artifact.id)}
        onPick={() => {
          setAddingId(artifact.id);
          onPick({ artifact_id: artifact.id });
        }}
        title={artifact.title}
        trailing={shown.has(artifact.id) ? "已在看板上" : artifactModeBadge(artifact).label}
      />
    );
  }

  const rows =
    tab === "views"
      ? visibleViews.map((view) => (
          <PickRow
            busy={busyId === view.id || (pending && addingId === view.id)}
            keyword={keyword}
            description={view.description}
            context={duplicates.has(view.title) ? view.description : undefined}
            disabled={busy}
            key={view.id}
            details={detailsFor(`${tab}:${view.id}`)}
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
              <Magpie.RowList>
                {group.items.map((unit) => (
                  <PickRow
                    busy={busyId === unit.id || (pending && addingId === unit.id)}
                    keyword={keyword}
                    description={unit.description}
                    context={duplicates.has(unit.title) ? unit.description : undefined}
                    disabled={busy}
                    key={unit.id}
                    details={detailsFor(`${tab}:${unit.id}`)}
                    onPick={() => void pick(unit.id, unit.title, { metrics: [unit.id] })}
                    title={unit.title}
                  />
                ))}
              </Magpie.RowList>
            </section>
          ));

  return (
    <Magpie.Dialog
      title="添加视图"
      size="lg"
      busy={pending}
      onOpenChange={(next) => {
        if (!next) {
          run.current++;
          setBusyId(null);
          setAddingId(null);
          setActionError(null);
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <Magpie.DialogBody>
        <div className="flex flex-col gap-3">
          <TextTabs
            onValueChange={(next: PickerTab) => {
              setActionError(null);
              setTab(next);
            }}
            value={tab}
          >
            <TextTabsList aria-label="视图来源">
              {TAB_IDS.map((id) => (
                <TextTab disabled={busy} key={id} value={id} {...tabProps(id)}>
                  {TABS[id].label}
                </TextTab>
              ))}
            </TextTabsList>
          </TextTabs>
          <SearchInput
            aria-label="搜索视图或指标"
            onValueChange={setKeyword}
            placeholder="搜索视图或指标"
            readOnly={busy}
            ref={focusDialogInput}
            value={keyword}
          />
          {problem ? <Magpie.Alert tone="danger" title={problem} role="alert" /> : null}
          <div className="-mx-2.5 h-[min(24rem,50vh)]" {...panelProps}>
            <ScrollArea key={tab} scrollFade>
              {source.isPending ? (
                <div className="flex justify-center py-16">
                  <Magpie.Spinner aria-label={`正在加载${TABS[tab].label}`} size="lg" />
                </div>
              ) : source.error ? (
                <div className="px-2.5">
                  <LoadFailure error={source.error} retry={() => void source.refetch()} />
                </div>
              ) : rows.length > 0 ? (
                <div className="rounded-xl" data-frame="rows">
                  {tab === "views" || tab === "saved" ? (
                    <Magpie.RowList>{rows}</Magpie.RowList>
                  ) : (
                    rows
                  )}
                </div>
              ) : (
                <EmptyPanel {...(keyword.trim() ? { text: "没有匹配的内容" } : TABS[tab].empty)} />
              )}
            </ScrollArea>
          </div>
          <Hint>
            {tab === "saved"
              ? "引用已存视图，保留原有的更新方式。"
              : `新视图将${reportBoard ? "固定在当前数据" : "随数据更新"}，${sharedBoard ? "并共享给团队" : "仅自己可见"}。`}
          </Hint>
        </div>
      </Magpie.DialogBody>
    </Magpie.Dialog>
  );
}

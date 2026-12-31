import { cardCalls, isAttribution, isAttributionId } from "@pa/kernel/protocol";
import type { SaveSource } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageTitle } from "#/lib/page_title";
import { AttributionLiveCard } from "#/shared/AttributionLiveCard";
import { sessionQueryOptions, shownCardQueryOptions } from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { catalogNavigation } from "#/shared/assets/units_model";
import { ViewsTab } from "./ViewsTab";
import { useViewList } from "./use_view_list";
import { SavedViewsTab, type Owner } from "./SavedViewsTab";
import {
  useObjectOverlay,
  DocumentColumn,
  Menu,
  MenuItem,
  MenuTrigger,
  MenuPopup,
  HeaderTextAction,
  TextTab,
  TextTabs,
  TextTabsList,
  useDetachedTabs,
  useSetTitlebarTabs,
  useSetTitlebarTitle,
  useSetTitlebarActions,
  Button,
  IconButton,
  Receipt,
  Skeleton,
  Spinner,
} from "#/ui/index";
import { HistoryIcon, ChevronLeftIcon, PlusIcon } from "lucide-react";
import { MetricPicker, CATALOG_START, type PickerStatus } from "./MetricPicker";
import {
  certifiable,
  extractableMetric,
  type ChangeExploreSearch,
  type ExploreSearch,
} from "./explore_model";
import { CertifyDialog } from "#/shared/CertifyDialog";
import { LiveCard } from "#/shared/LiveCard";
import { LoadFailure } from "#/shared/LoadFailure";
import { PageFailure } from "#/shared/PageFailure";
import { PinsLine } from "./PinsLine";
import { PinToBoardDialog } from "#/shared/PinToBoardDialog";
import { SaveArtifactDialog } from "#/shared/SaveArtifactDialog";
import { SaveMetricDialog } from "./SaveMetricDialog";
import { useStableActions } from "./use_stable_actions";
import { type ExploreEntry, useExploreCards } from "./use_explore_cards";

type CardDialog = { entry: ExploreEntry; addressKey: string } & (
  | { kind: "save" | "board"; saveSource: SaveSource }
  | { kind: "certify" | "save_metric" }
);

function OpeningCard({ title }: { title?: string }) {
  return (
    <div className="pa-result-sheet pa-progress" data-workspace="" data-slot="opening-card">
      <Receipt
        heading={
          <header className="space-y-3 pt-1">
            {title ? (
              <h2 className="wrap-anywhere">{title}</h2>
            ) : (
              <div className="flex h-7 items-center">
                <Skeleton className="h-5 w-2/5 max-w-52" />
              </div>
            )}
            <Skeleton className="h-3 w-3/5 max-w-80" />
          </header>
        }
      >
        <div
          role="status"
          className="flex min-h-48 items-center justify-center gap-1.5 text-caption text-secondary"
        >
          <Spinner size="sm" />
          正在打开卡片
        </div>
      </Receipt>
    </div>
  );
}

type ExploreProps = {
  search: ExploreSearch;
  returnTab?: "saved";
  origin?: { label: string; href: string };
  onSearchChange: ChangeExploreSearch;
  onNavigate: (href: string) => void;
};

export function ExplorePage(props: ExploreProps) {
  const { run } = props.search;
  return run && isAttributionId(run) ? (
    <ExploreAttribution key={run} {...props} run={run} />
  ) : (
    <ExploreQuery {...props} />
  );
}

function ExploreAttribution({
  search,
  run,
  onSearchChange,
  origin,
  onNavigate,
  returnTab,
}: ExploreProps & { run: string }) {
  const { data, error, isFetchedAfterMount, refetch } = useQuery({
    ...shownCardQueryOptions(run),
    refetchOnMount: "always",
  });
  const payload =
    !error && isFetchedAfterMount && data && isAttribution(data.payload) ? data.payload : undefined;
  usePageTitle(payload?.title);
  const leave = useCallback(
    () => (origin ? onNavigate(origin.href) : onSearchChange({ tab: returnTab })),
    [origin, onNavigate, onSearchChange, returnTab],
  );
  useSetTitlebarTitle(
    useMemo(
      () => (
        <HeaderTextAction
          icon={<ChevronLeftIcon />}
          variant="ghost"
          onClick={leave}
          aria-label={`返回${origin?.label ?? "探索"}`}
        >
          {origin?.label ?? "探索"}
        </HeaderTextAction>
      ),
      [origin, leave],
    ),
  );
  return (
    <section
      aria-label="探索结果"
      className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
    >
      <DocumentColumn className="min-h-full gap-4 pt-2 pb-8">
        {error ? (
          <PageFailure
            error={error}
            noun="这份归因分析"
            leave={{ label: `返回${origin?.label ?? "探索"}`, onClick: leave }}
            retry={() => void refetch()}
          />
        ) : payload ? (
          <AttributionLiveCard
            surface="page"
            key={search.dimension}
            payload={payload}
            stale={data?.stale}
            initialDimension={search.dimension}
            onOpenBase={() => onSearchChange({ run: payload.base_run_id })}
          />
        ) : (
          <OpeningCard />
        )}
      </DocumentColumn>
    </section>
  );
}

function ExploreQuery({
  search,
  returnTab,
  origin,
  onSearchChange,
  onNavigate,
}: ExploreProps): ReactElement {
  const session = useQuery(sessionQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const [cardDialog, setCardDialog] = useState<CardDialog | null>(null);
  const [picker, setPicker] = useState<PickerStatus>("closed");
  const [catalog, setCatalog] = useState(CATALOG_START);
  const cards = useExploreCards({ search, onSearchChange });
  const tab = search.tab === "saved" ? "saved" : "official";
  const lastTab = useRef<"official" | "saved">(tab);
  const { addressed: inspecting, current } = cards;
  if (!inspecting) lastTab.current = tab;
  const { tabProps, panelProps } = useDetachedTabs(tab);
  const navigation = useMemo(() => catalogNavigation(onNavigate), [onNavigate]);
  const official = useViewList<string>(
    "",
    panelProps,
    !inspecting && tab === "official",
    navigation.runView,
  );
  const saved = useViewList<Owner>(
    "all",
    panelProps,
    !inspecting && tab === "saved",
    navigation.openArtifact,
  );
  const card = current?.visit.payload;
  const result = useRef<HTMLElement>(null);
  const lineage = current?.lineage;
  const [pastTitle, setPastTitle] = useState(false);
  useEffect(() => {
    const root = lineage !== undefined ? result.current : null;
    const title = root?.querySelector("article header h2");
    setPastTitle(false);
    if (!root || !title || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (entry) setPastTitle(entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0));
      },
      { root },
    );
    observer.observe(title);
    return () => observer.disconnect();
  }, [lineage]);
  useEffect(() => {
    // Row activations remove their own focus target. Never interrupt a dialog or the assistant.
    if (
      picker === "closed" &&
      inspecting &&
      lineage !== undefined &&
      document.activeElement === document.body
    )
      result.current?.focus({ preventScroll: true });
  }, [inspecting, lineage, picker]);
  const extractable = card ? extractableMetric(card) : undefined;
  const publishable = isAdmin && card && certifiable(card) ? cardCalls(card)[0] : undefined;
  const source = useMemo(() => (lineage === undefined ? undefined : Symbol()), [lineage]);
  const recent = cards.recent;
  const [openingRecent, setOpeningRecent] = useState(false);
  const alternatives = useMemo(
    () => recent.filter((item) => item.run_id !== card?.run_id),
    [recent, card?.run_id],
  );
  const records = cards.settled && search.run === card?.run_id ? search.records : undefined;
  useRegisterPageContext(
    cards.settled && card
      ? {
          label: `卡片「${card.title}」`,
          run_id: card.run_id,
          records,
          source,
          detail: recent.find((item) => item.run_id === card.run_id)?.detail,
        }
      : undefined,
  );

  usePageTitle(inspecting ? card?.title : undefined);
  const on = useStableActions({
    leave: () =>
      origin
        ? onNavigate(origin.href)
        : cards.leave(returnTab === "saved" || lastTab.current === "saved" ? { tab: "saved" } : {}),
    openRun: cards.openRun,
    changeTab: (next: string) => onSearchChange(next === "saved" ? { tab: "saved" } : {}),
  });
  const [displaySlot, setDisplaySlot] = useState<HTMLDivElement | null>(null);
  const [zoomSlot, setZoomSlot] = useState<HTMLDivElement | null>(null);
  useSetTitlebarTabs(
    useMemo(
      () =>
        inspecting ? (
          <div ref={setDisplaySlot} data-slot="workspace-display" />
        ) : (
          <TextTabs value={tab} onValueChange={on.changeTab}>
            <TextTabsList aria-label="视图范围" placement="titlebar">
              <TextTab value="official" {...tabProps("official")}>
                官方视图
              </TextTab>
              <TextTab value="saved" {...tabProps("saved")}>
                已存视图
              </TextTab>
            </TextTabsList>
          </TextTabs>
        ),
      [tab, tabProps, inspecting, on],
    ),
  );
  useSetTitlebarTitle(
    useMemo(
      () =>
        inspecting ? (
          <>
            <HeaderTextAction
              icon={<ChevronLeftIcon />}
              variant="ghost"
              onClick={on.leave}
              aria-label={`返回${origin?.label ?? "探索"}`}
            >
              {origin?.label ?? "探索"}
            </HeaderTextAction>
            {card && <h1 className={pastTitle ? "pa-result-crumb" : "sr-only"}>{card.title}</h1>}
          </>
        ) : null,
      [inspecting, card, on, origin, pastTitle],
    ),
  );
  useSetTitlebarActions(
    useMemo(
      () => (
        <>
          {inspecting && <div ref={setZoomSlot} data-slot="workspace-zoom" />}
          {alternatives.length > 0 && (
            <Menu
              onOpenChange={(open, details) => {
                // After navigation the new result (or a quick return to the list) owns focus.
                const navigating = !open && details.reason === "item-press";
                setOpeningRecent(navigating);
                if (navigating) result.current?.focus({ preventScroll: true });
              }}
            >
              <MenuTrigger render={<IconButton label="最近打开" icon={<HistoryIcon />} />} />
              <MenuPopup
                finalFocus={!openingRecent}
                align="end"
                aria-label="最近打开"
                width="large"
                sideOffset={8}
                collisionPadding={12}
                className="max-w-[calc(100vw-24px)]"
              >
                {alternatives.map(({ run_id, title, detail }) => (
                  <MenuItem key={run_id} onClick={() => on.openRun(run_id)}>
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-medium" title={title}>
                          {title}
                        </span>
                        <span
                          className="line-clamp-2 text-micro text-ink-2 tabular-nums text-pretty wrap-anywhere"
                          title={detail}
                        >
                          {detail}
                        </span>
                      </span>
                    </span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
          {(!inspecting || (!current && cards.failure != null)) && (
            <HeaderTextAction
              variant="primary"
              icon={<PlusIcon />}
              aria-label="选择指标分析"
              title="选择指标分析"
              onClick={() => setPicker("open")}
            >
              选择指标分析
            </HeaderTextAction>
          )}
        </>
      ),
      [inspecting, alternatives, current, cards.failure, on, openingRecent],
    ),
  );
  const pins = current?.pins;
  const original = current?.original;
  const { shown, overlay } = useObjectOverlay(cardDialog, () =>
    setCardDialog((current) => (current === cardDialog ? null : current)),
  );
  // A new visit invalidates even a closing dialog, including revisits of the same run.
  const subject =
    cards.settled && current && cards.addressKey
      ? { entry: current, addressKey: cards.addressKey }
      : null;
  const displayed =
    subject && shown?.entry === subject.entry && shown.addressKey === subject.addressKey
      ? shown
      : null;
  if (shown && !displayed) {
    if (cardDialog) setCardDialog(null);
    overlay.onClosed();
  }
  const keepIn = (kind: "save" | "board") =>
    subject
      ? (saveSource: SaveSource) => setCardDialog({ ...subject, kind, saveSource })
      : undefined;
  const openBoard = (id: string) => onNavigate(`/boards/${encodeURIComponent(id)}`);
  return (
    <>
      {inspecting ? (
        <section
          aria-label="探索结果"
          ref={result}
          tabIndex={-1}
          key={lineage}
          className="min-h-0 flex-1 overflow-y-auto outline-none [scrollbar-gutter:stable]"
        >
          <DocumentColumn className="min-h-full gap-4 pt-2 pb-8">
            {!cards.failure ? null : current ? (
              <div className="flex flex-col gap-2">
                <LoadFailure error={cards.failure} retry={cards.retry} />
                <p className="text-caption text-ink-2">新卡片未打开，仍显示上一张卡片的结果。</p>
              </div>
            ) : (
              <PageFailure
                error={cards.failure}
                leave={{ label: `返回${origin?.label ?? "探索"}`, onClick: on.leave }}
                noun="这张卡片"
                retry={cards.retry}
              />
            )}
            {card && pins ? (
              <div className="-mb-2 flex min-w-0 items-center">
                {original && card.run_id !== original.run ? (
                  <div className="flex items-center gap-2 text-caption text-ink-2">
                    临时调整
                    <Button
                      variant="tertiary"
                      size="xs"
                      disabled={cards.opening}
                      onClick={() => cards.restoreOriginal(original.artifact)}
                    >
                      回到原视图
                    </Button>
                  </div>
                ) : (
                  <PinsLine card={card} pins={pins} />
                )}
              </div>
            ) : null}
            {current ? (
              <LiveCard
                displaySlot={displaySlot}
                zoomSlot={zoomSlot}
                busy={cards.opening}
                records={records}
                onCertify={
                  publishable && subject
                    ? () => setCardDialog({ ...subject, kind: "certify" })
                    : undefined
                }
                onPinToBoard={keepIn("board")}
                onSaveMetric={
                  extractable && subject
                    ? () => setCardDialog({ ...subject, kind: "save_metric" })
                    : undefined
                }
                onSaveView={keepIn("save")}
                onVisitChange={cards.amend}
                visit={current.visit}
              />
            ) : !cards.failure ? (
              <OpeningCard title={cards.openingTitle} />
            ) : null}
          </DocumentColumn>
        </section>
      ) : tab === "saved" ? (
        <SavedViewsTab list={saved} />
      ) : (
        <ViewsTab navigation={navigation} list={official} />
      )}
      <MetricPicker
        status={picker}
        onStatus={setPicker}
        onOpen={cards.start}
        state={catalog}
        onState={setCatalog}
      />
      {card && displayed?.kind === "save" && (
        <SaveArtifactDialog overlay={overlay} payload={card} saveSource={displayed.saveSource} />
      )}
      {card && displayed?.kind === "board" && (
        <PinToBoardDialog
          overlay={overlay}
          onOpenBoard={openBoard}
          payload={card}
          saveSource={displayed.saveSource}
        />
      )}
      {card && extractable && displayed?.kind === "save_metric" && (
        <SaveMetricDialog
          defaultTitle={extractable.title}
          overlay={overlay}
          onSaved={cards.openSavedMetric}
          payload={card}
        />
      )}
      {card && publishable && displayed?.kind === "certify" && (
        <CertifyDialog
          card={card}
          overlay={overlay}
          personal={{
            id: publishable.unit_id,
            version: publishable.version,
            title: publishable.title,
          }}
        />
      )}
    </>
  );
}

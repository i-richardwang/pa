import { cardCalls } from "@pa/kernel/protocol";
import type { SaveSource } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { usePageTitle } from "#/lib/page_title";
import { sessionQueryOptions } from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { catalogNavigation } from "#/shared/assets/units_model";
import { ViewsTab } from "./ViewsTab";
import { useViewList } from "./use_view_list";
import { SavedViewsTab, type Owner } from "./SavedViewsTab";
import {
  DocumentColumn,
  Magpie,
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
} from "#/ui/index";
import { CheckIcon, HistoryIcon, ArrowLeftIcon, PlusIcon } from "lucide-react";
import { MetricPicker, CATALOG_START } from "./MetricPicker";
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
import { PinToBoardDialog } from "./PinToBoardDialog";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { SaveMetricDialog } from "./SaveMetricDialog";
import { useStableActions } from "./use_stable_actions";
import { useExploreCards } from "./use_explore_cards";
type CardDialog =
  | {
      token: number;
      kind: "save" | "board";
      addressKey: string;
      visitId: number;
      runId: string;
      saveSource: SaveSource;
    }
  | {
      token: number;
      kind: "certify" | "save_metric";
      addressKey: string;
      visitId: number;
      runId: string;
    };

export function ExplorePage({
  search,
  returnTab,
  onSearchChange,
  onNavigate,
}: {
  search: ExploreSearch;
  returnTab?: "saved";
  onSearchChange: ChangeExploreSearch;
  onNavigate: (href: string) => void;
}): ReactElement {
  const session = useQuery(sessionQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const dialogTokens = useRef(0);
  const [cardDialog, setCardDialog] = useState<CardDialog | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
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
  useEffect(() => {
    // Row activations remove their own focus target. Never interrupt a dialog or the assistant.
    if (inspecting && lineage !== undefined && document.activeElement === document.body)
      result.current?.focus({ preventScroll: true });
  }, [inspecting, lineage]);
  const extractable = card ? extractableMetric(card) : undefined;
  const publishable = isAdmin && card && certifiable(card) ? cardCalls(card)[0] : undefined;
  useRegisterPageContext(
    cards.settled && card ? { label: `卡片「${card.title}」`, run_id: card.run_id } : undefined,
  );

  usePageTitle(inspecting ? card?.title : undefined);
  const on = useStableActions({
    leave: () =>
      cards.leave(returnTab === "saved" || lastTab.current === "saved" ? { tab: "saved" } : {}),
    openRun: cards.openRun,
    changeTab: (next: string) => onSearchChange(next === "saved" ? { tab: "saved" } : {}),
  });
  useSetTitlebarTabs(
    useMemo(
      () =>
        inspecting ? null : (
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
              icon={<ArrowLeftIcon />}
              variant="ghost"
              onClick={on.leave}
              aria-label="返回探索"
            >
              探索
            </HeaderTextAction>
            {card && <h1 className="sr-only">{card.title}</h1>}
          </>
        ) : null,
      [inspecting, card, on],
    ),
  );
  const recent = cards.recent;
  useSetTitlebarActions(
    useMemo(
      () => (
        <>
          {inspecting && recent.length > 0 && (
            <Menu>
              <MenuTrigger
                render={
                  <HeaderTextAction
                    compact
                    variant="ghost"
                    icon={<HistoryIcon />}
                    aria-label="最近打开"
                    title="最近打开"
                  />
                }
              >
                最近打开
              </MenuTrigger>
              <MenuPopup
                align="end"
                aria-label="最近打开"
                width="large"
                sideOffset={8}
                collisionPadding={12}
                className="max-w-[calc(100vw-24px)]"
              >
                {recent.map(({ run_id, title, detail }) => (
                  <MenuItem
                    key={run_id}
                    aria-current={run_id === card?.run_id || undefined}
                    onClick={() => on.openRun(run_id)}
                  >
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
                      {run_id === card?.run_id && (
                        <CheckIcon aria-hidden className="size-4 shrink-0" />
                      )}
                    </span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
          <HeaderTextAction
            compact={inspecting}
            variant="primary"
            icon={<PlusIcon />}
            aria-label="选择指标分析"
            title="选择指标分析"
            onClick={() => setCatalogOpen(true)}
          >
            选择指标分析
          </HeaderTextAction>
        </>
      ),
      [inspecting, recent, card, on],
    ),
  );
  const pins = current?.pins;
  const activeCardDialog =
    cards.settled &&
    current &&
    card &&
    cardDialog !== null &&
    cardDialog.addressKey === cards.addressKey &&
    cardDialog.visitId === current.visitId &&
    cardDialog.runId === card.run_id
      ? cardDialog
      : null;

  useEffect(() => {
    if (cardDialog && !activeCardDialog) setCardDialog(null);
  }, [cardDialog, activeCardDialog]);

  const closeCardDialog = (token: number) =>
    setCardDialog((cur) => (cur?.token === token ? null : cur));
  const keepIn = (name: "save" | "board") => (saveSource: SaveSource) => {
    if (!cards.settled || !cards.addressKey || !current || !card) return;
    setCardDialog({
      token: ++dialogTokens.current,
      kind: name,
      addressKey: cards.addressKey,
      visitId: current.visitId,
      runId: card.run_id,
      saveSource,
    });
  };
  const openBoard = (id: string) => onNavigate(`/boards/${encodeURIComponent(id)}`);
  const saveToken = activeCardDialog?.kind === "save" ? activeCardDialog.token : undefined;
  const boardToken = activeCardDialog?.kind === "board" ? activeCardDialog.token : undefined;
  const saveMetricToken =
    activeCardDialog?.kind === "save_metric" ? activeCardDialog.token : undefined;
  const certifyToken = activeCardDialog?.kind === "certify" ? activeCardDialog.token : undefined;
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
                leave={{ label: "返回视图列表", onClick: on.leave }}
                noun="这张卡片"
                retry={cards.retry}
              />
            )}
            {card && pins ? (
              <div className="-mb-2 flex min-w-0 items-center">
                <PinsLine card={card} pins={pins} />
              </div>
            ) : null}
            {current ? (
              <LiveCard
                busy={cards.opening}
                linkedCell={
                  cards.settled &&
                  search.run === current.visit.payload.run_id &&
                  search.measure &&
                  search.row !== undefined
                    ? {
                        measure: search.measure,
                        row: search.row,
                        dismiss: () => onSearchChange({ run: search.run }, true),
                      }
                    : undefined
                }
                onCertify={
                  publishable && cards.settled && cards.addressKey
                    ? () =>
                        setCardDialog({
                          token: ++dialogTokens.current,
                          kind: "certify",
                          addressKey: cards.addressKey!,
                          visitId: current.visitId,
                          runId: current.visit.payload.run_id,
                        })
                    : undefined
                }
                onPinToBoard={cards.settled ? keepIn("board") : undefined}
                onSaveMetric={
                  extractable && cards.settled && cards.addressKey
                    ? () =>
                        setCardDialog({
                          token: ++dialogTokens.current,
                          kind: "save_metric",
                          addressKey: cards.addressKey!,
                          visitId: current.visitId,
                          runId: current.visit.payload.run_id,
                        })
                    : undefined
                }
                onSaveView={cards.settled ? keepIn("save") : undefined}
                onVisitChange={cards.amend}
                visit={current.visit}
              />
            ) : !cards.failure ? (
              <div className="m-auto">
                <Magpie.Spinner aria-label="正在打开卡片" size="lg" />
              </div>
            ) : null}
          </DocumentColumn>
        </section>
      ) : tab === "saved" ? (
        <SavedViewsTab list={saved} />
      ) : (
        <ViewsTab navigation={navigation} list={official} />
      )}
      <MetricPicker
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        onOpen={cards.start}
        state={catalog}
        onState={setCatalog}
      />
      {card ? (
        <>
          <SaveArtifactDialog
            instanceKey={saveToken}
            onOpenChange={(open) => {
              if (!open && saveToken !== undefined) closeCardDialog(saveToken);
            }}
            open={saveToken !== undefined}
            payload={card}
            saveSource={activeCardDialog?.kind === "save" ? activeCardDialog.saveSource : undefined}
          />
          <PinToBoardDialog
            instanceKey={boardToken}
            onOpenBoard={openBoard}
            onOpenChange={(open) => {
              if (!open && boardToken !== undefined) closeCardDialog(boardToken);
            }}
            open={boardToken !== undefined}
            payload={card}
            saveSource={
              activeCardDialog?.kind === "board" ? activeCardDialog.saveSource : undefined
            }
          />
          {extractable ? (
            <SaveMetricDialog
              defaultTitle={extractable.title}
              instanceKey={saveMetricToken}
              onOpenChange={(open) => {
                if (!open && saveMetricToken !== undefined) closeCardDialog(saveMetricToken);
              }}
              onSaved={cards.openSavedMetric}
              open={saveMetricToken !== undefined}
              payload={card}
            />
          ) : null}
          {publishable ? (
            <CertifyDialog
              key={certifyToken ?? "closed"}
              card={card}
              onOpenChange={(open) => {
                if (!open && certifyToken !== undefined) closeCardDialog(certifyToken);
              }}
              open={certifyToken !== undefined}
              personal={{
                id: publishable.unit_id,
                version: publishable.version,
                title: publishable.title,
              }}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}

import { agentHandoff, cardCalls, type CrystalBoxPayload } from "@pa/kernel/protocol";
import { cardVisit, type SaveSource } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { usePageTitle } from "#/lib/page_title";
import {
  agentSessionsQueryOptions,
  sessionQueryOptions,
  studioContextQueryOptions,
  useRerunCardMutation,
} from "#/queries";
import { AgentComposer } from "#/shared/agent/AgentComposer";
import { briefSections } from "#/shared/agent/brief_board";
import type { BriefHost } from "#/shared/agent/brief_host";
import { BriefThread } from "#/shared/agent/BriefThread";
import { useAgentCopilot, useRegisterPageContext } from "#/shared/agent/copilot_context";
import { CrystallizeBriefDialog } from "#/shared/agent/CrystallizeBriefDialog";
import { DeleteSessionDialog } from "#/shared/agent/DeleteSessionDialog";
import { conversationCards } from "#/shared/agent/live_turn";
import { SessionSwitcher, useSessionTitle } from "#/shared/agent/SessionSwitcher";
import { CertifyDialog } from "#/shared/CertifyDialog";
import { LiveCard } from "#/shared/LiveCard";
import { LoadFailure } from "#/shared/LoadFailure";
import { PageFailure } from "#/shared/PageFailure";
import {
  Button,
  DocumentColumn,
  Magpie,
  TimeText,
  toastManager,
  toastMutationFailure,
  useSetTitlebarActions,
  useSetTitlebarTitle,
} from "#/ui/index";
import { Catalog, CATALOG_START, CatalogSheet, type CatalogState } from "./Catalog";
import { PanelsTopLeftIcon } from "lucide-react";
import { PinsLine } from "./PinsLine";
import { PinToBoardDialog } from "./PinToBoardDialog";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { SaveMetricDialog } from "./SaveMetricDialog";
import { CardTitle, StudioActions } from "./StudioTitlebar";
import {
  certifiable,
  certifyAssistPrompt,
  extractableMetric,
  followupEdit,
  studioLedger,
  type ChangeStudioSearch,
  type StudioSearch,
  type StudioTarget,
} from "./studio_model";
import { useSessionAddress } from "./use_session_address";
import { useStableActions } from "./use_stable_actions";
import { useStudioCards } from "./use_studio_cards";

const FORK_PROMPT = "请基于这项官方指标派生一个新指标：";

/** The column a conversation is read in; its composer shares it. */
const COLUMN = "mx-auto w-full max-w-(--conversation-width) px-3 @sm/page:px-4 @2xl/page:px-6";

function ResumeConversation({ onOpen }: { onOpen: (id: string) => void }): ReactElement | null {
  const { data } = useQuery(agentSessionsQueryOptions);
  const recent = data?.[0];
  if (!recent?.title) return null;
  return (
    <Button
      variant="tertiary-subtle"
      className="w-full justify-start gap-3 px-1 pointer-coarse:min-h-11"
      aria-label={`继续分析：${recent.title}`}
      onClick={() => onOpen(recent.id)}
    >
      <span className="shrink-0 text-caption text-ink-2">继续分析</span>
      <span className="min-w-0 flex-1 truncate text-left text-caption" title={recent.title}>
        {recent.title}
      </span>
      <span className="shrink-0 text-micro text-ink-2 tabular-nums">
        <TimeText value={recent.updated_at} />
      </span>
    </Button>
  );
}

type SessionDialog = {
  token: number;
  kind: "brief" | "delete";
  sessionId: string;
};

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

/**
 * One workspace for two operators: the conversation with the agent and the cards tuned by hand,
 * over one ledger of runs. The address decides which has the canvas: a card it names is inspected,
 * and without one the conversation is read, or the catalog where there is no agent.
 */
export function StudioPage({
  search,
  onSearchChange,
  onNavigate,
}: {
  search: StudioSearch;
  onSearchChange: ChangeStudioSearch;
  onNavigate: (href: string) => void;
}): ReactElement {
  const copilot = useAgentCopilot();
  const { enabled: agentEnabled, sessionId, turns, focusKey } = copilot;
  const context = useQuery(studioContextQueryOptions);
  const session = useQuery(sessionQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const sessionTitle = useSessionTitle();
  const dialogTokens = useRef(0);
  const [sessionDialog, setSessionDialog] = useState<SessionDialog | null>(null);
  const [cardDialog, setCardDialog] = useState<CardDialog | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalog, setCatalog] = useState<CatalogState>(CATALOG_START);
  const { mutateAsync: tune } = useRerunCardMutation();

  /** Puts a card at the center of the next message. */
  function askAbout(payload: CrystalBoxPayload, draft?: string): void {
    copilot.attachHandoff(agentHandoff(payload));
    if (draft !== undefined)
      copilot.setDraft(copilot.draft.trim() ? `${copilot.draft}\n${draft}` : draft);
    copilot.focusComposer();
  }
  const cards = useStudioCards({
    search,
    onSearchChange,
    ready: context.data !== undefined,
    onForked: (payload) => {
      if (agentEnabled) askAbout(payload, FORK_PROMPT);
    },
    handedOff: copilot.inspectVisit,
    onClearHandedOff: copilot.clearInspectVisit,
  });
  useSessionAddress(search, onSearchChange);
  const { addressed: inspecting, current } = cards;
  const card = current?.visit.payload;
  const extractable = card ? extractableMetric(card) : undefined;
  const publishable = isAdmin && card && certifiable(card) ? cardCalls(card)[0] : undefined;
  // While the brief has the canvas, the card stays in the history but is no longer the page.
  useRegisterPageContext(
    inspecting && card ? { label: `卡片「${card.title}」`, run_id: card.run_id } : undefined,
  );

  usePageTitle(inspecting ? card?.title : sessionId && sessionTitle);

  const on = useStableActions({
    open: cards.start,
    openRun: cards.openRun,
    navigate: onNavigate,
    leave: () => cards.leave(sessionId),
    readSession: (id: string) => cards.leave(id),
    newSession: () => {
      cards.leave(undefined);
      copilot.selectSession(undefined);
      copilot.focusComposer();
    },
    back: () => cards.back?.(),
    forward: () => cards.forward?.(),
  });

  // Asking for the composer, from the shortcut or from a card, brings the conversation back.
  const focused = useRef(focusKey);
  useEffect(() => {
    if (focused.current === focusKey) return;
    focused.current = focusKey;
    if (inspecting) on.leave();
  }, [focusKey, inspecting, on]);

  // Card-bound modals synchronously invalidate when navigation/pending/failure changes the settled visit
  // and are cleared so returning to an earlier run never reopens a stale dialog (L1).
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

  // Session-bound modals (delete / brief) bind to the opened `sessionId` so switching sessions never
  // mutates or deletes a different conversation (L2).
  const activeSessionDialog =
    sessionDialog !== null && sessionDialog.sessionId === sessionId ? sessionDialog : null;

  useEffect(() => {
    if (sessionDialog && !activeSessionDialog) setSessionDialog(null);
  }, [sessionDialog, activeSessionDialog]);

  const host = useMemo<BriefHost>(
    () => ({
      inspect: on.openRun,
      navigate: on.navigate,
      rerun: (followup) =>
        tune({ input: followupEdit(followup) }).then(
          (next) => on.openRun(next.run_id, cardVisit(next)),
          (reason: unknown) => toastMutationFailure("重算失败", reason),
        ),
    }),
    [tune, on],
  );
  const ledger = useMemo(
    () =>
      studioLedger(
        cards.entries.map(({ visit, at }) => ({ card: visit.payload, at })),
        conversationCards(turns),
      ),
    [cards.entries, turns],
  );

  const pins = current?.pins ?? null;
  const begun = sessionId !== undefined || turns.length > 0;
  const saved = sessionId !== undefined && (turns.length > 0 || copilot.locked !== undefined);
  const [hasBack, hasForward] = [cards.back !== undefined, cards.forward !== undefined];
  useSetTitlebarTitle(
    useMemo(
      () =>
        inspecting ? (
          <CardTitle
            backLabel={!agentEnabled ? "返回目录" : begun ? "返回对话" : "返回探索"}
            card={card}
            ledger={ledger}
            onBack={hasBack ? on.back : undefined}
            onForward={hasForward ? on.forward : undefined}
            onLeave={agentEnabled && !begun ? on.newSession : on.leave}
            onOpenRun={on.openRun}
          />
        ) : agentEnabled ? (
          <h1 className="-ml-2 flex min-w-0">
            <SessionSwitcher onOpen={on.readSession} />
          </h1>
        ) : null,
      [inspecting, agentEnabled, begun, card, ledger, hasBack, hasForward, on],
    ),
  );
  const reading = agentEnabled && !inspecting;
  const boardable = useMemo(() => briefSections(turns).length > 0, [turns]);
  useSetTitlebarActions(
    useMemo(
      () =>
        reading || inspecting ? (
          <StudioActions
            ledger={reading ? ledger : []}
            onCatalog={() => setCatalogOpen(true)}
            onDeleteSession={
              reading && saved && sessionId
                ? () =>
                    setSessionDialog({
                      token: ++dialogTokens.current,
                      kind: "delete",
                      sessionId,
                    })
                : undefined
            }
            onNewSession={agentEnabled && begun ? on.newSession : undefined}
            onOpenRun={on.openRun}
            onSaveAsBoard={
              reading && boardable && sessionId
                ? () =>
                    setSessionDialog({
                      token: ++dialogTokens.current,
                      kind: "brief",
                      sessionId,
                    })
                : undefined
            }
          />
        ) : null,
      [reading, inspecting, agentEnabled, begun, saved, boardable, ledger, on, sessionId],
    ),
  );

  const closeCardDialog = (token: number) =>
    setCardDialog((cur) => (cur?.token === token ? null : cur));
  const closeSessionDialog = (token: number) =>
    setSessionDialog((cur) => (cur?.token === token ? null : cur));

  /** Opens a dialog strictly bound to the currently settled visit, address, and instance token (L1). */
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
  const deleteToken =
    activeSessionDialog?.kind === "delete" ? activeSessionDialog.token : undefined;
  const briefToken = activeSessionDialog?.kind === "brief" ? activeSessionDialog.token : undefined;
  const catalogProps = {
    state: catalog,
    onState: setCatalog,
    onOpen: (target: StudioTarget) => cards.start(target),
  };

  return (
    <>
      {context.isPending ? (
        <div className="m-auto">
          <Magpie.Spinner aria-label="正在打开探索" size="lg" />
        </div>
      ) : context.isError && !context.data ? (
        <div className="mx-auto w-full max-w-3xl p-6">
          <LoadFailure error={context.error} retry={() => void context.refetch()} />
        </div>
      ) : inspecting ? (
        <section
          aria-label="探索结果"
          key={current?.lineage}
          className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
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
                leave={{ label: "打开指标目录", onClick: () => setCatalogOpen(true) }}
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
                onAskAgent={agentEnabled ? () => askAbout(current.visit.payload) : undefined}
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
      ) : agentEnabled ? (
        <section aria-label="AI 对话" className="flex min-h-0 flex-1 flex-col">
          <BriefThread
            className={COLUMN}
            composer={(jumpToEnd) => (
              <AgentComposer
                jumpToEnd={jumpToEnd}
                className={`${COLUMN} pt-2 pb-4 @2xl/page:pb-6`}
              />
            )}
            empty={
              !begun && !copilot.mentions.length ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <section aria-label="官方视图" className="shrink-0">
                    <Magpie.Button
                      variant="ghost"
                      icon={<PanelsTopLeftIcon />}
                      onClick={() => {
                        setCatalog((state) => ({
                          ...state,
                          tab: "views",
                          keyword: "",
                          domain: CATALOG_START.domain,
                        }));
                        setCatalogOpen(true);
                      }}
                    >
                      浏览官方视图
                    </Magpie.Button>
                  </section>
                  <div className="min-w-0 flex-[1_1_16rem]">
                    <ResumeConversation onOpen={on.readSession} />
                  </div>
                </div>
              ) : null
            }
            host={host}
          />
        </section>
      ) : (
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col pt-2">
          <Catalog {...catalogProps} />
        </div>
      )}

      <CatalogSheet {...catalogProps} onOpenChange={setCatalogOpen} open={catalogOpen} />
      <DeleteSessionDialog
        onClose={() => {
          if (deleteToken !== undefined) closeSessionDialog(deleteToken);
        }}
        sessionId={
          activeSessionDialog?.kind === "delete" ? activeSessionDialog.sessionId : undefined
        }
      />
      {activeSessionDialog?.kind === "brief" ? (
        <CrystallizeBriefDialog
          onOpenBoard={openBoard}
          onOpenChange={(open) => {
            if (!open && briefToken !== undefined) closeSessionDialog(briefToken);
          }}
          open
          sessionId={activeSessionDialog.sessionId}
          title={sessionTitle}
          turns={turns}
        />
      ) : null}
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
              onAskAiAssist={
                agentEnabled
                  ? () => {
                      if (certifyToken !== undefined) closeCardDialog(certifyToken);
                      askAbout(card, certifyAssistPrompt(card));
                      toastManager.add({
                        type: "info",
                        title: "已填入 AI 对话，点击发送即可生成起草建议",
                      });
                    }
                  : undefined
              }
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

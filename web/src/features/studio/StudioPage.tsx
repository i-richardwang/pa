import {
  agentHandoff,
  cardCalls,
  type CrystalBoxPayload,
  type ViewPresentation,
} from "@pa/kernel/protocol";
import { cardVisit, LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { usePageTitle } from "#/lib/page_title";
import { sessionQueryOptions, studioContextQueryOptions, useRerunCardMutation } from "#/queries";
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
  DocumentColumn,
  toastManager,
  toastMutationFailure,
  useSetTitlebarActions,
  useSetTitlebarTitle,
} from "#/ui/index";
import { Catalog, CATALOG_START, CatalogSheet, type CatalogState } from "./Catalog";
import { OfficialViews } from "./OfficialViews";
import { PinToBoardDialog } from "./PinToBoardDialog";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { CardTitle, StudioActions } from "./StudioTitlebar";
import {
  certifiable,
  certifyAssistPrompt,
  followupEdit,
  studioLedger,
  type StudioSearch,
  type StudioTarget,
} from "./studio_model";
import { useSessionAddress } from "./use_session_address";
import { useStableActions } from "./use_stable_actions";
import { useStudioCards } from "./use_studio_cards";

const FORK_PROMPT = "请基于这项官方指标派生一个新指标：";

/** The column a conversation is read in; its composer shares it. */
const COLUMN = "mx-auto w-full max-w-3xl md:px-6";

type StudioDialog = "save" | "board" | "certify" | "brief" | "delete";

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
  onSearchChange: (update: (current: StudioSearch) => StudioSearch) => void;
  onNavigate: (href: string) => void;
}): ReactElement {
  const copilot = useAgentCopilot();
  const { enabled: agentEnabled, sessionId, turns, asking, focusKey } = copilot;
  const context = useQuery(studioContextQueryOptions);
  const session = useQuery(sessionQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const sessionTitle = useSessionTitle();
  const [dialog, setDialog] = useState<StudioDialog>();
  const [presentation, setPresentation] = useState<ViewPresentation>();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalog, setCatalog] = useState<CatalogState>(CATALOG_START);
  const { mutateAsync: tune } = useRerunCardMutation();

  /** Puts a card at the center of the next message. */
  function askAbout(payload: CrystalBoxPayload, draft?: string): void {
    copilot.attachHandoff(agentHandoff(payload));
    if (draft !== undefined) copilot.setDraft(draft);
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
            onLeave={on.leave}
            onOpenRun={on.openRun}
            pins={pins}
          />
        ) : agentEnabled ? (
          <h1 className="-ml-2 flex min-w-0">
            <SessionSwitcher onOpen={on.readSession} />
          </h1>
        ) : null,
      [inspecting, agentEnabled, begun, card, pins, ledger, hasBack, hasForward, on],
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
            onDeleteSession={reading && saved ? () => setDialog("delete") : undefined}
            onNewSession={agentEnabled && (inspecting || begun) ? on.newSession : undefined}
            onOpenRun={on.openRun}
            onSaveAsBoard={reading && boardable ? () => setDialog("brief") : undefined}
          />
        ) : null,
      [reading, inspecting, agentEnabled, begun, saved, boardable, ledger, on],
    ),
  );

  const dialogProps = (name: StudioDialog) => ({
    open: dialog === name,
    onOpenChange: (open: boolean) => setDialog(open ? name : undefined),
  });
  /** Opens a dialog that keeps the card as its reader sees it now. */
  const keepIn = (name: "save" | "board") => (chosen?: ViewPresentation) => {
    setPresentation(chosen);
    setDialog(name);
  };
  const openBoard = (id: string) => onNavigate(`/boards/${encodeURIComponent(id)}`);
  const catalogProps = {
    state: catalog,
    onState: setCatalog,
    onOpen: (target: StudioTarget) => cards.start(target),
  };

  return (
    <>
      {context.isPending ? (
        <LoadingMark className="py-24" />
      ) : inspecting ? (
        <section aria-label="探索结果" className="min-h-0 flex-1 overflow-y-auto">
          <DocumentColumn className="min-h-full gap-4 pt-2 pb-8">
            {!cards.failure ? null : current ? (
              <LoadFailure error={cards.failure} retry={cards.retry} />
            ) : (
              <PageFailure
                error={cards.failure}
                leave={{ label: "打开指标目录", onClick: () => setCatalogOpen(true) }}
                noun="这张卡片"
                retry={cards.retry}
              />
            )}
            {current ? (
              <LiveCard
                busy={cards.opening}
                key={current.lineage}
                onAskAgent={agentEnabled ? () => askAbout(current.visit.payload) : undefined}
                onCertify={publishable ? () => setDialog("certify") : undefined}
                onPinToBoard={keepIn("board")}
                onSaveView={keepIn("save")}
                onVisitChange={cards.amend}
                visit={current.visit}
              />
            ) : cards.opening ? (
              <LoadingMark className="py-24" />
            ) : null}
          </DocumentColumn>
        </section>
      ) : agentEnabled ? (
        <section aria-label="AI 对话" className="flex min-h-0 flex-1 flex-col">
          <BriefThread
            className={COLUMN}
            empty={
              asking === undefined ? (
                <OfficialViews onRun={(id) => cards.start({ kind: "view", id })} />
              ) : null
            }
            host={host}
          />
          <AgentComposer className={`${COLUMN} px-4 pt-1 pb-5`} />
        </section>
      ) : (
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col pt-4">
          <Catalog {...catalogProps} />
        </div>
      )}

      <CatalogSheet {...catalogProps} onOpenChange={setCatalogOpen} open={catalogOpen} />
      <DeleteSessionDialog
        onClose={() => setDialog(undefined)}
        sessionId={dialog === "delete" ? sessionId : undefined}
      />
      {sessionId ? (
        <CrystallizeBriefDialog
          {...dialogProps("brief")}
          onOpenBoard={openBoard}
          sessionId={sessionId}
          title={sessionTitle}
          turns={turns}
        />
      ) : null}
      {card ? (
        <>
          <SaveArtifactDialog {...dialogProps("save")} payload={card} presentation={presentation} />
          <PinToBoardDialog
            {...dialogProps("board")}
            onOpenBoard={openBoard}
            payload={card}
            presentation={presentation}
          />
          {publishable ? (
            <CertifyDialog
              {...dialogProps("certify")}
              card={card}
              onAskAiAssist={
                agentEnabled
                  ? () => {
                      setDialog(undefined);
                      askAbout(card, certifyAssistPrompt(card));
                      toastManager.add({
                        type: "info",
                        title: "已填入 AI 对话，点击发送即可生成起草建议",
                      });
                    }
                  : undefined
              }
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

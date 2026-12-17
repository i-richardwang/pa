import {
  agentHandoff,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  type ResolvedPins,
} from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { BookmarkPlusIcon, ShieldCheckIcon, SparklesIcon } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  sessionQueryOptions,
  studioContextQueryOptions,
  useRunArtifactMutation,
  useRunUnitMutation,
} from "#/queries";
import { Alert, AlertTitle, Badge, Button, EmptyPanel, toastManager } from "#/ui/index";
import { AgentChatPanel } from "./AgentChatPanel";
import { CrystallizeDialog } from "./CrystallizeDialog";
import { LiveCard } from "./LiveCard";
import { QuickLauncher } from "./QuickLauncher";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import type { StudioSearch } from "./studio_model";

const PIN_MODE_LABEL: Record<string, string> = {
  pinned: "锁定",
  latest: "最新",
  follow: "跟随",
  fixed: "固定",
  relative: "相对",
  trial: "试算",
};

const FORK_PROMPT = "请基于这张官方积木派生一个新分析：";

function PinsLine({ pins }: { pins: ResolvedPins }): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-2xs">
      <Badge>
        逻辑 {PIN_MODE_LABEL[pins.logic.mode]} · {pins.logic.unit_id}@{pins.logic.unit_version}
      </Badge>
      <Badge>
        数据 {PIN_MODE_LABEL[pins.vintage.mode]} · {pins.vintage.publication_version}
      </Badge>
      <Badge>时点 {PIN_MODE_LABEL[pins.clock.mode]}</Badge>
    </div>
  );
}

/**
 * 工作台: ask the agent (or pick a certified unit when no agent is configured) and work the card
 * on the stage — re-run, compare, drill in, save with pins, or certify it as an official unit.
 */
export function StudioPage({
  search,
  onSearchChange,
}: {
  search: StudioSearch;
  onSearchChange: (next: StudioSearch) => void;
}): ReactElement {
  const context = useQuery(studioContextQueryOptions);
  const session = useQuery(sessionQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const agentEnabled = context.data?.agent_enabled ?? false;
  const contextReady = context.data !== undefined;

  const runUnit = useRunUnitMutation();
  const runArtifact = useRunArtifactMutation();
  const [stage, setStage] = useState<CrystalBoxPayload | null>(null);
  const [pins, setPins] = useState<ResolvedPins | null>(null);
  const [handoff, setHandoff] = useState<CrystalAgentHandoff | null>(null);
  const [draft, setDraft] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [launching, setLaunching] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const showCard = useCallback(
    (payload: CrystalBoxPayload, resolved: ResolvedPins | null = null) => {
      setStage(payload);
      setPins(resolved);
    },
    [],
  );

  const { mutate: mutateUnit } = runUnit;
  const { mutate: mutateArtifact } = runArtifact;

  const launchUnit = useCallback(
    (unitId: string, onRun?: (payload: CrystalBoxPayload) => void) => {
      setLaunching(unitId);
      setLaunchError(null);
      mutateUnit(
        { unit_id: unitId },
        {
          onSuccess: (payload) => {
            showCard(payload);
            onRun?.(payload);
          },
          onError: (error) => setLaunchError(errorText(error) ?? "运行官方积木失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [mutateUnit, showCard],
  );

  useEffect(() => {
    if (search.unit) launchUnit(search.unit);
  }, [search.unit, launchUnit]);

  // A fork waits for the studio context: with an agent the card becomes the derivation's base.
  useEffect(() => {
    if (!search.fork || !contextReady) return;
    launchUnit(search.fork, (payload) => {
      if (!agentEnabled) return;
      setHandoff(agentHandoff(payload));
      setDraft(FORK_PROMPT);
    });
  }, [search.fork, contextReady, agentEnabled, launchUnit]);

  const launchArtifact = useCallback(
    (artifactId: string) => {
      setLaunching(artifactId);
      setLaunchError(null);
      mutateArtifact(
        { artifact_id: artifactId },
        {
          onSuccess: (result) => showCard(result.payload, result.resolved_pins),
          onError: (error) => setLaunchError(errorText(error) ?? "打开已存卡片失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [mutateArtifact, showCard],
  );

  useEffect(() => {
    if (search.artifact) launchArtifact(search.artifact);
  }, [search.artifact, launchArtifact]);

  function askAgent(next: CrystalAgentHandoff): void {
    if (!agentEnabled) {
      toastManager.add({ type: "info", title: "未配置内置智能体，无法在工作台内追问" });
      return;
    }
    setHandoff(next);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
      <aside className="flex min-h-80 flex-col overflow-hidden rounded-xl border border-trans-10 bg-surface-primary lg:h-full lg:w-96 lg:shrink-0">
        {context.isPending ? (
          <LoadingMark className="py-16" />
        ) : agentEnabled ? (
          <AgentChatPanel
            draft={draft}
            handoff={handoff}
            onCard={(payload) => showCard(payload)}
            onDraftChange={setDraft}
            onHandoffClear={() => setHandoff(null)}
            onSessionChange={(id) => onSearchChange(id ? { session: id } : {})}
            sessionId={search.session}
          />
        ) : (
          <QuickLauncher
            onRun={(unitId) => launchUnit(unitId)}
            onRunArtifact={(artifactId) => launchArtifact(artifactId)}
            runningId={launching}
          />
        )}
      </aside>

      <main
        aria-label="卡片舞台"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto"
      >
        {launchError ? (
          <Alert variant="error">
            <AlertTitle>{launchError}</AlertTitle>
          </Alert>
        ) : null}
        {launching && !stage ? <LoadingMark className="py-24" /> : null}
        {stage ? (
          <LiveCard
            footer={
              <div className="flex flex-wrap items-center justify-between gap-2">
                {pins ? <PinsLine pins={pins} /> : <span />}
                <div className="flex items-center gap-2">
                  <Button onClick={() => setSaveOpen(true)} size="xs" variant="secondary">
                    <BookmarkPlusIcon aria-hidden="true" />
                    存为卡片
                  </Button>
                  {isAdmin && stage.trust_badge !== "certified" ? (
                    <Button onClick={() => setCrystallizeOpen(true)} size="xs" variant="secondary">
                      <ShieldCheckIcon aria-hidden="true" />
                      凝结为官方积木
                    </Button>
                  ) : null}
                </div>
              </div>
            }
            key={stage.run_id}
            onAskAgent={agentEnabled ? askAgent : undefined}
            onPayloadChange={(payload) => showCard(payload)}
            payload={stage}
          />
        ) : !launching ? (
          <EmptyPanel
            description={
              agentEnabled
                ? "在左侧向智能体提问，分析结果会以卡片形式出现在这里。"
                : "从左侧选择一个官方积木开始。"
            }
            icon={<SparklesIcon />}
            text="还没有卡片"
          />
        ) : null}
        {stage ? (
          <>
            <SaveArtifactDialog onOpenChange={setSaveOpen} open={saveOpen} payload={stage} />
            {isAdmin ? (
              <CrystallizeDialog
                onOpenChange={setCrystallizeOpen}
                open={crystallizeOpen}
                payload={stage}
              />
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}

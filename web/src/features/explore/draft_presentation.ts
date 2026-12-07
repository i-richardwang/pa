import {
  reconcilePresentation,
  type ChannelPool,
  type Presentation,
  type PresentationType,
} from "@pa/semantic";
import { setDraftPresentation } from "./draft_query";
import type { WorkbenchDraft } from "./draft_types";

export function switchPresentationType(
  current: Presentation,
  nextType: PresentationType,
  pool: ChannelPool,
): Presentation {
  return reconcilePresentation(
    current.type === nextType ? current : { type: nextType, preferences: current.preferences },
    pool,
  );
}

// 总计属于表格查询，切换图型时须同步更新查询定义。
export function setDraftPresentationType(
  draft: WorkbenchDraft,
  nextType: PresentationType,
  pool: ChannelPool,
): WorkbenchDraft {
  const { summary: _summary, ...withoutSummary } = draft.query;
  return setDraftPresentation(
    { ...draft, query: nextType === "table" ? draft.query : withoutSummary },
    switchPresentationType(draft.presentation, nextType, pool),
  );
}

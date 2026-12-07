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

// 总计行只在表格里显示，改为图表时一并关闭总计，查询不带看不见的设置。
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

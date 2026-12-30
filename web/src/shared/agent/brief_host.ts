import type { RecordCell } from "@pa/kernel/protocol";
import type { BriefOrigin } from "./brief_board";

/** What the surface around a conversation does with the things its briefs lead to. */
export interface BriefHost {
  /** Only a settled result visible beside the conversation. */
  adjacentRun?: string;
  adjacentRecords?: RecordCell[];
  /** A board beside the thread can display different data from its original answer. */
  adjacentBoard?: string;
  origin?: BriefOrigin;
  unsavedBoard?: string;
  /** Opens a card where its controls can be used. Edits there make new runs; the brief keeps its own. */
  inspect: (runId: string, records?: RecordCell[]) => void;
  /** Goes to a page of the console. */
  navigate: (href: string) => void;
}

export const PROPOSAL_STATE = {
  pending: "待确认",
  executing: "正在执行",
  executed: "已完成",
  dismissed: "已忽略",
  expired: "已失效",
} as const;

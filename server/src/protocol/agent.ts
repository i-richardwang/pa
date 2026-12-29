import type {
  CanonicalHybridUnit,
  CardPayload,
  Definition,
  DefinitionDiff,
  MetricRef,
  MetricSql,
  TrustBadge,
} from "@pa/kernel/protocol";
import { IdentSchema, isAttribution } from "@pa/kernel/protocol";
import { z } from "zod";
import type { PinModes } from "./artifacts.ts";
import {
  boardLayout,
  MAX_BOARD_TILES,
  BoardLayoutSchema,
  type BoardLayout,
  type BoardPreset,
  type BoardVisibility,
} from "./boards.ts";
import type { CertificationEvidence } from "./workspace.ts";

type AgentToolStatus = "running" | "succeeded" | "failed";
export type TurnStatus = "running" | "completed" | "failed" | "cancelled";

/** One step of how an assistant turn got to its answer. Never carries tool arguments or results. */
export type TraceStep =
  | { kind: "narration"; text: string }
  | {
      kind: "tool";
      call_id: string;
      tool: string;
      title: string;
      status: AgentToolStatus;
      /** How long the call took; absent while it runs. */
      duration_ms?: number;
      /** The proposal recording a write, including one authorized in advance. */
      proposal_id?: string;
    };

export interface ClarificationOption {
  label: string;
  /** What choosing the option asks. */
  prompt: string;
}
/** A question the turn ended with instead of an answer. */
export interface Clarification {
  question: string;
  options: ClarificationOption[];
}

export const RecordCellSchema = z.strictObject({
  measure: IdentSchema,
  row: z.union([z.int().nonnegative(), z.literal("overall")]),
});
export type RecordCell = z.infer<typeof RecordCellSchema>;
export const RecordCellsSchema = RecordCellSchema.array().min(1);

/** A card a turn shows. The browser opens its data itself, under the permissions of that moment. */
export interface TurnCard {
  run_id: string;
  records?: RecordCell[];
  /** The card an attribution explains, for a surface that opens cards only. */
  base_run_id?: string;
  view_unsupported?: true;
  title: string;
  trust_badge: TrustBadge;
  /** Rows of a query's card, dimensions of an attribution. */
  row_count: number;
}

export function canReplayBriefCard(payload: CardPayload): boolean {
  return !isAttribution(payload) && (!payload.comparison || !!payload.view_spec.compare_to);
}

/** Private working copies can accept in-place edits. Sharing and finalization end that scope. */
export function isWorkingCopy(board: {
  visibility: BoardVisibility;
  preset: BoardPreset;
}): boolean {
  return board.visibility === "private" && board.preset === "dashboard";
}

export type ProposalEffect = "mutate" | "destructive";
/** `expired` can no longer be confirmed: it waited too long, or its execution was interrupted. */
export type ProposalStatus = "pending" | "executing" | "executed" | "dismissed" | "expired";

/** What whoever approves a write may still word differently. */
export type EditableField = "title" | "description";

interface ChangeBase {
  /** Covers everything the write depends on and stores: an equal digest promises an equal write. */
  digest: string;
  effect: ProposalEffect;
  /** The name of what the write creates or changes. */
  title: string;
  editable: readonly EditableField[];
}
/** How a view follows what it was saved from; one that fits neither intent says each pin. */
export type ViewFollows = { follows: "live" | "pinned" } | ({ follows: "custom" } & PinModes);
/** What a view asks to open in, with the plot summary when it opens a chart. */
export interface ViewOpening {
  view: "chart" | "table" | "kpi";
  summary?: string;
}
export interface TextRevision {
  tile_id: string;
  paragraph: number;
  before: string;
  after: string;
}
export type BoardViewChange = {
  kind: "view";
  title: string;
  view_id?: string;
  run_id?: string;
  opens?: ViewOpening;
} & ViewFollows;
export type BoardTileChange = BoardViewChange | { kind: "markdown"; content: string };
export interface ViewReplacement {
  tile_id: string;
  position: number;
  before: BoardViewChange;
  after: BoardViewChange;
}
export interface BoardOrderItem {
  tile_id: string;
  title: string;
  from: number;
  to: number;
}
/** A write as it would happen now, resolved under its author's permissions but not carried out. */
export type WriteChange = ChangeBase &
  (
    | {
        kind: "metric.define";
        /** A new version of the author's own metric `metric_id`, instead of a new one. */
        revised: boolean;
        metric_id?: string;
        domain?: string;
        description?: string;
        head: CanonicalHybridUnit;
        sql?: MetricSql;
        reading: Definition;
        /** Against the version the author revises. */
        revision_diff?: DefinitionDiff;
        /** Against the official metric it derives from. */
        parent_diff?: DefinitionDiff;
      }
    | {
        kind: "metric.certify";
        subject: MetricRef;
        as: { id: string; version: string; title: string; domain?: string; description?: string };
        head: CanonicalHybridUnit;
        sql?: MetricSql;
        reading: Definition;
        /** Against the official metric it derives from. */
        diff?: DefinitionDiff;
        /** What it is certified on: the figures submitted, each of which held, and its own. */
        evidence: CertificationEvidence[];
      }
    | ({
        kind: "view.save";
        run_id: string;
        source_title: string;
        description?: string;
        visibility: BoardVisibility;
        /** True when saving explicitly dropped a non-persistable diagnostic comparison. */
        comparison_dropped?: true;
        /** Left out where the result decides how the view opens. */
        opens?: ViewOpening;
      } & ViewFollows)
    | ({
        kind: "board.write";
        board_title: string;
        preset: BoardPreset;
        layout_mode?: BoardLayout;
        visibility: BoardVisibility;
        description?: string;
        /**
         * The write puts text on a shared board: its title and description when it creates one, and
         * any text tile. Every reader sees that text as written, whatever data they may query.
         */
        unscoped_text?: true;
      } & (
        | { mode: "create" | "add_tile"; board_id?: string; tiles: BoardTileChange[] }
        | {
            mode: "edit_text" | "revise";
            replacements?: ViewReplacement[];
            order?: BoardOrderItem[];
            board_id: string;
            revision: number;
            tiles: (TextRevision & { kind: "paragraph"; position: number })[];
          }
      ))
    | {
        kind: "archive";
        target_kind: "view" | "board";
        target_id: string;
        target_title: string;
        consequences: string[];
      }
    | { kind: "freeze"; board_id: string; board_title: string; consequences: string[] }
  );

/** A write in one line, for where the change itself is not at hand. */
export function writeHeadline(change: WriteChange): string {
  switch (change.kind) {
    case "metric.define":
      return `${change.revised ? "修订" : "新建"}个人指标「${change.title}」`;
    case "metric.certify":
      return `发布为官方指标「${change.title}」`;
    case "view.save":
      return `存为视图「${change.title}」`;
    case "board.write": {
      const kind = boardLayout(change) === "document" ? "报告" : "看板";
      if (change.mode === "revise") {
        if (!change.replacements?.length && !change.order && change.tiles.length) {
          return `改写「${change.title}」的${change.tiles.length === 1 ? "" : ` ${change.tiles.length} 段`}正文`;
        }
        const changes = [
          ...(change.tiles.length ? ["改写正文"] : []),
          ...(change.replacements?.length ? ["替换视图"] : []),
          ...(change.order ? ["调整顺序"] : []),
        ];
        return `「${change.title}」${changes.join("、")}`;
      }
      if (change.mode === "edit_text")
        return `改写「${change.title}」的${change.tiles.length === 1 ? "" : ` ${change.tiles.length} 段`}正文`;
      return change.mode === "create"
        ? `新建${kind}「${change.title}」`
        : `向${kind}「${change.title}」添加 ${change.tiles.length} 项`;
    }
    case "archive":
      return `归档${change.target_kind === "view" ? "视图" : "看板"}「${change.title}」`;
    case "freeze":
      return `定稿「${change.title}」`;
  }
}

/**
 * A write the model asked for, which runs only once the user confirms it. What was asked for stays
 * with the server: `change` tells it as the reader may see it now, and only while it is pending.
 */
export interface AgentProposal {
  id: string;
  turn_id: number;
  tool: string;
  effect: ProposalEffect;
  /** The write in one line, as proposed or as its user last confirmed it; so is `digest`. */
  title: string;
  digest: string;
  /** What confirming a pending proposal would do now. */
  change?: WriteChange;
  /** `change` is no longer the one `digest` stands for. */
  changed?: true;
  /** Why a pending proposal can no longer be carried out. */
  unavailable_reason?: string;
  status: ProposalStatus;
  /** Identifiers of what the execution created or changed. */
  result?: Record<string, string>;
  /** Why the last execution failed; the proposal is then pending again. */
  error_message?: string;
  created_at: string;
  resolved_at?: string;
}

/** A suggested question and the card operation it describes. */
export type LegalFollowup = { run_id: string; label: string; prompt: string } & (
  | { kind: "group_by"; group_by: string[] }
  | { kind: "compare_to"; compare_to: "yoy" | "mom" }
  | { kind: "baseline" }
  | { kind: "explain" }
);

export interface TurnError {
  code: string;
  message: string;
}

export interface AgentSessionRecord {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

/** A turn as its session shows it. */
export interface AgentTurnView {
  id: number;
  role: "user" | "assistant";
  /** What the user wrote, or the answer in Markdown. */
  content: string;
  created_at: string;
  /** Names sent alongside this question, without internal handles or model messages. */
  attachments?: string[];
  status?: TurnStatus;
  error?: TurnError;
  trace?: TraceStep[];
  cards?: TurnCard[];
  proposals?: AgentProposal[];
  clarification?: Clarification;
  /** Offered on the session's last answer only. */
  followups?: LegalFollowup[];
}

export interface AgentSessionView extends AgentSessionRecord {
  turns: AgentTurnView[];
  /** Nothing of the session may be read or continued under the reader's current permissions. */
  locked?: true;
  locked_reason?: string;
}

/** What starting a turn answers with; the turn then runs whether or not anyone follows it. */
export interface AgentTurnReceipt {
  session_id: string;
  title: string;
  turn_id: number;
  status: TurnStatus;
}

const turnId = z.int().positive();
/**
 * Parts of a conversation's answers to keep as a board, in reading order. They are named, never
 * quoted: the server reads their text and cards from the session itself.
 */
export const crystallizeBriefInput = z.strictObject({
  session_id: z.uuid(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  preset: z.enum(["dashboard", "report"]),
  layout_mode: BoardLayoutSchema.optional(),
  visibility: z.enum(["private", "shared"]),
  items: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("prose"), turn_id: turnId }),
        z.strictObject({
          kind: z.literal("card"),
          turn_id: turnId,
          run_id: z.string().min(1).max(200),
          save_title: z.string().trim().min(1).max(200).optional(),
          description: z.string().max(2000).optional(),
          /** How the saved view follows its data; by default as the board's preset does. */
          intent: z.enum(["live", "snapshot"]).optional(),
        }),
      ]),
    )
    .min(1)
    .max(MAX_BOARD_TILES),
});
export type CrystallizeBriefInput = z.output<typeof crystallizeBriefInput>;

/**
 * Everything an agent turn streams to the browser; tool progress never carries arguments or SQL,
 * and a card is only named. Text is the answer unless `narration` files it under the trace.
 */
export type AgentEvent =
  | { type: "text_delta"; delta: string }
  | { type: "narration" }
  | {
      type: "tool_status";
      call_id: string;
      tool: string;
      title: string;
      status: AgentToolStatus;
      /** Set once the call has ended. */
      duration_ms?: number;
    }
  | ({ type: "card_ref" } & TurnCard)
  | { type: "proposal"; proposal: AgentProposal }
  | ({ type: "clarification" } & Clarification)
  | { type: "turn_state"; turn_id: number; status: TurnStatus }
  /** The turn as its session shows it, which replaces everything streamed before. */
  | { type: "snapshot"; turn: AgentTurnView }
  | { type: "error"; code: string; message: string }
  | { type: "done"; session_id: string };

/** An event of a followed turn; resuming after `seq` continues with the next one. */
export type AgentStreamEvent = AgentEvent & { seq?: number };

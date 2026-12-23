import { CardPayloadSchema, TrustBadgeSchema } from "@pa/kernel/protocol";
import type {
  AgentEvent,
  AgentStreamEvent,
  AgentTurnReceipt,
  AgentTurnView,
} from "@pa/server/console-protocol";
import { z } from "zod";
import { AppClientError, parseAppErrorPayload } from "./errors";

const TURNS_PATH = "/api/agent/turns";
/** Pause before each reconnect; any event received starts the count over. */
const RECONNECT_DELAYS_MS = [400, 1000, 2000, 4000];
/** How often a turn that another process runs is read again. */
const SNAPSHOT_POLL_MS = 1500;

export type MentionKind = "metric" | "view" | "board" | "source" | "term";

/** What the page and the user point the turn at; the server checks every id before using it. */
interface AgentTurnContext {
  run_id?: string;
  board_id?: string;
  unit_id?: string;
  mentions?: { kind: MentionKind; id: string }[];
}

export interface AgentTurnRequest {
  session_id?: string;
  message: string;
  /** Sending the same key again answers with the turn it already started. */
  idempotency_key: string;
  handoff?: { run_id: string };
  context?: AgentTurnContext;
}

const id = z.string().min(1);
const turnId = z.number().int().positive();
const status = z.enum(["running", "completed", "failed", "cancelled"]);
const toolStatus = z.enum(["running", "succeeded", "failed"]);
const options = z.array(z.strictObject({ label: z.string(), prompt: z.string() }));
const duration = z.number().int().min(0).optional();
const span = { start: z.number().int().min(0), end: z.number().int().min(0) };
const cell = z.strictObject({
  row_index: z.number().int().min(0).optional(),
  col_key: id,
  comparison: z.enum(["reference_value", "diff", "pct_change"]).optional(),
});

const block = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("prose"),
    markdown: z.string(),
    citations: z.array(z.strictObject({ evidence_id: id, offset: z.number().int().min(0) })),
    numbers: z.array(
      z.discriminatedUnion("status", [
        z.strictObject({
          ...span,
          status: z.literal("verified"),
          evidence_id: id,
          cell: cell.optional(),
        }),
        z.strictObject({ ...span, status: z.literal("unverified") }),
      ]),
    ),
  }),
  z.strictObject({ kind: z.literal("exhibit"), evidence_id: id }),
  z.strictObject({ kind: z.literal("proposal"), proposal_id: id }),
  z.strictObject({ kind: z.literal("clarification"), question: z.string(), options }),
]);

const traceStep = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("reasoning"), text: z.string() }),
  z.strictObject({ kind: z.literal("narration"), text: z.string() }),
  z.strictObject({
    kind: z.literal("tool"),
    call_id: id,
    tool: id,
    title: z.string(),
    status: toolStatus,
    duration_ms: duration,
    evidence_id: id.optional(),
    proposal_id: id.optional(),
  }),
]);

const card = z.discriminatedUnion("unavailable", [
  z.strictObject({
    run_id: id,
    unavailable: z.literal(false),
    stale_publication: z.boolean().optional(),
    payload: CardPayloadSchema,
  }),
  z.strictObject({ run_id: id, unavailable: z.literal(true), reason: z.string() }),
]);

const proposal = z.strictObject({
  id,
  turn_id: turnId,
  tool: id,
  effect: z.enum(["mutate", "destructive"]),
  title: z.string(),
  preview: z.array(z.strictObject({ label: z.string(), value: z.string() })),
  input: z.record(z.string(), z.unknown()),
  status: z.enum(["pending", "executing", "executed", "dismissed", "expired"]),
  result: z.record(z.string(), z.string()).optional(),
  error_message: z.string().optional(),
  created_at: z.string(),
  resolved_at: z.string().optional(),
});

const step = { run_id: id, label: z.string(), prompt: z.string() };
const followup = z.discriminatedUnion("kind", [
  z.strictObject({ ...step, kind: z.literal("group_by"), group_by: z.array(id) }),
  z.strictObject({ ...step, kind: z.literal("compare_to"), compare_to: z.enum(["yoy", "mom"]) }),
  z.strictObject({ ...step, kind: z.literal("baseline") }),
  z.strictObject({ ...step, kind: z.literal("explain") }),
]);

const turn: z.ZodType<AgentTurnView> = z.strictObject({
  id: turnId,
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  created_at: z.string(),
  cards: z.array(card),
  redacted: z.boolean().optional(),
  status: status.optional(),
  error: z.strictObject({ code: id, message: z.string() }).optional(),
  trace: z.array(traceStep).optional(),
  brief: z.array(block).optional(),
  evidence: z
    .array(
      z.strictObject({
        evidence_id: id,
        run_id: id,
        base_run_id: id.optional(),
        title: z.string(),
        trust_badge: TrustBadgeSchema,
        row_count: z.number().int().min(0),
        presented: z.boolean(),
      }),
    )
    .optional(),
  proposals: z.array(proposal).optional(),
  followups: z.array(followup).optional(),
});

const AgentEventSchema: z.ZodType<AgentEvent> = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("session"), session_id: id, title: z.string() }),
  z.strictObject({ type: z.literal("reasoning_delta"), delta: z.string() }),
  z.strictObject({ type: z.literal("text_delta"), delta: z.string() }),
  z.discriminatedUnion("kind", [
    z.strictObject({ type: z.literal("step_classified"), kind: z.literal("trace") }),
    z.strictObject({
      type: z.literal("step_classified"),
      kind: z.literal("brief"),
      blocks: z.array(block),
    }),
  ]),
  z.strictObject({
    type: z.literal("tool_status"),
    call_id: id,
    tool: id,
    title: z.string(),
    status: toolStatus,
    duration_ms: duration,
  }),
  z.strictObject({ type: z.literal("evidence"), evidence_id: id, run_id: id }),
  z.strictObject({ type: z.literal("card"), run_id: id, payload: CardPayloadSchema }),
  z.strictObject({ type: z.literal("exhibit"), evidence_id: id, card }),
  z.strictObject({ type: z.literal("proposal"), proposal }),
  z.strictObject({ type: z.literal("clarification"), question: z.string(), options }),
  z.strictObject({ type: z.literal("turn_state"), turn_id: turnId, status }),
  z.strictObject({ type: z.literal("snapshot"), turn }),
  z.strictObject({ type: z.literal("error"), code: id, message: z.string() }),
  z.strictObject({
    type: z.literal("done"),
    session_id: id.optional(),
    run_ids: z.array(z.string()),
  }),
]);

const ReceiptSchema: z.ZodType<AgentTurnReceipt> = z.strictObject({
  session_id: id,
  title: z.string(),
  turn_id: turnId,
  status,
});

function parseFrame(frame: string): AgentStreamEvent | null {
  let type = "";
  let seq: number | undefined;
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) type = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    else if (/^id:\s*\d+\s*$/.test(line)) seq = Number(line.slice(3));
  }
  if (!type || data.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(data.join("\n"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if ("type" in record && record.type !== type) return null;
    const validated = AgentEventSchema.safeParse({ ...record, type });
    if (!validated.success) return null;
    return seq === undefined ? validated.data : { ...validated.data, seq };
  } catch {
    return null;
  }
}

/** Complete `id:` / `event:` / `data:` frames of an SSE buffer, plus the unterminated tail. */
export function parseSseFrames(buffer: string): { events: AgentStreamEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const frames = normalized.split("\n\n");
  const rest = frames.pop() ?? "";
  return {
    events: frames.flatMap((frame) => {
      const event = parseFrame(frame);
      return event ? [event] : [];
    }),
    rest,
  };
}

async function refusal(response: Response): Promise<AppClientError> {
  const body: unknown = await response.json().catch(() => null);
  const payload = parseAppErrorPayload(body) ?? {
    code: "INTERNAL_ERROR" as const,
    message: "AI 助手暂时不可用，请稍后重试",
  };
  return new AppClientError(payload, response.status);
}

async function postTurn(path: string, body?: unknown): Promise<AgentTurnReceipt> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw await refusal(response);
  const receipt = ReceiptSchema.safeParse(await response.json().catch(() => null));
  if (!receipt.success)
    throw new AppClientError({ code: "INTERNAL_ERROR", message: "AI 助手返回了无法识别的结果" });
  return receipt.data;
}

/** Starts a turn, which then runs on the server whether or not anyone follows it. */
export const startAgentTurn = (input: AgentTurnRequest): Promise<AgentTurnReceipt> =>
  postTurn(TURNS_PATH, input);

/** Stops a running turn, which keeps what it has produced. */
export const cancelAgentTurn = (id: number): Promise<AgentTurnReceipt> =>
  postTurn(`${TURNS_PATH}/${id}/cancel`);

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal?.addEventListener("abort", end, { once: true });
  });
}

async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<AgentStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const { events, rest } = parseSseFrames(buffer + decoder.decode(value, { stream: true }));
      buffer = rest;
      yield* events;
    }
    if (buffer.trim()) yield* parseSseFrames(`${buffer}\n\n`).events;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/**
 * Follows a turn from the event after `afterSeq` until `done`, or until `signal` aborts; leaving
 * never stops the turn. A dropped connection resumes after the last event received. A turn that
 * another process runs has no events to follow: it is read again until it has ended.
 */
export async function followAgentTurn(
  id: number,
  {
    afterSeq = 0,
    signal,
    onEvent,
  }: { afterSeq?: number; signal?: AbortSignal; onEvent: (event: AgentStreamEvent) => void },
): Promise<void> {
  let after = afterSeq;
  let drops = 0;
  while (!signal?.aborted) {
    let running = false;
    try {
      const response = await fetch(`${TURNS_PATH}/${id}/stream?after_seq=${after}`, {
        credentials: "include",
        headers: { Accept: "text/event-stream" },
        signal,
      });
      if (!response.ok || !response.body) throw await refusal(response);
      for await (const event of events(response.body)) {
        if (signal?.aborted) return;
        drops = 0;
        if (event.seq !== undefined) after = event.seq;
        running = event.type === "snapshot" && event.turn.status === "running";
        onEvent(event);
        if (event.type === "done") return;
      }
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof AppClientError && error.status < 500) throw error;
    }
    const wait = running ? SNAPSHOT_POLL_MS : RECONNECT_DELAYS_MS[drops++];
    if (wait === undefined)
      throw new AppClientError(
        { code: "INTERNAL_ERROR", message: "与 AI 助手的连接已中断，请刷新后查看结果" },
        502,
      );
    await pause(wait, signal);
  }
}

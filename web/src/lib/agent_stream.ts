import { type OrgScope, CrystalBoxPayloadSchema } from "@pa/kernel/protocol";
import type { AgentEvent } from "@pa/server/console-protocol";
import { z } from "zod";
import { AppClientError, parseAppErrorPayload } from "./errors";

const AGENT_STREAM_PATH = "/api/agent/stream";

type AgentTurnRequest = {
  session_id?: string;
  message: string;
  handoff?: { run_id: string; org_override?: OrgScope };
};

const AgentEventSchema: z.ZodType<AgentEvent> = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("session"),
    session_id: z.string().min(1),
    title: z.string(),
  }),
  z.strictObject({
    type: z.literal("text_delta"),
    delta: z.string(),
  }),
  z.strictObject({
    type: z.literal("tool_status"),
    call_id: z.string().min(1),
    tool: z.string().min(1),
    title: z.string(),
    status: z.enum(["running", "succeeded", "failed"]),
  }),
  z.strictObject({
    type: z.literal("card"),
    run_id: z.string().min(1),
    payload: CrystalBoxPayloadSchema,
  }),
  z.strictObject({
    type: z.literal("error"),
    code: z.string().min(1),
    message: z.string(),
  }),
  z.strictObject({
    type: z.literal("done"),
    session_id: z.string().min(1).optional(),
    run_ids: z.array(z.string()),
  }),
]);

function parseFrame(frame: string): AgentEvent | null {
  let type = "";
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) type = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (!type || data.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(data.join("\n"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if ("type" in record && record.type !== type) return null;
    const validated = AgentEventSchema.safeParse({ ...record, type });
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

/** Complete `event:` / `data:` frames of an SSE buffer, plus the unterminated tail. */
export function parseSseFrames(buffer: string): { events: AgentEvent[]; rest: string } {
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

/**
 * Streams one agent turn. Failures before the stream opens or unexpected EOF without `done`
 * surface as `AppClientError`; failures inside the turn arrive as `error` events followed by `done`.
 */
export async function streamAgentTurn(
  request: AgentTurnRequest,
  { signal, onEvent }: { signal?: AbortSignal; onEvent: (event: AgentEvent) => void },
): Promise<void> {
  const response = await fetch(AGENT_STREAM_PATH, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok || !response.body) {
    const body: unknown = await response.json().catch(() => null);
    const payload = parseAppErrorPayload(body) ?? {
      code: "INTERNAL_ERROR" as const,
      message: "AI 助手暂时不可用，请稍后重试",
    };
    throw new AppClientError(payload, response.status);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let sawDone = false;
  const emit = (event: AgentEvent) => {
    if (event.type === "done") sawDone = true;
    onEvent(event);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const { events, rest } = parseSseFrames(buffer + value);
    buffer = rest;
    for (const event of events) emit(event);
  }
  if (buffer.trim()) {
    const { events } = parseSseFrames(`${buffer}\n\n`);
    for (const event of events) emit(event);
  }
  if (!sawDone && !signal?.aborted) {
    throw new AppClientError(
      { code: "INTERNAL_ERROR", message: "AI 助手流式连接异常中断，请重试" },
      502,
    );
  }
}

import type { AgentEvent, CrystalAgentHandoff } from "@pa/kernel/protocol";
import { AppClientError, parseAppErrorPayload } from "./errors";

export const AGENT_STREAM_PATH = "/api/agent/stream";

export type AgentTurnRequest = {
  session_id?: string;
  message: string;
  handoff?: CrystalAgentHandoff;
};

const AGENT_EVENT_TYPES = new Set<AgentEvent["type"]>([
  "session",
  "text_delta",
  "tool_status",
  "card",
  "error",
  "done",
]);

function parseFrame(frame: string): AgentEvent | null {
  let type = "";
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) type = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (!AGENT_EVENT_TYPES.has(type as AgentEvent["type"]) || data.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(data.join("\n"));
    if (typeof parsed !== "object" || parsed === null) return null;
    return { ...(parsed as object), type } as AgentEvent;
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
 * Streams one agent turn. Failures before the stream opens surface as `AppClientError`;
 * failures inside the turn arrive as `error` events followed by `done`.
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
      message: "智能体暂时不可用，请稍后重试",
    };
    throw new AppClientError(payload, response.status);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const { events, rest } = parseSseFrames(buffer + value);
    buffer = rest;
    for (const event of events) onEvent(event);
  }
  const { events } = parseSseFrames(`${buffer}\n\n`);
  for (const event of events) onEvent(event);
}

import type { AgentStreamEvent } from "../protocol/agent.ts";

/**
 * One `text/event-stream` frame. The event name mirrors `type` for `EventSource` listeners, and the
 * id is what they send back as `Last-Event-ID`.
 */
export function formatSseEvent({ seq, ...event }: AgentStreamEvent): string {
  const id = seq === undefined ? "" : `id: ${seq}\n`;
  return `${id}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Streams agent events as SSE. `events` runs under a signal that aborts with `upstream` or when the
 * client drops the response body. A generator cannot be closed while a step of it is pending, so
 * the abort must come first: it ends that step.
 */
export function streamAgentResponse(
  events: (signal: AbortSignal) => AsyncIterable<AgentStreamEvent>,
  upstream?: AbortSignal,
): Response {
  const dropped = new AbortController();
  const signal = upstream ? AbortSignal.any([upstream, dropped.signal]) : dropped.signal;
  const iterator = events(signal)[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (dropped.signal.aborted) return;
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(formatSseEvent(next.value)));
    },
    async cancel() {
      dropped.abort();
      await iterator.return?.();
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

import type { AgentEvent } from "../protocol/agent.ts";

/** One `text/event-stream` frame; the event name mirrors `type` for `EventSource` listeners. */
export function formatSseEvent(event: AgentEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Streams agent events as SSE. `events` runs under a signal that aborts with `upstream` or when the
 * client drops the response body. A generator cannot be closed while a step of it is pending, so
 * the abort must come first: it ends that step, and the turn then persists what it produced.
 */
export function streamAgentResponse(
  events: (signal: AbortSignal) => AsyncIterable<AgentEvent>,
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

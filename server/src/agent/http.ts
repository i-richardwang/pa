import type { AgentEvent } from "@pa/kernel/protocol";

/** One `text/event-stream` frame; the event name mirrors `type` for `EventSource` listeners. */
export function formatSseEvent(event: AgentEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Streams agent events as SSE. Cancelling the response body (client disconnect) closes the event
 * iterator, which aborts the model request and persists whatever the turn produced so far.
 */
export function streamAgentResponse(events: AsyncIterable<AgentEvent>): Response {
  const iterator = events[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(formatSseEvent(next.value)));
    },
    async cancel() {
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

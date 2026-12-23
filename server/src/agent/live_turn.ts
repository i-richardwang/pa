import type { AgentEvent } from "../protocol/agent.ts";

/**
 * An event as the running turn keeps it. Cards are kept by id only: each delivery resolves them
 * under its reader's permissions at that moment.
 */
export type LiveEvent =
  | Exclude<AgentEvent, { type: "session" | "card" | "exhibit" | "snapshot" | "done" }>
  | { type: "card"; run_id: string }
  | { type: "exhibit"; evidence_id: string; run_id: string };

/**
 * What a running turn has streamed so far. Events number from 1 in the order they happened, and any
 * number of readers follow them, each from the event it saw last.
 */
export class LiveTurn {
  private readonly log: LiveEvent[] = [];
  private readonly waiting = new Set<() => void>();
  private ended = false;

  publish(event: LiveEvent): void {
    this.log.push(event);
    this.wake();
  }

  end(): void {
    this.ended = true;
    this.wake();
  }

  /** Events after `after` until the turn ends or `signal` aborts; deltas a reader missed arrive joined. */
  async *follow(
    after: number,
    signal?: AbortSignal,
  ): AsyncGenerator<{ seq: number; event: LiveEvent }> {
    let seq = Math.min(after, this.log.length);
    while (!signal?.aborted) {
      const event = this.log[seq];
      if (!event) {
        if (this.ended) return;
        await this.change(signal);
        continue;
      }
      seq++;
      if (event.type !== "text_delta" && event.type !== "reasoning_delta") {
        yield { seq, event };
        continue;
      }
      let { delta } = event;
      for (let next = this.log[seq]; next?.type === event.type; next = this.log[seq]) {
        delta += (next as typeof event).delta;
        seq++;
      }
      yield { seq, event: { type: event.type, delta } };
    }
  }

  private wake(): void {
    for (const resume of this.waiting) resume();
    this.waiting.clear();
  }

  private change(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const resume = () => {
        signal?.removeEventListener("abort", resume);
        this.waiting.delete(resume);
        resolve();
      };
      this.waiting.add(resume);
      signal?.addEventListener("abort", resume, { once: true });
    });
  }
}

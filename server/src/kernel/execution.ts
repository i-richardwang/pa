import { kernelErrors } from "./errors.ts";

export type AuditChannel = "mcp" | "agent" | "web";

/**
 * How one caller action runs. The action creates one envelope and hands that same object to every
 * kernel call it makes, so they share its cancellation, budget and single audit entry.
 */
export interface ExecutionEnvelope {
  signal?: AbortSignal;
  /** Budget of one DuckDB query, queueing included; the kernel default applies when absent. */
  timeoutMs?: number;
  /** Rows one card may materialize; only ever lowers the kernel cap. */
  maxRows?: number;
  channel?: AuditChannel;
  /** Set by the first audit boundary the action crosses; boundaries inside it record nothing. */
  audited?: boolean;
}

/** A cancelled request surfaces as its signal's reason, never as a service failure. */
export const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");

export const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
export const DEFAULT_QUERY_CONCURRENCY = 4;
export const DEFAULT_QUERY_QUEUE = 32;

export interface ExecutionGateOptions {
  queryTimeoutMs?: number;
  maxConcurrentQueries?: number;
  maxQueuedQueries?: number;
}

/**
 * Admission control for DuckDB work: a bounded number of queries run at once, a bounded number
 * wait in arrival order, and each gets a deadline that interrupts it.
 */
export class ExecutionGate {
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  private readonly queue: number;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(options: ExecutionGateOptions = {}) {
    this.timeoutMs = options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
    this.concurrency = options.maxConcurrentQueries ?? DEFAULT_QUERY_CONCURRENCY;
    this.queue = options.maxQueuedQueries ?? DEFAULT_QUERY_QUEUE;
  }

  /** Runs `work` in a slot; its signal aborts on the caller's cancellation or the deadline. */
  async run<T>(envelope: ExecutionEnvelope, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const timeoutMs = envelope.timeoutMs ?? this.timeoutMs;
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = envelope.signal ? AbortSignal.any([envelope.signal, deadline]) : deadline;
    try {
      await this.acquire(signal);
      try {
        return await work(signal);
      } finally {
        this.release();
      }
    } catch (error) {
      if (isAbort(error) && deadline.aborted && !envelope.signal?.aborted)
        throw kernelErrors.timeout(timeoutMs);
      throw error;
    }
  }

  private acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.active < this.concurrency) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waiting.length >= this.queue) throw kernelErrors.busy();
    return new Promise((resolve, reject) => {
      const admit = () => {
        signal.removeEventListener("abort", leave);
        resolve();
      };
      const leave = () => {
        this.waiting.splice(this.waiting.indexOf(admit), 1);
        reject(signal.reason);
      };
      signal.addEventListener("abort", leave, { once: true });
      this.waiting.push(admit);
    });
  }

  /** A finished query hands its slot to the longest waiter, so the active count never dips. */
  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
}

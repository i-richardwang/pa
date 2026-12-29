import type { ActionEnvelope } from "../platform/audit.ts";
import type { RuntimeLifecycle } from "../platform/lifecycle.ts";
import { kernelErrors } from "./errors.ts";

/** The time all queries of one action share, as the size it started with and when it runs out. */
interface ActionBudget {
  readonly ms: number;
  /** On the `performance.now()` clock. */
  readonly deadline: number;
}

/**
 * How one caller action runs. The action creates one envelope and hands that same object, or one
 * budgeted from it, to every kernel call it makes, so they share its cancellation, its time and its
 * single audit entry.
 */
export interface ExecutionEnvelope extends ActionEnvelope {
  /** Budget of one DuckDB query, queueing included; the kernel default applies when absent. */
  readonly timeoutMs?: number;
  /** Rows one card may materialize; only ever lowers the kernel cap. */
  readonly maxRows?: number;
  /** Set by `ExecutionGate.budgeted`; no query of the action outlives it. */
  readonly budget?: ActionBudget;
}

const actions = new WeakMap<ExecutionEnvelope, ExecutionEnvelope>();
/** The envelope the caller's action created, which stands for that action. */
export const actionOf = (envelope: ExecutionEnvelope): ExecutionEnvelope =>
  actions.get(envelope) ?? envelope;

/** A cancelled request surfaces as its signal's reason, never as a service failure. */
export const isAbort = (error: unknown): error is Error =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");

const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
const DEFAULT_QUERY_CONCURRENCY = 4;
const DEFAULT_QUERY_QUEUE = 32;
/** An action of many queries gets the time of this many, however many it runs. */
const ACTION_BUDGET_QUERIES = 4;

export function actionBudgetMs(queryTimeoutMs = DEFAULT_QUERY_TIMEOUT_MS): number {
  return queryTimeoutMs * ACTION_BUDGET_QUERIES;
}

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
  private readonly lifecycle: RuntimeLifecycle;
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  private readonly queue: number;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(lifecycle: RuntimeLifecycle, options: ExecutionGateOptions = {}) {
    this.lifecycle = lifecycle;
    this.timeoutMs = options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
    this.concurrency = options.maxConcurrentQueries ?? DEFAULT_QUERY_CONCURRENCY;
    this.queue = options.maxQueuedQueries ?? DEFAULT_QUERY_QUEUE;
  }

  /** `envelope` with one deadline for every query run under it; an enclosing budget stays in force. */
  budgeted(envelope: ExecutionEnvelope): ExecutionEnvelope {
    if (envelope.budget) return envelope;
    const ms = actionBudgetMs(envelope.timeoutMs ?? this.timeoutMs);
    const derived = { ...envelope, budget: { ms, deadline: performance.now() + ms } };
    actions.set(derived, actionOf(envelope));
    return derived;
  }

  /** Queueing and execution share cancellation by the caller, the deadline and shutdown. */
  run<T>(envelope: ExecutionEnvelope, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return this.lifecycle.run(() => this.execute(envelope, work));
  }

  private async execute<T>(
    envelope: ExecutionEnvelope,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { budget, signal: caller } = envelope;
    const own = envelope.timeoutMs ?? this.timeoutMs;
    const left = budget ? budget.deadline - performance.now() : Infinity;
    const timedOut = () => kernelErrors.timeout(budget && left < own ? budget.ms : own);
    caller?.throwIfAborted();
    if (left <= 0) throw timedOut();
    const deadline = AbortSignal.timeout(Math.ceil(Math.min(own, left)));
    const signal = this.lifecycle.signalFor(caller, deadline);
    try {
      await this.acquire(signal);
      try {
        signal.throwIfAborted();
        return await work(signal);
      } finally {
        this.release();
      }
    } catch (error) {
      if (isAbort(error) && deadline.aborted && signal.reason === deadline.reason) throw timedOut();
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
        const place = this.waiting.indexOf(admit);
        if (place >= 0) this.waiting.splice(place, 1);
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

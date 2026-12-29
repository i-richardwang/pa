import { AsyncLocalStorage } from "node:async_hooks";

export const DEFAULT_SETTLE_TIMEOUT_MS = 5_000;

export function shutdownError() {
  return new DOMException("Runtime is shutting down", "AbortError");
}

export async function within(work: Promise<unknown>, ms: number): Promise<void> {
  const timeout = Promise.withResolvers<void>();
  const timer = setTimeout(timeout.resolve, Math.max(0, ms));
  try {
    await Promise.race([work, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** One admission boundary for work sharing the same databases, including work past a response. */
export class RuntimeLifecycle {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly active = new Set<Promise<void>>();
  private readonly scope = new AsyncLocalStorage<{ active: boolean }>();
  private draining?: Promise<void>;

  signalFor(...signals: (AbortSignal | undefined)[]) {
    return AbortSignal.any([this.signal, ...signals.filter((s) => s !== undefined)]);
  }

  async run<T>(work: () => T | Promise<T>): Promise<T> {
    if (!this.scope.getStore()?.active) this.signal.throwIfAborted();
    // Register every call so async work outliving its parent scope still blocks drain.
    const done = Promise.withResolvers<void>();
    const token = { active: true };
    this.active.add(done.promise);
    try {
      return await this.scope.run(token, work);
    } finally {
      token.active = false;
      this.active.delete(done.promise);
      done.resolve();
    }
  }

  drain(timeoutMs = DEFAULT_SETTLE_TIMEOUT_MS): Promise<void> {
    if (!this.draining) {
      this.draining = this.settle(timeoutMs);
      this.controller.abort(shutdownError());
    }
    return this.draining;
  }

  private async settle(timeoutMs: number) {
    if (!this.active.size) return;
    await within(Promise.all(this.active), timeoutMs);
  }
}

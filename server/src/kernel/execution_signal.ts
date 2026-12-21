import { AsyncLocalStorage } from "node:async_hooks";

/** The caller's cancellation signal for the kernel work in flight; aborting it interrupts DuckDB. */
export const toolSignal = new AsyncLocalStorage<AbortSignal | undefined>();

/** A cancelled request surfaces as its signal's reason, never as a service failure. */
export const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");

import { EngineError, QueryTimeoutError } from "./errors.ts";

export function createAdmission(maxActive: number, maxExports: number, maxQueue: number) {
  let active = 0,
    exports = 0,
    closed = false;
  const drained = Promise.withResolvers<void>();
  type Waiter = { exporting: boolean; grant(): void; reject(error: Error): void };
  const queue: Waiter[] = [];
  const available = (exporting: boolean) =>
    active < maxActive && (!exporting || exports < maxExports);
  function reserve(exporting: boolean) {
    active++;
    if (exporting) exports++;
    return () => {
      active--;
      if (exporting) exports--;
      while (!closed) {
        const next = queue.find((w) => available(w.exporting));
        if (!next) break;
        next.grant();
      }
      if (closed && !active) drained.resolve();
    };
  }
  return {
    async enter(deadline: number, exporting: boolean, signal?: AbortSignal) {
      if (closed) throw new EngineError(503, "Engine closed");
      if (signal?.aborted || Date.now() >= deadline) throw new QueryTimeoutError();
      if (available(exporting)) return reserve(exporting);
      if (queue.length >= maxQueue) throw new EngineError(429, "Query engine busy");
      return new Promise<() => void>((resolve, reject) => {
        function remove() {
          queue.splice(queue.indexOf(waiter), 1);
          clearTimeout(timer);
          signal?.removeEventListener("abort", expire);
        }
        const waiter: Waiter = {
          exporting,
          grant() {
            remove();
            if (Date.now() >= deadline) reject(new QueryTimeoutError());
            else resolve(reserve(exporting));
          },
          reject(e) {
            remove();
            reject(e);
          },
        };
        const expire = () => waiter.reject(new QueryTimeoutError());
        const timer = Number.isFinite(deadline)
          ? setTimeout(expire, deadline - Date.now())
          : undefined;
        queue.push(waiter);
        signal?.addEventListener("abort", expire, { once: true });
      });
    },
    close() {
      closed = true;
      for (const waiter of [...queue]) waiter.reject(new EngineError(503, "Engine closed"));
      if (!active) drained.resolve();
      return drained.promise;
    },
  };
}

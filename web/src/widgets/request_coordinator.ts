export type RequestToken = number;

export type RequestHandle = {
  token: RequestToken;
  signal: AbortSignal;
};

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

export function createRequestCoordinator() {
  let revision = 0;
  let closed = false;
  let activeController: AbortController | null = null;

  const abortActive = (): void => {
    if (!activeController) return;
    const controller = activeController;
    activeController = null;
    if (!controller.signal.aborted) controller.abort();
  };

  const invalidate = (): void => {
    revision += 1;
    abortActive();
  };

  const begin = (): RequestHandle | null => {
    if (closed) return null;
    revision += 1;
    abortActive();
    const controller = new AbortController();
    activeController = controller;
    return { token: revision, signal: controller.signal };
  };

  const isCurrent = (handle: RequestHandle | RequestToken): boolean => {
    const token = typeof handle === "number" ? handle : handle.token;
    return !closed && token === revision;
  };

  const close = (): void => {
    closed = true;
    invalidate();
  };

  return {
    begin,
    invalidate,
    isCurrent,
    close,
    isClosed: () => closed,
  };
}

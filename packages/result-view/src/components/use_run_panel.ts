import { readerError } from "./reader_error.ts";
import { useEffect, useRef, useState } from "react";

type Panel<T> = {
  scope: string;
  target?: string;
  open: boolean;
  loading: boolean;
  data?: T;
  error?: string;
};

/** A panel opened on request: fetched on first opening, then kept for the same run and target. */
export function useRunPanel<T>(runId: string, failure: string, target?: string) {
  const scope = JSON.stringify([runId, target]);
  const [state, setState] = useState<Panel<T> | null>(null);
  const request = useRef<AbortController | null>(null);
  const retry = useRef<() => void>(() => {});
  if (state && state.scope !== scope) setState(null);
  const current = state?.scope === scope ? state : null;
  const { open = false, loading = false, data, error } = current ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: 运行或默认归因指标变化时中止在途请求
  useEffect(() => () => request.current?.abort(), [scope]);
  async function load(fetch: (signal: AbortSignal) => Promise<T>, requested = target) {
    retry.current = () => load(fetch, requested);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setState({ scope, target: requested, open: true, loading: true });
    try {
      const data = await fetch(signal);
      if (!signal.aborted) setState({ scope, target: requested, open: true, loading: false, data });
    } catch (reason) {
      if (!signal.aborted)
        setState({
          scope,
          target: requested,
          open: true,
          loading: false,
          error: readerError(reason, failure),
        });
    }
  }
  function toggle(fetch: (signal: AbortSignal) => Promise<T>) {
    if (!open && !data) return load(fetch);
    request.current?.abort();
    setState(
      current?.target === target ? { scope, target, open: !open, loading: false, data } : null,
    );
  }
  return { open, loading, data, error, load, toggle, retry: () => retry.current() };
}

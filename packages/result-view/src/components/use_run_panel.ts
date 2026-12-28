import { readerError } from "./reader_error.ts";
import { useEffect, useRef, useState } from "react";

type Panel<T> = {
  runId: string;
  open: boolean;
  loading: boolean;
  data?: T;
  error?: string;
};

/** A panel opened on request: fetched on first opening, then kept for the same run. */
export function useRunPanel<T>(runId: string, failure: string) {
  const [state, setState] = useState<Panel<T> | null>(null);
  const request = useRef<AbortController | null>(null);
  if (state && state.runId !== runId) setState(null);
  const { open = false, loading = false, data, error } = state ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换运行时中止在途请求
  useEffect(() => () => request.current?.abort(), [runId]);
  async function load(fetch: (signal: AbortSignal) => Promise<T>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setState({ runId, open: true, loading: true });
    try {
      const data = await fetch(signal);
      if (!signal.aborted) setState({ runId, open: true, loading: false, data });
    } catch (reason) {
      if (!signal.aborted)
        setState({
          runId,
          open: true,
          loading: false,
          error: readerError(reason, failure),
        });
    }
  }
  function toggle(fetch: (signal: AbortSignal) => Promise<T>) {
    if (!open && !data) return load(fetch);
    request.current?.abort();
    setState({ runId, open: !open, loading: false, data });
  }
  return { open, loading, data, error, toggle, retry: load };
}

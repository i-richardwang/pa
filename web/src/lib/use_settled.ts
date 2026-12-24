import { useEffect, useState } from "react";

/**
 * `value` once it has stood still for `ms`, and nothing while it is changing. The first value there
 * is counts at once: only edits of one are worth waiting for. Values are told apart as JSON.
 */
export function useSettled<T>(value: T | undefined, ms: number): T | undefined {
  const key = value === undefined ? "" : JSON.stringify(value);
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    if (key === settled) return;
    if (!key || !settled) {
      setSettled(key);
      return;
    }
    const timer = setTimeout(() => setSettled(key), ms);
    return () => clearTimeout(timer);
  }, [key, settled, ms]);
  return key === settled ? value : undefined;
}

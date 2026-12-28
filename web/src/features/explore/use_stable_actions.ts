import { useRef, useState } from "react";

// biome-ignore lint/suspicious/noExplicitAny: 只约束每个成员是函数，参数由各自的声明决定
type Actions = Record<string, (...args: any[]) => unknown>;

/**
 * The same functions for as long as the component lives, each calling its latest version. What is
 * published to the shell is then published again only when what it shows has changed.
 */
export function useStableActions<T extends Actions>(actions: T): T {
  const latest = useRef(actions);
  latest.current = actions;
  const [stable] = useState(
    () =>
      Object.fromEntries(
        Object.keys(actions).map((name) => [
          name,
          (...args: unknown[]) => latest.current[name]!(...args),
        ]),
      ) as T,
  );
  return stable;
}

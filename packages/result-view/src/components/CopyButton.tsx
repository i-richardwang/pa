import { useLayoutEffect, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { quietButton } from "./control_kit.tsx";

export function CopyButton({
  name,
  text,
  copyText,
}: {
  name: string;
  text: () => string;
  copyText: NonNullable<CardHost["copyText"]>;
}) {
  const value = text();
  const [receipt, setReceipt] = useState<{ ok: boolean; id: number } | null>(null);
  const copied = receipt?.ok ?? null;
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 复制内容变化时清除上一份内容的回执
  useLayoutEffect(() => {
    setReceipt(null);
    return () => {
      attempt.current++;
      clearTimeout(timer.current);
    };
  }, [value]);

  async function copy() {
    const current = ++attempt.current;
    let ok = false;
    try {
      ok = await copyText(value);
    } catch {
      // 宿主异常可能包含原文，只展示通用失败提示。
    }
    if (current !== attempt.current) return;
    clearTimeout(timer.current);
    setReceipt({ ok, id: current });
    timer.current = setTimeout(() => setReceipt(null), 2000);
  }

  const label = `复制${name}`;
  return (
    <>
      <button
        type="button"
        aria-label={label}
        data-copied={copied || undefined}
        title={copied === false ? "复制失败，请检查剪贴板权限" : label}
        className={`${quietButton} inline-grid items-center pointer-coarse:min-h-9 whitespace-nowrap`}
        onClick={() => void copy()}
      >
        <span
          className={
            copied === null ? "col-start-1 row-start-1" : "invisible col-start-1 row-start-1"
          }
        >
          {label}
        </span>
        {copied !== null && (
          <span aria-hidden="true" className="col-start-1 row-start-1">
            {copied ? "已复制" : "复制失败"}
          </span>
        )}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied && <span key={receipt?.id}>已复制{name}</span>}
      </span>
      <span className="sr-only" aria-live="assertive">
        {copied === false && <span key={receipt?.id}>复制失败，请检查剪贴板权限</span>}
      </span>
    </>
  );
}

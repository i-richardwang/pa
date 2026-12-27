import { useRef, useEffect, useState, type ReactNode } from "react";
import { tag } from "./control_kit.tsx";

const LIT_MS = 2000;

export function CodeStep({
  step,
  sent,
  marked,
  focus = true,
  children,
}: {
  step: string;
  sent?: object;
  marked: boolean;
  focus?: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const [lit, setLit] = useState(false);
  useEffect(() => {
    if (!sent) return;
    if (focus) {
      root.current?.scrollIntoView({ block: "nearest" });
      root.current?.focus({ preventScroll: true });
    }
    setLit(true);
    const timer = setTimeout(() => setLit(false), LIT_MS);
    return () => {
      clearTimeout(timer);
      setLit(false);
    };
  }, [sent, focus]);
  return (
    <span
      ref={root}
      tabIndex={-1}
      data-step={step}
      data-highlighted={lit || undefined}
      className={`relative -mx-1.5 block rounded-sm pl-1.5 outline-none transition-colors duration-500 data-highlighted:bg-highlight-surface data-highlighted:duration-0 ${marked ? "pr-16" : "pr-1.5"}`}
    >
      {marked && (
        <span
          role="note"
          aria-label="有改动"
          className={`absolute top-px right-1.5 select-none font-sans ${tag} before:content-[attr(aria-label)]`}
        />
      )}
      {children}
    </span>
  );
}

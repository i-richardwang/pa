import * as React from "react";

// 局域网 HTTP 等非安全上下文无 Clipboard API，需保留 execCommand 回退。
function fallbackCopy(value: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const previous = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.readOnly = true;
  textarea.tabIndex = -1;
  textarea.style.cssText = "position:fixed;inset:0;opacity:0;pointer-events:none";
  try {
    document.body.appendChild(textarea);
    textarea.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus({ preventScroll: true });
  }
}

export async function copyText(value: string): Promise<boolean> {
  if (typeof window === "undefined" || !value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // 浏览器可能拒绝读取 clipboard 属性或写入。
  }
  return fallbackCopy(value);
}

export function useCopyToClipboard(value: string, onResult: (ok: boolean) => void) {
  const [isCopied, setCopied] = React.useState(false);
  const attempt = React.useRef(0);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 复制内容变化时清除上一份内容的回执
  React.useLayoutEffect(() => {
    setCopied(false);
    return () => {
      attempt.current++;
      clearTimeout(timer.current);
    };
  }, [value]);

  async function copyToClipboard() {
    const current = ++attempt.current;
    const ok = await copyText(value);
    if (current !== attempt.current) return;
    clearTimeout(timer.current);
    setCopied(ok);
    if (ok) timer.current = setTimeout(() => setCopied(false), 2000);
    onResult(ok);
  }

  return { copyToClipboard, isCopied };
}

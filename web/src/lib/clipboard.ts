// 局域网 HTTP 等非安全上下文无 Clipboard API，需保留 execCommand 回退。
import * as React from "react";

function fallbackCopy(value: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

export async function copyText(value: string): Promise<boolean> {
  if (typeof window === "undefined" || !value) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      return fallbackCopy(value);
    }
  }
  return fallbackCopy(value);
}

export function useCopyToClipboard({
  timeout = 2000,
  onCopy,
}: {
  timeout?: number;
  onCopy?: () => void;
} = {}): { copyToClipboard: (value: string) => void; isCopied: boolean } {
  const [isCopied, setIsCopied] = React.useState(false);
  const timeoutIdRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const markCopied = React.useCallback((): void => {
    if (timeoutIdRef.current) clearTimeout(timeoutIdRef.current);
    setIsCopied(true);
    onCopy?.();
    if (timeout !== 0) {
      timeoutIdRef.current = setTimeout(() => {
        setIsCopied(false);
        timeoutIdRef.current = null;
      }, timeout);
    }
  }, [onCopy, timeout]);

  const copyToClipboard = React.useCallback(
    (value: string): void => {
      if (typeof window === "undefined" || !value) return;
      void copyText(value).then((ok) => {
        if (ok) markCopied();
      });
    },
    [markCopied],
  );

  React.useEffect(() => {
    return (): void => {
      if (timeoutIdRef.current) clearTimeout(timeoutIdRef.current);
    };
  }, []);

  return { copyToClipboard, isCopied };
}

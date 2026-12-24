import { useState } from "react";
import type { CardHost } from "../card_host.ts";
import { quietButton } from "./control_kit.tsx";

/** Copies one thing and says on itself whether that went through. */
export function CopyButton({
  name,
  text,
  copyText,
}: {
  name: string;
  text: () => string;
  copyText: NonNullable<CardHost["copyText"]>;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <button
      type="button"
      className={quietButton}
      onClick={() => void copyText(text()).then(setCopied, () => setCopied(false))}
    >
      {copied === null ? `复制${name}` : copied ? `已复制${name}` : "复制失败，请检查剪贴板权限"}
    </button>
  );
}

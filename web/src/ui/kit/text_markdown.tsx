// 禁止引入 rehype-raw 等原生 HTML 渲染插件：文本瓦片跨成员展示，开启原生 HTML 会导致存储型 XSS。
import type * as React from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "#/lib/cn";

const SAFE_PROTOCOL = /^(?:https?:|mailto:)/i;
const EXTERNAL_HTTP = /^https?:\/\//i;
const RELATIVE_URL = /^(?:\/(?!\/)|\.\/|\.\.\/|#|\?)/;

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) out += input[i];
  }
  return out;
}

export function sanitizeMarkdownUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  const normalized = stripControlChars(trimmed).replace(/\s+/g, "");
  if (RELATIVE_URL.test(trimmed)) return trimmed;
  const colon = normalized.indexOf(":");
  if (colon === -1) return trimmed;
  const firstSlash = normalized.search(/[/?#]/);
  if (firstSlash !== -1 && firstSlash < colon) return trimmed;
  return SAFE_PROTOCOL.test(normalized) ? trimmed : "";
}

const components: Components = {
  h1: ({ node: _n, ...p }) => <h3 className="mt-3 mb-1 font-medium text-base first:mt-0" {...p} />,
  h2: ({ node: _n, ...p }) => <h4 className="mt-3 mb-1 font-medium text-sm first:mt-0" {...p} />,
  h3: ({ node: _n, ...p }) => <h5 className="mt-2 mb-1 font-medium text-sm first:mt-0" {...p} />,
  h4: ({ node: _n, ...p }) => <h6 className="mt-2 mb-1 font-medium text-sm first:mt-0" {...p} />,
  p: ({ node: _n, ...p }) => (
    <p className="my-1 text-sm leading-relaxed first:mt-0 last:mb-0" {...p} />
  ),
  ul: ({ node: _n, ...p }) => <ul className="my-1 list-disc pl-5 text-sm" {...p} />,
  ol: ({ node: _n, ...p }) => <ol className="my-1 list-decimal pl-5 text-sm" {...p} />,
  li: ({ node: _n, ...p }) => <li className="my-0.5" {...p} />,
  a: ({ node: _n, href, target: _target, rel: _rel, children, ...p }) => {
    const safeHref = href ? sanitizeMarkdownUrl(href) : "";
    if (!safeHref) {
      return <span className="text-pa-muted">{children}</span>;
    }
    const external = EXTERNAL_HTTP.test(safeHref);
    return (
      <a
        className="text-pa-ink underline underline-offset-2"
        {...p}
        href={safeHref}
        rel={external ? "noopener noreferrer" : undefined}
        target={external ? "_blank" : undefined}
      >
        {children}
      </a>
    );
  },
  strong: ({ node: _n, ...p }) => <strong className="font-semibold" {...p} />,
  em: ({ node: _n, ...p }) => <em className="italic" {...p} />,
  code: ({ node: _n, ...p }) => (
    <code className="rounded bg-pa-surface px-1 py-0.5 font-mono text-[0.8em]" {...p} />
  ),
  pre: ({ node: _n, ...p }) => (
    <pre
      className="my-2 overflow-x-auto rounded bg-pa-surface p-2 text-xs [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-xs"
      {...p}
    />
  ),
  blockquote: ({ node: _n, ...p }) => (
    <blockquote className="my-2 border-pa-muted/30 border-l-2 pl-3 text-pa-muted" {...p} />
  ),
  table: ({ node: _n, ...p }) => <table className="my-2 w-full border-collapse text-sm" {...p} />,
  th: ({ node: _n, ...p }) => (
    <th className="border border-pa-line px-2 py-1 text-left font-medium" {...p} />
  ),
  td: ({ node: _n, ...p }) => <td className="border border-pa-line px-2 py-1" {...p} />,
  hr: ({ node: _n, ...p }) => <hr className="my-3 border-pa-line" {...p} />,
};

export function TextMarkdown({
  md,
  className,
}: {
  md: string;
  className?: string;
}): React.ReactElement {
  if (!md.trim()) {
    return <p className={cn("text-pa-muted text-sm italic", className)}>（空文本）</p>;
  }
  return (
    <div className={cn("text-pa-fg", className)}>
      <Markdown
        components={components}
        remarkPlugins={[remarkGfm]}
        urlTransform={sanitizeMarkdownUrl}
      >
        {md}
      </Markdown>
    </div>
  );
}

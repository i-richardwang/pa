// 禁止引入 rehype-raw 等原生 HTML 渲染插件：文本瓦片跨成员展示，开启原生 HTML 会导致存储型 XSS。
import { createContext, use, type ReactElement, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "#/lib/cn";
import { type MarkRange, remarkMarks } from "./markdown_marks";

const SAFE_PROTOCOL = /^(?:https?:\/\/|mailto:)/i;
const EXTERNAL_HTTP = /^https?:\/\//i;
const RELATIVE_URL = /^(?:\/|\.\/|\.\.\/|#|\?)/;
// 浏览器把开头的 `//` 当作外部主机，反斜杠与正斜杠等价，并忽略其间的控制字符。
const PROTOCOL_RELATIVE = /^[\\/]{2}/;

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) out += input[i];
  }
  return out;
}

export function sanitizeMarkdownUrl(rawUrl: string): string {
  const clean = stripControlChars(rawUrl).trim();
  if (!clean) return "";
  const normalized = clean.replace(/\s+/g, "");
  if (PROTOCOL_RELATIVE.test(normalized)) return "";
  if (RELATIVE_URL.test(clean)) return clean;
  const colon = normalized.indexOf(":");
  if (colon === -1) return clean;
  const firstSlash = normalized.search(/[/?#]/);
  if (firstSlash !== -1 && firstSlash < colon) return clean;
  return SAFE_PROTOCOL.test(clean) ? clean : "";
}

const link = (allowExternal: boolean): Components["a"] =>
  function MarkdownLink({ node: _n, href, target: _target, rel: _rel, children, ...p }) {
    const safeHref = href ? sanitizeMarkdownUrl(href) : "";
    const external = EXTERNAL_HTTP.test(safeHref);
    const outbound = SAFE_PROTOCOL.test(safeHref);
    if (!safeHref || (outbound && !allowExternal)) {
      return <span className="text-secondary">{children}</span>;
    }
    return (
      <a
        className="text-primary underline underline-offset-2"
        {...p}
        href={safeHref}
        rel={external ? "noopener noreferrer" : undefined}
        target={external ? "_blank" : undefined}
      >
        {children}
      </a>
    );
  };

/** A place in the text to decorate; `render` receives the text of a range, and nothing at a point. */
export interface TextMark extends MarkRange {
  render: (text: ReactNode) => ReactNode;
}
const Marks = createContext<readonly TextMark[]>([]);

/** The only source of `span` elements is `remarkMarks`: Markdown has none, and raw HTML stays text. */
const MarkedText: Components["span"] = ({ node, children }) => {
  const mark = use(Marks)[Number(node?.properties.dataMark)];
  return <>{mark ? mark.render(children) : children}</>;
};

const components: Components = {
  span: MarkedText,
  h1: ({ node: _n, ...p }) => <h3 className="mt-3 mb-1 font-book text-base first:mt-0" {...p} />,
  h2: ({ node: _n, ...p }) => <h4 className="mt-3 mb-1 font-book text-xs first:mt-0" {...p} />,
  h3: ({ node: _n, ...p }) => <h5 className="mt-2 mb-1 font-book text-xs first:mt-0" {...p} />,
  h4: ({ node: _n, ...p }) => <h6 className="mt-2 mb-1 font-book text-xs first:mt-0" {...p} />,
  p: ({ node: _n, ...p }) => (
    <p className="my-1 text-xs leading-relaxed first:mt-0 last:mb-0" {...p} />
  ),
  ul: ({ node: _n, ...p }) => <ul className="my-1 list-disc pl-5 text-xs" {...p} />,
  ol: ({ node: _n, ...p }) => <ol className="my-1 list-decimal pl-5 text-xs" {...p} />,
  li: ({ node: _n, ...p }) => <li className="my-0.5" {...p} />,
  a: link(true),
  // 图片一经渲染就会请求其地址，文本作者可借地址带出内容，因此只显示占位文字。
  img: ({ alt }) => (
    <span className="text-2xs text-secondary">{alt ? `[图片：${alt}]` : "[图片]"}</span>
  ),
  strong: ({ node: _n, ...p }) => <strong className="font-medium" {...p} />,
  em: ({ node: _n, ...p }) => <em className="italic" {...p} />,
  code: ({ node: _n, ...p }) => (
    <code className="rounded bg-trans-5 px-1 py-0.5 font-mono text-[0.8em]" {...p} />
  ),
  pre: ({ node: _n, ...p }) => (
    <pre
      className="my-2 overflow-x-auto rounded bg-trans-5 p-2 text-2xs [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-2xs"
      {...p}
    />
  ),
  blockquote: ({ node: _n, ...p }) => (
    <blockquote className="my-2 border-secondary/30 border-l-2 pl-3 text-secondary" {...p} />
  ),
  table: ({ node: _n, ...p }) => (
    <div className="my-2 w-full overflow-x-auto">
      <table className="w-full border-collapse text-xs" {...p} />
    </div>
  ),
  th: ({ node: _n, ...p }) => (
    <th className="whitespace-nowrap border border-trans-10 px-2 py-1 text-left font-book" {...p} />
  ),
  td: ({ node: _n, ...p }) => <td className="min-w-24 border border-trans-10 px-2 py-1" {...p} />,
  hr: ({ node: _n, ...p }) => <hr className="my-3 border-trans-10" {...p} />,
};

const internalLinksOnly: Components = { ...components, a: link(false) };

export function TextMarkdown({
  md,
  className,
  allowExternalLinks = true,
  marks,
}: {
  md: string;
  className?: string;
  /** 以 `md` 的字符偏移定位的标注，只作用于解析后的文字，不会改变 Markdown 结构。 */
  marks?: readonly TextMark[];
  /** 关闭后外部网址只显示文字，用于作者不可信的文本，如模型输出。 */
  allowExternalLinks?: boolean;
}): ReactElement {
  if (!md.trim()) {
    return <p className={cn("text-secondary text-xs italic", className)}>（空文本）</p>;
  }
  const markdown = (
    <Markdown
      components={allowExternalLinks ? components : internalLinksOnly}
      remarkPlugins={
        marks?.length ? [remarkGfm, [remarkMarks, { marks, source: md }]] : [remarkGfm]
      }
      urlTransform={sanitizeMarkdownUrl}
    >
      {md}
    </Markdown>
  );
  return (
    <div className={cn("text-primary", className)}>
      {marks?.length ? <Marks value={marks}>{markdown}</Marks> : markdown}
    </div>
  );
}

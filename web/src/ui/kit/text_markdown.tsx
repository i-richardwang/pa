import { periodsInText } from "@pa/kernel/protocol";
// 禁止引入 rehype-raw 等原生 HTML 渲染插件：文本瓦片跨成员展示，开启原生 HTML 会导致存储型 XSS。
import { createContext, use, type ReactElement, type ReactNode } from "react";
import Markdown, { type Components, type Options } from "react-markdown";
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
      return <>{children}</>;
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
  const marks = use(Marks);
  if (node?.properties.dataKeep) return <span className="whitespace-nowrap">{children}</span>;
  const mark = marks[Number(node?.properties.dataMark)];
  return <>{mark ? mark.render(children) : children}</>;
};

/** Characters a table cell keeps on one line. */
const SHORT_CELL = 8;
type HastNode = { type: string; value?: string; children?: readonly unknown[] };
const lengthOf = (node: HastNode | undefined): number =>
  node?.type === "text"
    ? (node.value?.length ?? 0)
    : (node?.children ?? []).reduce((sum: number, child) => sum + lengthOf(child as HastNode), 0);

// Sizes follow the font size of the block, so that a tile and a page of prose share one rhythm.
const components: Components = {
  span: MarkedText,
  h1: ({ node: _n, ...p }) => (
    <h3 className="mt-6 mb-2 font-medium text-[1.2em] leading-snug" {...p} />
  ),
  h2: ({ node: _n, ...p }) => (
    <h4 className="mt-5 mb-2 font-medium text-[1.1em] leading-snug" {...p} />
  ),
  h3: ({ node: _n, ...p }) => <h5 className="mt-4 mb-1.5 font-medium" {...p} />,
  h4: ({ node: _n, ...p }) => <h6 className="mt-4 mb-1.5 font-medium" {...p} />,
  p: ({ node: _n, ...p }) => <p className="my-2.5 in-[li]:my-1" {...p} />,
  ul: ({ node: _n, ...p }) => (
    <ul className="my-2.5 list-disc pl-5 marker:text-tertiary in-[li]:my-1" {...p} />
  ),
  ol: ({ node: _n, ...p }) => (
    <ol
      className="my-2.5 list-decimal pl-5 marker:text-secondary marker:tabular-nums in-[li]:my-1"
      {...p}
    />
  ),
  li: ({ node: _n, ...p }) => <li className="my-1 pl-0.5" {...p} />,
  a: link(true),
  // 图片一经渲染就会请求其地址，文本作者可借地址带出内容，因此只显示占位文字。
  img: ({ alt }) => (
    <span className="text-2xs text-secondary">{alt ? `[图片：${alt}]` : "[图片]"}</span>
  ),
  strong: ({ node: _n, ...p }) => <strong className="font-medium" {...p} />,
  em: ({ node: _n, ...p }) => <em className="italic" {...p} />,
  code: ({ node: _n, ...p }) => (
    <code className="rounded bg-trans-5 px-1 py-0.5 font-mono text-[0.85em]" {...p} />
  ),
  pre: ({ node: _n, ...p }) => (
    <pre
      className="my-3 overflow-x-auto rounded-lg bg-trans-5 px-3 py-2.5 text-2xs leading-5 [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-2xs"
      {...p}
    />
  ),
  blockquote: ({ node: _n, ...p }) => (
    <blockquote className="my-3 border-trans-15 border-l-2 pl-3 text-secondary" {...p} />
  ),
  table: ({ node: _n, ...p }) => (
    <div className="pa-fade-x my-3 w-full overflow-x-auto">
      <table className="w-full border-collapse tabular-nums leading-5" {...p} />
    </div>
  ),
  th: ({ node: _n, ...p }) => (
    <th
      className="whitespace-nowrap border-trans-10 border-b py-1.5 pr-4 text-left font-book text-secondary last:pr-0 max-md:pr-3"
      {...p}
    />
  ),
  td: ({ node, ...p }) => (
    <td
      className={cn(
        "border-trans-10 border-b py-2 pr-4 align-top last:pr-0 in-[tr:last-child]:border-b-0 max-md:pr-3",
        // Chinese breaks between any two characters, so a cell left to itself shrinks to one.
        lengthOf(node) > SHORT_CELL ? "min-w-[8em]" : "whitespace-nowrap",
      )}
      {...p}
    />
  ),
  hr: ({ node: _n, ...p }) => <hr className="my-5 border-trans-10" {...p} />,
};

const internalLinksOnly: Components = { ...components, a: link(false) };

export function TextMarkdown({
  md,
  className,
  byModel = false,
  marks,
}: {
  md: string;
  className?: string;
  /** 以 `md` 的字符偏移定位的标注，只作用于解析后的文字，不会改变 Markdown 结构。 */
  marks?: readonly TextMark[];
  /** 模型写的文字：外部网址只显示文字，`2026-11` 这类时点写成 2026年11月。 */
  byModel?: boolean;
}): ReactElement {
  if (!md.trim()) {
    return <p className={cn("text-secondary text-xs italic", className)}>（空文本）</p>;
  }
  const plugins: NonNullable<Options["remarkPlugins"]> = [remarkGfm];
  if (marks?.length || byModel)
    plugins.push([
      remarkMarks,
      { marks: marks ?? [], source: md, ...(byModel && { reword: periodsInText }) },
    ]);
  const markdown = (
    <Markdown
      components={byModel ? internalLinksOnly : components}
      remarkPlugins={plugins}
      urlTransform={sanitizeMarkdownUrl}
    >
      {md}
    </Markdown>
  );
  return (
    <div
      className={cn(
        "break-words text-primary text-xs leading-[1.7] [&>:first-child]:mt-0 [&>:last-child]:mb-0",
        className,
      )}
    >
      {marks?.length ? <Marks value={marks}>{markdown}</Marks> : markdown}
    </div>
  );
}

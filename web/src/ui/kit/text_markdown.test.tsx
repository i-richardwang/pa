import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { sanitizeMarkdownUrl, TextMarkdown } from "./text_markdown.tsx";

const html = (md: string) => renderToStaticMarkup(<TextMarkdown md={md} />);

test("XSS：<script> 转义为文本，不生成脚本元素", () => {
  const out = html("正文\n\n<script>alert(1)</script>");
  expect(out).not.toContain("<script");
  expect(out).toContain("&lt;script&gt;");
});

test("XSS：<img onerror> 转义为文本，不生成带事件处理器的图片元素", () => {
  const out = html('<img src=x onerror="alert(1)">');
  expect(out).not.toContain("<img");
  expect(out).not.toContain('onerror="');
  expect(out).toContain("&lt;img");
});

test("XSS：javascript:/data:/vbscript: 等危险协议被过滤，不写入 href", () => {
  const jsOut = html("[点我](javascript:alert(1))");
  expect(jsOut).not.toContain("javascript:");
  expect(jsOut).not.toContain("href=");
  expect(jsOut).toContain("点我");

  expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBe("");
  expect(sanitizeMarkdownUrl("  JaVa\tScRiPt:alert(1)")).toBe("");
  expect(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBe("");
  expect(sanitizeMarkdownUrl("vbscript:msgbox(1)")).toBe("");
});

test("gfm：标题/列表/加粗/外链正确渲染，http(s) 链接强制新窗口 + noopener noreferrer", () => {
  const out = html(
    "# 标题\n\n- 甲\n- 乙\n\n**粗** 与 [x](https://example.com) 与 [y](http://a.test)",
  );
  expect(out).toContain("<h3");
  expect(out).not.toContain("<h1");
  expect(out).toContain("<li");
  expect(out).toContain("<strong");
  expect(out).toContain('href="https://example.com"');
  expect(out).toContain('href="http://a.test"');
  expect(out).toContain('target="_blank"');
  expect(out).toContain('rel="noopener noreferrer"');
});

test("相对链接保持可用，不强制新窗口", () => {
  const out = html("[看板](/boards/b1)");
  expect(out).toContain('href="/boards/b1"');
  expect(out).not.toContain('target="_blank"');
});

test("gfm：表格渲染为 table 结构", () => {
  const out = html("| 组织 | 人数 |\n| --- | --- |\n| A | 10 |");
  expect(out).toContain("<table");
  expect(out).toContain("<th");
  expect(out).toContain("<td");
});

test("空文本显示占位提示，不抛错", () => {
  expect(html("   ")).toContain("（空文本）");
});

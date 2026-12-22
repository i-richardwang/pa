import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { sanitizeMarkdownUrl, TextMarkdown } from "./text_markdown.tsx";

const html = (md: string, allowExternalLinks?: boolean) =>
  renderToStaticMarkup(<TextMarkdown allowExternalLinks={allowExternalLinks} md={md} />);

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
  expect(sanitizeMarkdownUrl("http:evil.com")).toBe("");
  expect(sanitizeMarkdownUrl("ht\ttps://example.com")).toBe("https://example.com");
  expect(sanitizeMarkdownUrl("ht tps://example.com")).toBe("");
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

test("协议相对地址会离开本站，连同反斜杠与控制字符变体一律拒绝", () => {
  for (const url of [
    "//evil.com",
    "///evil.com",
    "\t//evil.com",
    "/\t/evil.com",
    "/\n/evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "\\/evil.com",
    "\u0001//evil.com",
  ])
    expect([url, sanitizeMarkdownUrl(url)]).toEqual([url, ""]);
  const out = html("[官网](//evil.com)");
  expect(out).not.toContain("href=");
  expect(out).toContain("官网");
  for (const url of ["/boards", "./foo", "../foo", "#sec", "?tab=1", "https://example.com"])
    expect(sanitizeMarkdownUrl(url)).toBe(url);
});

test("相对链接保持可用，不强制新窗口", () => {
  const out = html("[看板](/boards/b1)");
  expect(out).toContain('href="/boards/b1"');
  expect(out).not.toContain('target="_blank"');
});

test("Markdown 图片只显示占位文字，不请求图片地址", () => {
  for (const [md, text] of [
    ["![x](https://evil.test/leak)", "[图片：x]"],
    ["![](https://evil.test/leak?d=secret)", "[图片]"],
    ["![y][ref]\n\n[ref]: https://evil.test/leak", "[图片：y]"],
    ["![站内](/logo.png)", "[图片：站内]"],
  ] as const) {
    const out = html(md);
    expect(out).not.toContain("<img");
    expect(out).not.toContain("evil.test");
    expect(out).toContain(text);
  }
});

test("关闭外部链接后外部网址与 mailto 只剩文字，站内链接照常可点", () => {
  const out = html(
    "[报告](https://evil.test/?d=secret) 与 https://auto.test/x 与 [发信](mailto:leak@evil.test?subject=secret) 与 [看板](/boards/b1)",
    false,
  );
  expect(out).not.toContain('href="http');
  expect(out).not.toContain('href="mailto:');
  expect(out).not.toContain("evil.test");
  expect(out).toContain('<span class="text-secondary">报告</span>');
  expect(out).toContain('<span class="text-secondary">https://auto.test/x</span>');
  expect(out).toContain('<span class="text-secondary">发信</span>');
  expect(out).toContain('href="/boards/b1"');
});

test("gfm：表格放在可横向滚动的容器里，单元格不会被挤成一字一行", () => {
  const out = html("| 组织 | 人数 |\n| --- | --- |\n| A | 10 |");
  expect(out).toMatch(/<div class="[^"]*overflow-x-auto[^"]*"><table/);
  expect(out).toMatch(/<th class="[^"]*whitespace-nowrap/);
  expect(out).toMatch(/<td class="[^"]*min-w-24/);
});

test("空文本显示占位提示，不抛错", () => {
  expect(html("   ")).toContain("（空文本）");
});

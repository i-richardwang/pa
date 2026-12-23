import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sanitizeMarkdownUrl, TextMarkdown } from "./text_markdown.tsx";

const html = (md: string, byModel?: boolean) =>
  renderToStaticMarkup(<TextMarkdown byModel={byModel} md={md} />);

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

test("模型写的文字里外部网址与 mailto 只剩文字，站内链接照常可点", () => {
  const out = html(
    "[报告](https://evil.test/?d=secret) 与 https://auto.test/x 与 [发信](mailto:leak@evil.test?subject=secret) 与 [看板](/boards/b1)",
    true,
  );
  expect(out).not.toContain('href="http');
  expect(out).not.toContain('href="mailto:');
  expect(out).not.toContain("evil.test");
  expect(out).toContain("报告 与 https://auto.test/x 与 发信 与");
  expect(out).toContain('href="/boards/b1"');
});

test("gfm：表格放在可横向滚动的容器里，单元格不会被挤成一字一行", () => {
  const out = html("| 组织 | 说明 |\n| --- | --- |\n| A | 华东区域主动离职较多 |");
  expect(out).toMatch(/<div class="[^"]*overflow-x-auto[^"]*"><table/);
  expect(out).toMatch(/<th class="[^"]*whitespace-nowrap/);
  expect(out).toMatch(/<td class="[^"]*whitespace-nowrap[^"]*">A</);
  expect(out).toMatch(/<td class="[^"]*min-w-\[8em\][^"]*">华东/);
});

test("空文本显示占位提示，不抛错", () => {
  expect(html("   ")).toContain("（空文本）");
});

/** Renders `md` with every `needle` wrapped in <mark> and a <sup> at each `points` offset. */
function marked(md: string, needles: string[], points: number[] = []): string {
  const ranges = needles.map((needle) => {
    const start = md.indexOf(needle);
    return { start, end: start + needle.length, render: (text: ReactNode) => <mark>{text}</mark> };
  });
  const at = points.map((start) => ({ start, end: start, render: () => <sup>1</sup> }));
  return renderToStaticMarkup(<TextMarkdown byModel marks={[...ranges, ...at]} md={md} />);
}

test("标注按源文偏移落在解析后的文字上，加粗、列表、引用与转义都不错位", () => {
  const md = "在职 **1,234** 人\\*，占 45%。\n  续行 88\n\n- 甲 7 项\n\n> 引文 5\n> 又 6 人";
  const out = marked(md, ["1,234", "45%", "88", "7", "6"], [md.indexOf("。")]);
  expect(out).toContain('<strong class="font-medium"><mark>1,234</mark></strong>');
  expect(out).toContain("<mark>45%</mark><sup>1</sup>");
  expect(out).toContain("续行 <mark>88</mark>");
  expect(out).toContain("甲 <mark>7</mark> 项");
  expect(out).toContain("又 <mark>6</mark> 人");
});

test("标注与相邻标点同处一行：前括号不落在行尾，句读不落在行首，引用点跟住前一个字", () => {
  const md = "增至 210（+15.4%），占 35%，31%。其中（9%）上行";
  const kept = [
    ...marked(md, ["15.4%", "35%", "31%", "9%"], [md.indexOf("其中"), md.length]).matchAll(
      /<span class="whitespace-nowrap">(.*?)<\/span>/g,
    ),
  ].map(([, html]) => html!.replace(/<[^>]+>/g, "|"));
  expect(kept).toEqual(["（+|15.4%|），", "|35%|，", "|31%|。|1|", "（|9%|）", "行|1|"]);
});

test("标注不拆开 Markdown 结构：表格仍可横向滚动，跨语法或链接内的范围不标注，引用点不丢失", () => {
  const table = "| 组织 | 人数 |\n| --- | --- |\n| 研发 | 42 |";
  const out = marked(table, ["42"], [table.length]);
  expect(out).toMatch(/<div class="[^"]*overflow-x-auto[^"]*"><table/);
  expect(out).toMatch(/<mark>42<\/mark><sup>1<\/sup>(<\/span>)?<\/td>/);

  const crossing = "共 1**2**3 人，见 [第 9 项](/units) 与 `x = 8`";
  const spans = marked(crossing, ["1**2**3", "9", "8"], [crossing.indexOf(" 与")]);
  expect(spans).not.toContain("<mark>1");
  expect(spans).toContain(">第 9 项</a><sup>1</sup>");
  expect(spans).toMatch(/<mark><code[^>]*>x = 8<\/code><\/mark>/);

  expect(marked("# 标题\n\n```\n1\n```", [], [15])).toMatch(/<\/pre>\n<sup>1<\/sup>/);
  expect(marked("a &amp; b 5", ["5"], [11])).toMatch(/a &amp; b (<span[^>]*>)?5<sup>1<\/sup>/);
  expect(marked("---", [], [3])).toContain("<sup>1</sup>");
});

test("带标注时原生 HTML 仍是文字，外部链接与图片仍被拦下", () => {
  const md =
    '<span data-mark="0">9</span> <b>7</b> [外链](https://evil.test) ![图](https://evil.test/7)';
  const out = marked(md, ["9", "7"]);
  expect(out).toContain("&lt;span data-mark=&quot;0&quot;&gt;<mark>9</mark>&lt;/span&gt;");
  expect(out).not.toContain("<b>");
  expect(out).not.toContain("<img");
  expect(out).not.toContain("evil.test");
});

test("模型写的时点改为中文日期，标注仍在原处，代码与他人文字保持原样", () => {
  const md = "2026-11 在职 **1,234** 人，见 `2026-11`，编号 A2026-11-";
  const out = marked(md, ["1,234"], [md.indexOf(" 在职")]);
  expect(out.replace(/<sup>1<\/sup>|<[^>]+>/g, "")).toContain("2026年11月 在职 1,234 人");
  expect(out).toContain("<mark>1,234</mark>");
  expect(out).toMatch(/<code[^>]*>2026-11<\/code>/);
  expect(out).toContain("A2026-11-");
  expect(html("截至 2026-11")).toContain("截至 2026-11");
});

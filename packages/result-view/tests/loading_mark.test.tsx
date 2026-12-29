// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import { renderHtml } from "./_dom.ts";
import { CardSpinner, LoadingMark, ProgressNote } from "../src/components/LoadingMark.tsx";

const statusRegions = (html: string) => [...html.matchAll(/role="status"/g)].length;

test("独立结果卡无需宿主即可渲染两种尺寸，加载标记只播报一次", async () => {
  for (const size of ["default", "small"] as const) {
    const html = await renderHtml(<LoadingMark size={size} />);
    expect(statusRegions(html)).toBe(1);
    expect(html).toContain('aria-label="正在加载"');
    expect(html).toContain("pa-progress");
    expect(html).toContain("<svg");
    expect(html).toContain(size === "small" ? "size-3" : "size-5");
    expect(html.replace(/<[^>]*>/g, "").trim()).toBe("");
  }
});

test("宿主提供转轮时，面板和行内进度各用对应尺寸，沿用原来的读屏语义", async () => {
  const html = await renderHtml(
    <CardSpinner value={({ size }) => <span aria-hidden="true" data-spinner={size} />}>
      <LoadingMark label="正在预览" className="py-16" />
      <ProgressNote>正在加载定义…</ProgressNote>
    </CardSpinner>,
  );
  expect(html).toContain('data-spinner="lg"');
  expect(html).toContain('data-spinner="sm"');
  expect(html).not.toContain("<svg");
  expect(html).toContain("py-16");
  expect(html).toContain('aria-label="正在预览"');
  expect(html).toContain("正在加载定义…");
  expect(statusRegions(html)).toBe(2);
});

test("已有进度播报时装饰标记不增加状态区域", async () => {
  for (const html of [
    await renderHtml(<LoadingMark decorative />),
    await renderHtml(<ProgressNote decorative>正在重算…</ProgressNote>),
  ]) {
    expect(statusRegions(html)).toBe(0);
    expect(html).not.toContain("aria-label");
    expect(html).toContain('aria-hidden="true"');
  }
});

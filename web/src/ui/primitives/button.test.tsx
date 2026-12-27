import { expect, test } from "bun:test";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "./button.tsx";
import { CHINESE, UiScope } from "./magpie/components/ui/index";

const render = (node: React.ReactElement) => renderToStaticMarkup(node);

test("loading 按钮显示标记并隐藏文本", () => {
  const html = render(
    <UiScope labels={CHINESE}>
      <Button loading>保存</Button>
    </UiScope>,
  );
  expect(html).toContain('aria-description="进行中"');
  expect(html, "加载中的按钮应包含加载标记").toContain('data-slot="loading-mark"');
  expect(html, "加载时透明文字保持按钮宽度").toContain("opacity-0");
  expect(html).toContain("保存");
  expect(html, "加载中的按钮应设 aria-disabled").toContain('aria-disabled="true"');
  expect(html, "按钮内的加载标记不应设 role=status").not.toContain('role="status"');
  expect(html).toContain('aria-busy="true"');
  expect(html).not.toContain('disabled=""');

  expect(
    render(
      <Button disabled loading>
        保存
      </Button>,
    ),
  ).toContain(' disabled=""');
  const idle = render(<Button>保存</Button>);
  expect(idle).not.toContain('data-slot="loading-mark"');
  expect(idle).not.toContain("aria-disabled");
});

test("加载标记按按钮尺寸缩放", () => {
  for (const size of ["default", "icon"] as const) {
    expect(
      render(<Button loading size={size} />),
      `${size} 尺寸的加载标记应使用 cromma-spinner-md`,
    ).toContain("cromma-spinner-md");
  }
  for (const size of ["xs", "icon-sm", "icon-xs"] as const) {
    expect(
      render(<Button loading size={size} />),
      `${size} 尺寸的加载标记应使用 cromma-spinner-sm`,
    ).toContain("cromma-spinner-sm");
  }
});

test("图标键使用固定宽度并支持显式圆形", () => {
  for (const size of ["icon", "icon-sm", "icon-xs"] as const) {
    const content = render(<Button aria-label="关闭" size={size} />);
    expect(content).toContain("cromma-button-icon-only");
  }
  expect(render(<Button aria-label="关闭" circular size="icon" />)).toContain("rounded-full!");
});

test("unavailable 按钮保持可聚焦，外观同禁用态", () => {
  const html = render(
    <Button unavailable variant="tertiary-subtle">
      查看口径
    </Button>,
  );
  expect(html).toContain('aria-disabled="true"');
  expect(html, "原因提示按钮保留键盘焦点").not.toContain('disabled=""');
  expect(html).toContain('data-disabled="true"');
});

test("常规操作沿用 Cromma 中号键面，纯图标的轻操作使用圆形图标键", () => {
  const save = render(<Button>保存</Button>);
  expect(save).toContain("cromma-button-md");
  expect(save).not.toContain("cromma-button-pill");
  const close = render(
    <Button size="icon" variant="tertiary" aria-label="关闭">
      <svg aria-hidden="true" />
    </Button>,
  );
  expect(close).toContain("cromma-button-glyph");
  expect(close).toContain("cromma-button-icon");
  expect(close).not.toContain("cromma-button-words");
});

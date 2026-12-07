import { expect, test } from "bun:test";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "./button.tsx";

const render = (node: React.ReactElement) => renderToStaticMarkup(node);

test("loading 按钮显示标记并隐藏文本", () => {
  const html = render(<Button loading>保存</Button>);
  expect(html, "加载中的按钮应包含加载标记").toContain('data-slot="loading-mark"');
  expect(html, "加载时文字应变为透明以保持按钮宽度，而不是移除").toContain(
    "data-loading:text-transparent",
  );
  expect(html).toContain("保存");
  expect(html, "加载中的按钮应设 aria-disabled").toContain('aria-disabled="true"');
  expect(html, "按钮内的加载标记不应设 role=status").not.toContain('role="status"');
  expect(html, "按钮内的加载标记应使用按钮文字颜色").toContain("color:currentColor");

  const idle = render(<Button>保存</Button>);
  expect(idle).not.toContain('data-slot="loading-mark"');
  expect(idle).not.toContain("aria-disabled");
});

test("加载标记按按钮尺寸缩放：默认与 icon 用 scale-75，小尺寸用 scale-[0.6]", () => {
  for (const size of ["default", "icon"] as const) {
    expect(
      render(<Button loading size={size} />),
      `${size} 尺寸的加载标记应使用 scale-75`,
    ).toContain("scale-75");
  }
  for (const size of ["xs", "icon-sm", "icon-xs"] as const) {
    expect(
      render(<Button loading size={size} />),
      `${size} 尺寸的加载标记应使用 scale-[0.6]`,
    ).toContain("scale-[0.6]");
  }
});

test("图标按钮默认为圆角方形，circular 为整圆", () => {
  for (const size of ["icon", "icon-sm", "icon-xs"] as const) {
    const content = render(<Button aria-label="关闭" size={size} />);
    expect(content, `${size} 尺寸不应是正圆`).not.toContain("rounded-full");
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
  expect(html, "不应设原生 disabled，否则无法聚焦与显示提示").not.toContain('disabled=""');
  expect(html).toContain("cursor-default");
  expect(html).toContain("text-trans-20");
  expect(html, "悬停不应再改变字色").toContain("md:hover:text-trans-20");
  expect(html).not.toContain("md:hover:text-primary");
});

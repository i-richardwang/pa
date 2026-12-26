import { afterAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TextTab, TextTabs, TextTabsList, useDetachedTabs } from "./text-tabs.tsx";

function TitlebarModules({ active }: { active: "users" | "usage" }): React.ReactElement {
  const { tabProps, panelProps } = useDetachedTabs(active);
  return (
    <>
      <TextTabs value={active} onValueChange={() => {}}>
        <TextTabsList aria-label="模块" placement="titlebar">
          <TextTab value="users" {...tabProps("users")}>
            成员
          </TextTab>
          <TextTab value="usage" {...tabProps("usage")}>
            使用统计
          </TextTab>
        </TextTabsList>
      </TextTabs>
      <div {...panelProps}>内容</div>
    </>
  );
}

const window = new Window();
afterAll(() => window.close());

test("标题栏页签与主体内容以 tab / tabpanel 关联", () => {
  const document = window.document.createElement("div");
  document.innerHTML = renderToStaticMarkup(<TitlebarModules active="usage" />);
  const panel = document.querySelector('[role="tabpanel"]');
  const active = document.querySelector('[role="tab"][aria-selected="true"]');
  const idle = document.querySelector('[role="tab"][aria-selected="false"]');
  expect(active?.textContent).toBe("使用统计");
  expect(panel?.getAttribute("aria-labelledby")).toBe(active?.id ?? "");
  expect(active?.getAttribute("aria-controls")).toBe(panel?.id ?? "");
  expect(idle?.hasAttribute("aria-controls")).toBe(false);
  expect(panel?.getAttribute("tabindex")).toBe("0");
});

test("标题栏页签支持窄面板分行，并保持独立的 tablist 名称", () => {
  const html = renderToStaticMarkup(<TitlebarModules active="users" />);
  expect(html).toContain('data-tabs="titlebar"');
  expect(html).toContain('aria-label="模块"');
  expect(html).toContain('role="tablist"');
});

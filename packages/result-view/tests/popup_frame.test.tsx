// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import { CardMenu } from "../src/components/CardMenu.tsx";
import { click, exact, labelled, openMenu, popup, type } from "./_card.ts";
import { render } from "./_dom.ts";

test("嵌入卡菜单就地打开，进入编辑后始终借用宿主，返回后重开不复用草稿", async () => {
  const menu = (
    <div data-editor-frame>
      <article>
        <CardMenu
          className=""
          label="显示方式"
          trigger="切换"
          entries={[{ key: "plot", label: "选列绘图", panel: <input aria-label="列" /> }]}
        />
      </article>
    </div>
  );
  const { container } = render(menu);
  const panel = await openMenu(container, "显示方式");
  await click(exact(panel, "选列绘图"));
  expect(popup("选列绘图")).toBe(panel);
  expect(panel.classList.contains("pa-frame-editor")).toBe(true);
  const field = labelled(panel, "列") as HTMLInputElement;
  type(field, "人数");
  expect(labelled(panel, "列")).toBe(field);
  expect(field.value).toBe("人数");
  expect(panel.classList.contains("pa-frame-editor")).toBe(true);

  await click(labelled(panel, "返回显示方式"));
  expect(panel.getAttribute("role")).toBe("menu");
  expect(panel.classList.contains("pa-frame-editor")).toBe(false);
  await click(exact(panel, "选列绘图"));
  expect(panel.classList.contains("pa-frame-editor")).toBe(true);
  expect((labelled(panel, "列") as HTMLInputElement).value).toBe("");
});

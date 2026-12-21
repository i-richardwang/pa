import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RowMenu, type RowMenuReveal } from "./table_kit.tsx";

const classOf = (reveal?: RowMenuReveal) =>
  /class="([^"]*)"[^>]*data-slot="row-menu"/
    .exec(
      renderToStaticMarkup(
        <RowMenu label="操作" reveal={reveal}>
          {null}
        </RowMenu>,
      ),
    )![1]!
    .split(" ");

test("行菜单随声明的悬停容器显现，键盘聚焦、菜单展开与粗指针始终可见", () => {
  const hover: Record<RowMenuReveal, string | null> = {
    row: "group-hover/row:opacity-100",
    tile: "group-hover/tile:opacity-100",
    group: "group-hover:opacity-100",
    always: null,
  };
  for (const [reveal, trigger] of Object.entries(hover) as [RowMenuReveal, string | null][]) {
    const classes = classOf(reveal);
    expect(classes.includes("opacity-0"), reveal).toBe(trigger !== null);
    expect(
      classes.filter((c) => c.startsWith("group-hover")),
      reveal,
    ).toEqual(trigger ? [trigger] : []);
    for (const always of [
      "focus-within:opacity-100",
      "has-data-popup-open:opacity-100",
      "pointer-coarse:opacity-100",
    ])
      expect(classes, reveal).toContain(always);
  }
  expect(classOf()).toEqual(classOf("row"));
});

// @vitest-environment happy-dom
import { describe, expect, test } from "bun:test";
import * as rtl from "@testing-library/react";
import { MonthPicker } from "./month-picker.tsx";

describe("MonthPicker", () => {
  test("停在选中的年份，切换年份后点月份即提交", () => {
    const changes: string[] = [];
    const { baseElement } = rtl.render(
      <MonthPicker latest="2026-08" onValueChange={(next) => changes.push(next)} value="2025-08" />,
    );
    const view = rtl.within(baseElement);
    expect(view.getByText("2025年")).toBeTruthy();
    expect(view.getByRole("button", { name: "8月" }).getAttribute("aria-pressed")).toBe("true");
    rtl.fireEvent.click(view.getByRole("button", { name: "上一年" }));
    rtl.fireEvent.click(view.getByRole("button", { name: "3月" }));
    expect(changes).toEqual(["2024-03"]);
  });

  test("未选月份时停在最新数据所在年份，更晚的月份不可选，选定后可恢复默认", () => {
    const changes: string[] = [];
    const panel = (value: string) => (
      <MonthPicker latest="2023-11" onValueChange={(next) => changes.push(next)} value={value} />
    );
    const { baseElement, rerender } = rtl.render(panel(""));
    const view = rtl.within(baseElement);
    expect(view.getByText("2023年")).toBeTruthy();
    expect(view.getByRole("button", { name: "11月" }).getAttribute("aria-pressed")).toBe("false");
    expect(view.queryByRole("button", { name: "恢复默认时点" })).toBeNull();
    for (const name of ["12月", "下一年"])
      expect((view.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);

    rerender(panel("2023-05"));
    rtl.fireEvent.click(view.getByRole("button", { name: "恢复默认时点" }));
    expect(changes).toEqual([""]);
  });
});

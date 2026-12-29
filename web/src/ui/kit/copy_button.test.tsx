// @vitest-environment happy-dom
import { afterEach, expect, spyOn, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { copyText } from "../../lib/clipboard";
import { CopyButton } from "./copy_button";
import { toastManager } from "../primitives/toast";

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
});

test("连续复制只反馈最新操作，内容切换清除回执，提示不含原文", async () => {
  const add = spyOn(toastManager, "add").mockReturnValue("receipt");
  const close = spyOn(toastManager, "close").mockImplementation(() => {});
  try {
    const first = Promise.withResolvers<void>();
    let writes = 0;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText() {
          if (++writes === 1) return first.promise;
          if (writes === 3) throw new Error("secret");
        },
      },
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
    const view = (value: string) => <CopyButton label="复制密钥" value={value} />;
    const { container, rerender } = render(view("secret"));
    const control = container.querySelector("button")!;
    const press = () =>
      act(async () => {
        control.click();
      });
    await press();
    await press();
    expect(control.hasAttribute("data-copied")).toBe(true);
    expect(control.textContent).toBe("复制密钥");
    await press();
    await act(async () => {
      first.resolve();
    });
    expect(control.hasAttribute("data-copied")).toBe(false);
    expect(add).toHaveBeenCalledTimes(2);
    expect(add.mock.calls[1]?.[0]).toMatchObject({ type: "error", priority: "high" });
    expect(JSON.stringify(add.mock.calls)).not.toContain("secret");
    expect(close).toHaveBeenCalledWith("receipt");
    await press();
    rerender(view("next"));
    expect(control.hasAttribute("data-copied")).toBe(false);
    expect(container.innerHTML).not.toContain("secret");
  } finally {
    cleanup();
    add.mockRestore();
    close.mockRestore();
  }
});

test("HTTP 回退按实际结果返回，清理临时文本并恢复焦点", async () => {
  const control = document.body.appendChild(document.createElement("button"));
  try {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    control.focus();
    let allowed = true;
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: (name: string) => {
        if (!allowed) throw new Error();
        return name === "copy" && document.querySelector("textarea")?.value === "secret";
      },
    });
    expect(await copyText("secret")).toBe(true);
    allowed = false;
    expect(await copyText("secret")).toBe(false);
    expect(document.activeElement).toBe(control);
    expect(document.querySelector("textarea")).toBeNull();
  } finally {
    control.remove();
  }
});

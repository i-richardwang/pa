import { expect, test } from "bun:test";
import { hasPrimaryModifier, isEditableTarget, type KeyTarget } from "./keyboard.ts";

function node(within: Record<string, KeyTarget | null>, editable = false): KeyTarget {
  return {
    closest: (selector) => within[selector] ?? null,
    isContentEditable: editable,
  };
}

const ASIDE: KeyTarget = node({});
test("位于输入框内或 contenteditable 中的目标视为可编辑", () => {
  expect(isEditableTarget(node({ "input, textarea, select, [contenteditable]": ASIDE }))).toBe(
    true,
  );
  expect(isEditableTarget(node({}, true))).toBe(true);
  expect(isEditableTarget(node({}))).toBe(false);
  expect(isEditableTarget(null)).toBe(false);
  expect(isEditableTarget("not a node" as unknown as EventTarget)).toBe(false);
});

test("Cmd 与 Ctrl 都算主修饰键", () => {
  expect(hasPrimaryModifier({ metaKey: true, ctrlKey: false })).toBe(true);
  expect(hasPrimaryModifier({ metaKey: false, ctrlKey: true })).toBe(true);
  expect(hasPrimaryModifier({ metaKey: false, ctrlKey: false })).toBe(false);
});

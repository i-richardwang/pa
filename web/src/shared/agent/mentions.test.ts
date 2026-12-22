import { expect, test } from "bun:test";
import { typedMention } from "./mentions";

test("词首键入的 @ 打开引用列表，地址中的 @、粘贴与删除不会", () => {
  expect(typedMention("", "@", 1)).toBe(0);
  expect(typedMention("看看", "看看@", 3)).toBe(2);
  expect(typedMention("对比 和", "对比 @和", 4)).toBe(3);
  expect(typedMention("someone", "someone@", 8)).toBeUndefined();
  expect(typedMention("", "@在职人数", 5)).toBeUndefined();
  expect(typedMention("看@", "看", 1)).toBeUndefined();
  expect(typedMention("看", "看看", 2)).toBeUndefined();
});

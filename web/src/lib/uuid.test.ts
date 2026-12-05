import { expect, test } from "bun:test";
import { formatUuidV4, randomUuid } from "./uuid.ts";

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("formatUuidV4 按 RFC 4122 写入版本位和变体位", () => {
  const zero = formatUuidV4(new Uint8Array(16).fill(0));
  expect(zero).toBe("00000000-0000-4000-8000-000000000000");

  const max = formatUuidV4(new Uint8Array(16).fill(0xff));
  expect(max).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  expect(UUID_V4_PATTERN.test(max)).toBe(true);
});

test("formatUuidV4 拒绝不足 16 字节的输入", () => {
  expect(() => formatUuidV4(new Uint8Array(15))).toThrow(RangeError);
});

test("randomUuid 返回合法且唯一的 UUIDv4", () => {
  const ids = new Set(Array.from({ length: 50 }, () => randomUuid()));
  expect(ids.size).toBe(50);
  for (const id of ids) {
    expect(UUID_V4_PATTERN.test(id)).toBe(true);
  }
});

test("局域网 HTTP 环境缺少 crypto.randomUUID 时回退到 crypto.getRandomValues", () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  let usedGetRandomValues = false;
  try {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: {
        getRandomValues(array: Uint8Array) {
          usedGetRandomValues = true;
          for (let i = 0; i < array.length; i += 1) {
            array[i] = i + 1;
          }
          return array;
        },
      },
    });
    const id = randomUuid();
    expect(usedGetRandomValues).toBe(true);
    expect(UUID_V4_PATTERN.test(id)).toBe(true);
    expect(id).toBe("01020304-0506-4708-890a-0b0c0d0e0f10");
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, "crypto", originalDescriptor);
    }
  }
});

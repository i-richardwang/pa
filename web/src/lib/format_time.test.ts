import { describe, expect, test } from "bun:test";
import { formatExactTime, formatTime } from "./format_time.ts";

const now = new Date(2026, 11, 22, 9, 30);
const local = (...parts: [number, number, number, number?, number?]) =>
  new Date(parts[0], parts[1], parts[2], parts[3] ?? 0, parts[4] ?? 0).toISOString();

describe("formatTime", () => {
  test("names the day only as precisely as a reader needs", () => {
    expect(formatTime(local(2026, 11, 22, 8, 5), "—", now)).toBe("今天 08:05");
    expect(formatTime(local(2026, 11, 21, 23, 59), "—", now)).toBe("昨天 23:59");
    expect(formatTime(local(2026, 9, 31, 17), "—", now)).toBe("10月31日");
    expect(formatTime(local(2025, 0, 2), "—", now)).toBe("2025年1月2日");
  });

  test("a moment later today is still today", () => {
    expect(formatTime(local(2026, 11, 22, 23, 0), "—", now)).toBe("今天 23:00");
  });

  test("missing and unreadable values fall back to the label", () => {
    expect(formatTime(null, "未使用", now)).toBe("未使用");
    expect(formatTime("not-a-date", "永不过期", now)).toBe("永不过期");
  });
});

describe("formatExactTime", () => {
  test("reads a zoneless SQLite timestamp as UTC", () => {
    expect(formatExactTime("2026-05-01 08:30:00")).toBe(formatExactTime("2026-05-01T08:30:00Z"));
  });
});

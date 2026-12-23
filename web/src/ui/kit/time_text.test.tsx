import { afterAll, beforeAll, expect, test } from "bun:test";
import { formatTime } from "#/lib/format_time";
import { installHappyDom } from "../../../tests/happy_dom";

let teardown: () => Promise<void>;
beforeAll(() => {
  teardown = installHappyDom();
});
afterAll(() => teardown());

test("服务器按自己的时区写出的时间，在读者的浏览器里换成读者的时间", async () => {
  const { act } = await import("react");
  const { hydrateRoot } = await import("react-dom/client");
  const { TimeText } = await import("./time_text");
  const value = new Date().toISOString();
  const page = document.createElement("div");
  page.innerHTML = `<time datetime="${value}" title="别处的时间">别处的时间</time>`;
  const root = await act(async () => hydrateRoot(page, <TimeText value={value} />));
  expect(page.textContent).toBe(formatTime(value));
  expect(page.querySelectorAll("time")).toHaveLength(1);
  await act(async () => root.unmount());
});

// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import * as rtl from "@testing-library/react";
import { continueVisit, useReturnVisit, useVisitState, VisitScope } from "./visit_history";

test("同一路由切换访问条目时，搜索独立恢复，返回后编辑不改原始条目", async () => {
  let update: (value: string) => void;
  function Search() {
    const [value, setValue] = useVisitState("search", "");
    update = setValue;
    return <span>{value}</span>;
  }
  const visit = (key: string, restoreVisit?: string, user = "one") => (
    <VisitScope key={user} state={{ __TSR_key: key, restoreVisit }}>
      <Search />
    </VisitScope>
  );
  const screen = rtl.render(visit("a"));
  await rtl.act(async () => update("离职"));
  screen.rerender(visit("fresh"));
  expect(screen.container.textContent).toBe("");
  screen.rerender(visit("a"));
  expect(screen.container.textContent).toBe("离职");
  screen.rerender(visit("b", continueVisit({ __TSR_key: "a" }).restoreVisit));
  expect(screen.container.textContent).toBe("离职");
  await rtl.act(async () => update("在职"));
  screen.rerender(visit("a"));
  expect(screen.container.textContent).toBe("离职");
  screen.rerender(visit("b"));
  expect(screen.container.textContent).toBe("在职");
  screen.rerender(visit("a", undefined, "two"));
  expect(screen.container.textContent).toBe("");
});

test("多跳来源只引用上一条访问，超出容量后旧条目安全失效", () => {
  function Return() {
    const previous = useReturnVisit("result");
    return <span>{previous?.exploreOrigin?.href}</span>;
  }
  const screen = rtl.render(
    <VisitScope
      state={{ __TSR_key: "result", exploreOrigin: { kind: "board", href: "/boards/demo" } }}
    >
      <span />
    </VisitScope>,
  );
  const move = (step: number) =>
    screen.rerender(
      <VisitScope state={{ __TSR_key: String(step), sourceVisit: "result" }}>
        <Return />
      </VisitScope>,
    );
  move(1);
  expect(screen.container.textContent).toBe("/boards/demo");
  for (let index = 2; index <= 65; index++) move(index);
  expect(screen.container.textContent).toBe("");
});

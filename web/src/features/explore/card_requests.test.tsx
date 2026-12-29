import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { dirname, resolve } from "node:path";
import type { CrystalBoxPayload, ScopedOrgScope } from "@pa/kernel/protocol";
import { UNTOLD } from "../../../tests/definitions";
import { type CardHost, type CardVisit, cardVisit } from "@pa/result-view";
import * as resultView from "@pa/result-view";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { Window } from "happy-dom";
import * as React from "react";
import type { ExploreSearch } from "./explore_model";

const DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "navigator",
  "HTMLElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Comment",
  "DocumentFragment",
  "Document",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "PointerEvent",
  "InputEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "NodeFilter",
  "Range",
] as const;

function installHappyDom() {
  const win = new Window({ url: "http://localhost:8788/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globalRecord = globalThis as Record<string, unknown>;

  saved.set(
    "IS_REACT_ACT_ENVIRONMENT",
    Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"),
  );
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });

  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" || key === "self" ? win : (win as unknown as Record<string, unknown>)[key];
    if (value !== undefined) {
      const bound =
        typeof value === "function" &&
        (key === "getComputedStyle" ||
          key === "requestAnimationFrame" ||
          key === "cancelAnimationFrame")
          ? value.bind(win)
          : value;
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: bound,
      });
    }
  }

  return {
    resetBody() {
      win.document.body.innerHTML = "";
    },
    async teardown() {
      await win.happyDOM.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalRecord[key];
      }
    },
  };
}

const ORG_A: ScopedOrgScope = { kind: "scoped", organizations: ["Org A"] };

function card(run_id: string, org_scope?: ScopedOrgScope): CrystalBoxPayload {
  return {
    run_id,
    title: `卡片 ${run_id}`,
    view_spec: {
      id: "view_00000000",
      title: "在职人数",
      space: "official",
      metrics: [{ unit_id: "headcount", version: "1" }],
      ...(org_scope && { org_scope: [org_scope] }),
    },
    trust_badge: "certified",
    clock: { kind: "latest" },
    reading: UNTOLD,
    run_facts: { view_filters: [] },
    effective_watermarks: {},
    columns: [
      {
        key: "headcount",
        title: "人数",
        role: "measure",
        drilldown: { kind: "records", dimensions: [] },
      },
    ],
    rows: [{ headcount: { value: 12 } }],
    meta: { clock_points: ["2026-11"] },
  } as unknown as CrystalBoxPayload;
}

/** One request the page made: what it asked, its abort signal, and how the server answers it. */
type Request = {
  fn: string;
  data: Record<string, unknown>;
  signal?: AbortSignal;
  answer: (value: unknown) => Promise<void>;
  fail: (error: Error) => Promise<void>;
};

describe("卡片请求的取消与取代", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let LiveCard: typeof import("#/shared/LiveCard").LiveCard;
  let ShellChrome: typeof import("../../../tests/shell_chrome").ShellChrome;
  let ExplorePage: typeof import("./ExplorePage").ExplorePage;
  let AgentCopilotProvider: typeof import("#/shared/agent/copilot_context").AgentCopilotProvider;

  const exploreFnPath = resolve(import.meta.dir, "../../functions/analysis.ts");
  const sessionFnPath = resolve(import.meta.dir, "../../functions/session.ts");
  const originals = new Map<string, Record<string, unknown>>();
  let requests: Request[] = [];
  let host: CardHost;

  /** Leaves the request pending even once aborted, as a server that answers too late would. */
  const pending =
    (fn: string, wrap: (value: unknown) => unknown = (value) => value) =>
    ({ data, signal }: { data: Record<string, unknown>; signal?: AbortSignal }) =>
      new Promise((resolvePromise, reject) => {
        requests.push({
          fn,
          data,
          signal,
          answer: (value) => rtl.act(async () => resolvePromise(wrap(value))),
          fail: (error) => rtl.act(async () => reject(error)),
        });
      });

  beforeAll(async () => {
    const baseUiDir = dirname(Bun.resolveSync("@base-ui/react/package.json", import.meta.dir));
    const isoEffectPath = Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", baseUiDir);
    const runLayoutEffect = React.useLayoutEffect;
    mock.module(isoEffectPath, () => ({
      useIsoLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList) {
        if (typeof document !== "undefined") runLayoutEffect(effect, deps);
      },
    }));

    for (const path of [exploreFnPath, sessionFnPath])
      originals.set(path, { ...(await import(path)) });
    originals.set("@pa/result-view", { ...resultView });
    mock.module(exploreFnPath, () => ({
      ...originals.get(exploreFnPath),
      getAgentConfigFn: async () => ({ agent_enabled: false }),
      listCertifiedUnitsFn: async () => [],
      listPersonalMetricsFn: async () => [],
      listArtifactsFn: async () => [],
      listSourcesFn: async () => ({ sources: [] }),
      getOrgDirectoryFn: async () => ({ organizations: ["Org A"], departments: [] }),
      listOfficialViewsFn: async () =>
        ["view_one", "view_two"].map((id) => ({ id, title: `官方 ${id}`, metrics: [] })),
      rerunCardFn: pending("rerunCard"),
      runQueryFn: pending("runQuery"),
      getCardFn: pending("getCard"),
      exportCsvFn: pending("exportCsv"),
      inspectRecordsFn: pending("inspectRecords"),
    }));
    mock.module(sessionFnPath, () => ({
      ...originals.get(sessionFnPath),
      getSessionFn: async () => ({ principal: null }),
    }));
    // The card itself is covered in its own package; here it only lends out the host it was given.
    mock.module("@pa/result-view", () => ({
      ...originals.get("@pa/result-view"),
      CrystalBoxCard: ({
        payload,
        host: given,
      }: {
        payload: CrystalBoxPayload;
        host: CardHost;
      }) => {
        host = given;
        return (
          <article aria-label="结果卡" aria-busy={given.busy}>
            <h2>{payload.title}</h2>
            <p data-testid="error">{given.feedback?.error}</p>
            <p data-testid="notice">{given.feedback?.notice}</p>
          </article>
        );
      },
    }));

    // Answers reach the page in microtasks, which `act` drains; on a timer they would land after it.
    notifyManager.setScheduler(queueMicrotask);
    dom = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ LiveCard } = await import("#/shared/LiveCard"));
    ({ ShellChrome } = await import("../../../tests/shell_chrome"));
    ({ ExplorePage } = await import("./ExplorePage"));
    ({ AgentCopilotProvider } = await import("#/shared/agent/copilot_context"));
  });

  beforeEach(() => {
    requests = [];
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
  });

  afterAll(async () => {
    notifyManager.setScheduler(defaultScheduler);
    for (const [path, exports] of originals) mock.module(path, () => exports);
    await dom.teardown();
  });

  const inQueryClient = (children: React.ReactNode) => (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>
  );
  const asked = (fn: string) => requests.filter((request) => request.fn === fn);

  describe("LiveCard", () => {
    async function renderCard() {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const shown: CardVisit[] = [];
      const initial = cardVisit(card("run_a"));
      const tree = (visit: CardVisit, busy = false) => (
        <QueryClientProvider client={client}>
          <LiveCard busy={busy} onVisitChange={(next) => shown.push(next)} visit={visit} />
        </QueryClientProvider>
      );
      const view = await rtl.act(async () => rtl.render(tree(initial)));
      expect(host.orgDirectory).toBeDefined();
      const text = (id: string) => view.getByTestId(id).textContent;
      return {
        view,
        initial,
        shown,
        shownIds: () => shown.map((v) => v.payload.run_id),
        text,
        show: (next: CrystalBoxPayload | CardVisit, busy?: boolean) =>
          view.rerender(tree("payload" in next ? next : cardVisit(next), busy)),
        edit: (limit: number) => rtl.act(async () => host.edit?.({ limit })),
      };
    }

    test("重算时的排名冲突通过控制台错误合同回到原卡，等待选择", async () => {
      const { shownIds, text } = await renderCard();
      const choices: unknown[] = [];
      const ranking = {
        limit: 3,
        removed: ["org_name"],
        options: [{ key: "job_level", title: "职级" }],
      };
      await rtl.act(async () =>
        host.edit?.({ group_by: ["job_level"] }, (value) => choices.push(value)),
      );
      const error = {
        code: "VALIDATION_ERROR",
        message: "分析单元未通过内核校验",
        diagnostics: [
          { code: "PARAM_INVALID", disposition: "ask_user", message: "请重选排名", ranking },
        ],
      };
      await asked("rerunCard")[0]!.fail(new Error(JSON.stringify({ status: 422, error })));
      expect(choices).toEqual([ranking]);
      expect(asked("rerunCard")).toHaveLength(1);
      expect(host.busy).toBe(false);
      expect(shownIds()).toEqual([]);
      expect(text("error")).toBe("");
    });

    test("新编辑中止并取代上一次重算，先发后到的旧结果与旧报错都不上屏", async () => {
      const { shownIds, edit, text } = await renderCard();
      await edit(1);
      await edit(2);
      await edit(3);
      const [first, second, third] = asked("rerunCard");
      expect(asked("rerunCard").map((r) => r.data)).toEqual([
        { run_id: "run_a", limit: 1 },
        { run_id: "run_a", limit: 2 },
        { run_id: "run_a", limit: 3 },
      ]);
      expect([first, second, third].map((r) => r?.signal?.aborted)).toEqual([true, true, false]);
      await third!.answer(card("run_third"));
      await first!.answer(card("run_first"));
      await second!.fail(new Error("旧请求报错"));
      expect(shownIds()).toEqual(["run_third"]);
      expect(text("error")).toBe("");
    });

    test("卡片换成另一次运行：中止重算，并清掉报错、提示与打开的实名明细", async () => {
      const { view, shownIds, show, edit, text } = await renderCard();
      await rtl.act(async () => host.exportCsv?.());
      await asked("exportCsv")[0]!.answer({
        filename: "headcount.csv",
        content: "a",
        mime_type: "text/csv",
      });
      expect(text("notice")).toBe("已导出 headcount.csv");
      await rtl.act(async () => host.exportCsv?.());
      await asked("exportCsv")[1]!.fail(new Error("导出被拒绝"));
      expect(text("error")).toBe("导出被拒绝");
      await rtl.act(async () => host.drilldown?.({ measure: "headcount", row: 0 }));
      expect(view.getByText("构成记录")).toBeTruthy();
      expect(asked("inspectRecords")).toHaveLength(1);
      await edit(1);
      const rerun = asked("rerunCard")[0]!;
      expect(rerun.signal?.aborted).toBe(false);
      expect(view.getByRole("article", { hidden: true }).getAttribute("aria-busy")).toBe("true");

      await rtl.act(async () => show(card("run_b")));
      expect(rerun.signal?.aborted).toBe(true);
      expect(asked("inspectRecords")[0]!.signal?.aborted).toBe(true);
      expect(text("notice")).toBe("");
      expect(text("error")).toBe("");
      expect(host.busy).toBe(false);
      await rtl.waitFor(() => expect(view.queryByText("构成记录")).toBeNull());
      await rerun.answer(card("run_late"));
      expect(shownIds()).toEqual([]);

      // Coming back to the first run does not bring its records back.
      await rtl.act(async () => show(card("run_a")));
      expect(view.queryByText("构成记录")).toBeNull();
      expect(asked("inspectRecords")).toHaveLength(1);
    });

    test("切换到同一 run_id 的另一条访问（CardVisit）也会立即中止在途重算并丢弃迟到响应", async () => {
      const { shownIds, show, edit, text } = await renderCard();
      await edit(1);
      const rerun = asked("rerunCard")[0]!;
      expect(rerun.signal?.aborted).toBe(false);

      // Switch to a distinct CardVisit that shares the exact same run_id (`run_a`).
      await rtl.act(async () => show(cardVisit(card("run_a"))));
      expect(rerun.signal?.aborted).toBe(true);
      expect(host.busy).toBe(false);
      expect(text("error")).toBe("");

      await rerun.answer(card("run_late_from_visit_1"));
      expect(shownIds()).toEqual([]);
    });

    test("卸载或页面改开另一张卡片时，进行中的重算被中止且结果作废", async () => {
      const opening = await renderCard();
      await opening.edit(1);
      await rtl.act(async () => opening.show(opening.initial, true));
      expect(asked("rerunCard")[0]!.signal?.aborted).toBe(true);
      await asked("rerunCard")[0]!.answer(card("run_late"));
      expect(opening.shownIds()).toEqual([]);
      opening.view.unmount();

      const leaving = await renderCard();
      await leaving.edit(2);
      leaving.view.unmount();
      expect(asked("rerunCard")[1]!.signal?.aborted).toBe(true);
      await asked("rerunCard")[1]!.answer(card("run_late"));
      expect(leaving.shownIds()).toEqual([]);
    });
  });

  describe("ExplorePage", () => {
    let address: ExploreSearch;
    let changeAddress: (search: ExploreSearch) => void;
    function Page({ initial }: { initial: ExploreSearch }) {
      const [search, setSearch] = React.useState(initial);
      address = search;
      changeAddress = setSearch;
      return (
        <AgentCopilotProvider enabled={false}>
          <ShellChrome>
            <ExplorePage onNavigate={() => {}} onSearchChange={setSearch} search={search} />
          </ShellChrome>
        </AgentCopilotProvider>
      );
    }
    async function openPage(initial: ExploreSearch, strict = false) {
      const page = inQueryClient(<Page initial={initial} />);
      const view = await rtl.act(async () =>
        rtl.render(strict ? <React.StrictMode>{page}</React.StrictMode> : page),
      );
      expect(requests.length).toBeGreaterThan(0);
      const title = () => view.queryByRole("heading", { level: 1, name: /^卡片 / })?.textContent;
      const launch = async (id: string) => rtl.act(async () => changeAddress({ view: id }));
      const press = (name: string): Promise<void> =>
        rtl.act(async () => {
          rtl.fireEvent.click(view.getByRole("button", { name }));
        });
      return { view, title, launch, press };
    }

    test("探索首开用结果纸张占位，只展示当前地址已有的标题，不预填数据", async () => {
      const { view, launch } = await openPage({ run: "run_a" });
      const pending = () => view.container.querySelector('[data-slot="opening-card"]');
      expect(pending()?.querySelector('[role="status"]')?.textContent).toBe("正在打开卡片");
      expect(pending()?.querySelector("h2")).toBeNull();
      expect(pending()?.querySelector('[data-slot="receipt-body"]')).not.toBeNull();
      await asked("getCard")[0]!.answer(card("run_a"));
      expect(pending()).toBeNull();
      await rtl.act(async () => changeAddress({}));
      await launch("view_one");
      expect(pending()?.querySelector("h2")?.textContent).toBe("官方 view_one");
      expect(pending()?.querySelector("[data-stage]")).toBeNull();
      await launch("other");
      expect(pending()?.querySelector("h2")).toBeNull();
    });

    test("名单地址只在当前运行重开且目标单元格可下钻后请求，切换地址中止读取", async () => {
      const link = { run: "run_one", measure: "headcount", row: 0 };
      await openPage(link);
      expect(asked("inspectRecords")).toHaveLength(0);
      await asked("getCard")[0]!.answer(card("run_one"));
      expect(asked("inspectRecords")).toHaveLength(1);
      const request = asked("inspectRecords")[0]!;
      expect(request.data).toMatchObject({ run_id: "run_one", measure: "headcount", row: 0 });
      await rtl.act(async () => changeAddress({ ...link, row: 1 }));
      expect(request.signal?.aborted).toBe(true);
      expect(host.feedback?.error).toContain("明细当前不可查看");
      await rtl.act(async () => host.feedback?.dismiss?.());
      expect(address).toEqual({ run: "run_one" });
      await rtl.act(async () => changeAddress({ ...link, run: "run_two" }));
      await asked("getCard")[1]!.answer({
        ...card("run_two"),
        rows: [{ headcount: { value: null, suppressed: true } }],
      });
      expect(host.feedback?.error).toContain("样本受隐私保护");
      expect(asked("inspectRecords")).toHaveLength(1);
    });

    test("历史名单链接重算后只打开新卡片，不用旧行号定位新人群", async () => {
      const { press } = await openPage({ run: "run_old", measure: "headcount", row: 0 });
      const old = card("run_old");
      await asked("getCard")[0]!.answer({
        ...old,
        stale: true,
        columns: old.columns.map(({ drilldown: _, ...column }) => ({
          ...column,
          records_unavailable: "stale",
        })),
      });
      await press("查看最新结果");
      const request = asked("rerunCard")[0]!;
      expect(request.data).toEqual({ run_id: "run_old", pin_mode: "latest" });
      await request.answer(card("run_new"));
      expect(address).toEqual({ run: "run_new" });
      expect(asked("inspectRecords")).toHaveLength(0);
    });

    test("旧卡片仍说明明细权限限制，不引导用户靠刷新获取权限", async () => {
      const { view } = await openPage({ run: "run_old", measure: "headcount", row: 0 });
      const old = card("run_old");
      await asked("getCard")[0]!.answer({
        ...old,
        stale: true,
        columns: old.columns.map(({ drilldown: _, ...column }) => ({
          ...column,
          records_unavailable: "permission",
        })),
      });
      expect(view.getByText("数据已更新，这里仍是当时的结果。")).toBeTruthy();
      expect(host.feedback?.error).toContain("当前权限仅支持汇总分析");
      expect(asked("inspectRecords")).toHaveLength(0);
    });

    test("再次打开目标会中止上一次请求，迟到的旧结果不会顶掉新卡片", async () => {
      const { title, launch } = await openPage({ run: "run_a" });
      await asked("getCard")[0]!.answer(card("run_a"));
      expect(title()).toBe("卡片 run_a");
      await launch("view_one");
      await launch("view_two");
      const [one, two] = asked("runQuery");
      expect([one!.data, two!.data]).toEqual([{ from: "view_one" }, { from: "view_two" }]);
      expect([one!.signal?.aborted, two!.signal?.aborted]).toEqual([true, false]);
      await two!.answer(card("run_two"));
      await one!.answer(card("run_one"));
      expect(title()).toBe("卡片 run_two");
      expect(address).toEqual({ view: "view_two" });
    });

    test("打开途中从清单切换卡片会中止请求，停在所选卡片，地址指向它的运行", async () => {
      const { title, launch, press, view } = await openPage({ run: "run_a" });
      await asked("getCard")[0]!.answer(card("run_a"));
      await launch("view_one");
      await asked("runQuery")[0]!.answer(card("run_one"));
      await launch("view_two");
      expect(host.busy).toBe(true);
      expect(host.opening).toBe(true);
      await press("最近打开");
      await rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole("menuitem", { name: /卡片 run_a/ }));
      });
      expect(asked("runQuery")[1]!.signal?.aborted).toBe(true);
      await asked("getCard")[1]!.answer(card("run_a"));
      expect(title()).toBe("卡片 run_a");
      expect(address).toEqual({ run: "run_a" });
      expect(host.busy).toBe(false);
      await asked("runQuery")[1]!.answer(card("run_two"));
      expect(title()).toBe("卡片 run_a");
    });

    test("目录打开的视图不继承上一张卡片的组织选择", async () => {
      const { launch } = await openPage({ run: "run_a" });
      await asked("getCard")[0]!.answer(card("run_a", ORG_A));
      await launch("view_one");
      expect(asked("runQuery")[0]!.data).toEqual({ from: "view_one" });
      await asked("runQuery")[0]!.answer(card("run_one", ORG_A));
      await rtl.act(async () => host.edit?.({ org_scope: null }));
      await asked("rerunCard")[0]!.answer(card("run_wide"));
      expect(address).toEqual({ run: "run_wide" });
      await launch("view_two");
      expect(asked("runQuery")[1]!.data).toEqual({ from: "view_two" });
    });

    test("共享卡片的组织范围超出当前目录时，发起新查询不继承该范围", async () => {
      const foreign: ScopedOrgScope = { kind: "scoped", organizations: ["Org Foreign"] };
      const { launch } = await openPage({ run: "run_shared" });
      await asked("getCard")[0]!.answer(card("run_shared", foreign));
      await launch("view_one");
      expect(asked("runQuery")[0]!.data).toEqual({ from: "view_one" });
    });

    test("离开页面中止请求；严格模式的重复挂载仍会打开地址所指的卡片", async () => {
      const leaving = await openPage({ run: "run_a" });
      leaving.view.unmount();
      expect(asked("getCard")[0]!.signal?.aborted).toBe(true);

      requests = [];
      const strict = await openPage({ run: "run_b" }, true);
      const live = asked("getCard").filter((request) => !request.signal?.aborted);
      expect(live.map((request) => request.data)).toEqual([{ run_id: "run_b" }]);
      await live[0]!.answer(card("run_b"));
      expect(strict.title()).toBe("卡片 run_b");
    });
  });
});

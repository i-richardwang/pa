import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname } from "node:path";
import { compileView } from "@pa/result-view";
import type { CatalogDto, QueryResult } from "@pa/semantic";
import { Window } from "happy-dom";
import * as React from "react";
import { createEmptyDraft } from "./draft";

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

function installHappyDom(): {
  resetBody: () => void;
  teardown: () => Promise<void>;
} {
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

  if (typeof globalRecord.PointerEvent === "undefined") {
    Object.defineProperty(globalThis, "PointerEvent", {
      configurable: true,
      writable: true,
      value: win.MouseEvent,
    });
  }
  if (typeof globalRecord.ResizeObserver === "undefined") {
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }

  return {
    resetBody: () => {
      win.document.body.innerHTML = "";
    },
    teardown: async () => {
      await win.happyDOM.close();
      for (const [key, desc] of saved) {
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete globalRecord[key];
        }
      }
    },
  };
}

const CATALOG = {
  domains: [],
  measures: [],
  dimensions: [],
  dimension_groups: [],
  hierarchies: [],
  org_scope: { primary: { dimension: "org_name", title: "组织归属" } },
  org_directory: { organizations: [], departments: [] },
  as_of_month: "2026-11",
  time_context: {},
  business_terms: [],
} as unknown as CatalogDto;

const RESULT: QueryResult = {
  structure_title: "在职人数",
  columns: [
    { key: "bucket_idx", title: "期间", role: "time" },
    {
      key: "headcount",
      metric: "headcount",
      title: "在职人数",
      role: "measure",
      format: "integer",
      additive: true,
    },
  ],
  rows: [{ bucket_idx: 0, headcount: 185 }],
  summary_rows: [],
  metadata: {
    as_of_month: "2026-11",
    time_context: {},
    observation_scopes: [],
    org_scope_summary: { kind: "all" },
    suppressed_count: 0,
    selection_scope: { anchor_bucket: 0 },
    duration_ms: 1,
    snapshot_fingerprint: "snap_rail",
    buckets: [{ from: "2026-11", to: "2026-11", kind: "primary" }],
  },
};

describe("配置栏与标题栏的不可用操作", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let aboutMod: typeof import("./AboutPanel");
  let compareMod: typeof import("./CompareSection");
  let titlebarMod: typeof import("./WorkbenchTitlebarActions");

  beforeAll(async () => {
    const baseUiDir = dirname(Bun.resolveSync("@base-ui/react/package.json", import.meta.dir));
    const isoEffectPath = Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", baseUiDir);
    const runLayoutEffect = React.useLayoutEffect;
    mock.module(isoEffectPath, () => ({
      useIsoLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList) {
        if (typeof document !== "undefined") {
          runLayoutEffect(effect, deps);
        }
      },
    }));
    dom = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    aboutMod = await import("./AboutPanel");
    compareMod = await import("./CompareSection");
    titlebarMod = await import("./WorkbenchTitlebarActions");
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
  });

  afterAll(async () => {
    await dom.teardown();
  });

  // 不用 screen：它绑定首次导入时的 document，其他测试文件可能已关闭那份文档。
  const page = () => rtl.within(document.body);

  function renderAbout(withResult: boolean, onOpenNotes: () => void) {
    const draft = createEmptyDraft();
    return rtl.render(
      <aboutMod.AboutPanel
        canEdit
        catalog={CATALOG}
        compiled={withResult ? compileView(RESULT, { type: "table" }, { title: "" }) : null}
        draft={draft}
        onOpenNotes={onOpenNotes}
        onOpenVersions={() => {}}
        report={undefined}
      />,
    );
  }

  test("查看口径在结果返回前可聚焦但不可用，并写出原因", () => {
    let opened = 0;
    renderAbout(false, () => opened++);
    const notes = page().getByRole("button", { name: "查看口径" });
    expect(notes.getAttribute("aria-disabled")).toBe("true");
    expect(notes.hasAttribute("disabled")).toBe(false);
    expect(notes.getAttribute("aria-description")).toBe("结果返回后可查看");
    rtl.fireEvent.click(notes);
    expect(opened).toBe(0);
  });

  test("结果返回后查看口径可用", () => {
    let opened = 0;
    renderAbout(true, () => opened++);
    const notes = page().getByRole("button", { name: "查看口径" });
    expect(notes.hasAttribute("aria-disabled")).toBe(false);
    rtl.fireEvent.click(notes);
    expect(opened).toBe(1);
  });

  test("对比菜单在不可选项内写出原因", async () => {
    rtl.render(
      <compareMod.CompareSection
        catalog={CATALOG}
        onChangeTime={() => {}}
        query={{
          columns: [{ kind: "metric", key: "headcount", metric: "headcount" }],
          time: { kind: "ytd", grain: "month" },
        }}
      />,
    );
    rtl.fireEvent.click(page().getByRole("button", { name: "对比" }));
    const item = await page().findByRole("menuitemcheckbox", { name: /上一期间/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("年初至今的上一期会跨年，仅支持去年同期或自定义对比");
  });

  test("标题栏图标按钮不可用时保持可聚焦，原因写进描述且点击无效", () => {
    let discarded = 0;
    let savedAs = 0;
    const noop = () => {};
    rtl.render(
      <titlebarMod.WorkbenchTitlebarActions
        canAuthor
        canEdit
        dirty
        hasDraftName
        hasRun={false}
        incompleteReason="请至少添加一个指标"
        inspectorOpen
        isAdmin={false}
        isExporting={false}
        isOfficial={false}
        isSaving
        onDiscard={() => discarded++}
        onExportCsv={noop}
        onOpenBoard={noop}
        onOpenInspector={noop}
        onOpenSaveAs={() => savedAs++}
        onOpenVersions={noop}
        onSave={noop}
        onToggleArchive={noop}
        onToggleOfficial={noop}
        onToggleVisibility={noop}
        report={undefined}
        shareUrl=""
        visibility="private"
      />,
    );
    const discard = page().getByRole("button", { name: "放弃改动" });
    expect(discard.getAttribute("aria-disabled")).toBe("true");
    expect(discard.hasAttribute("disabled")).toBe(false);
    expect(discard.getAttribute("aria-description")).toBe("正在保存");
    rtl.fireEvent.click(discard);
    expect(discarded).toBe(0);

    const saveAs = page().getByRole("button", { name: "另存为" });
    expect(saveAs.getAttribute("aria-description")).toBe("正在保存");
    rtl.fireEvent.click(saveAs);
    expect(savedAs).toBe(0);
  });

  test("配置不完整时另存为写出首条原因", () => {
    const noop = () => {};
    rtl.render(
      <titlebarMod.WorkbenchTitlebarActions
        canAuthor
        canEdit
        dirty={false}
        hasDraftName
        hasRun={false}
        incompleteReason="请至少添加一个指标"
        inspectorOpen
        isAdmin={false}
        isExporting={false}
        isOfficial={false}
        isSaving={false}
        onDiscard={noop}
        onExportCsv={noop}
        onOpenBoard={noop}
        onOpenInspector={noop}
        onOpenSaveAs={noop}
        onOpenVersions={noop}
        onSave={noop}
        onToggleArchive={noop}
        onToggleOfficial={noop}
        onToggleVisibility={noop}
        report={undefined}
        shareUrl=""
        visibility="private"
      />,
    );
    const saveAs = page().getByRole("button", { name: "另存为" });
    expect(saveAs.getAttribute("aria-disabled")).toBe("true");
    expect(saveAs.getAttribute("aria-description")).toBe("请至少添加一个指标");
  });
});

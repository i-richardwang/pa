import { describe, expect, test } from "bun:test";
import type { RecordsPage } from "@pa/semantic";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordCard } from "./record_card.tsx";

type RecordCardProps = React.ComponentProps<typeof RecordCard>;

const samplePayload: RecordsPage = {
  record_set_id: "rs_active",
  title: "在职人员名单",
  period_label: "2026-07",
  description: "口径内的每一位在职员工",
  fields: [
    { member: "employee_name", title: "姓名" },
    { member: "organization_name", title: "组织" },
  ],
  rows: [
    { employee_name: "张三", organization_name: "研发" },
    { employee_name: "李四", organization_name: "市场" },
  ],
  total_matched: 2,
  offset: 0,
  limit: 50,
  has_more: false,
  data_as_of: "2026-07",
  data_changed: false,
};

function renderCard(
  payloadOverride: Partial<RecordsPage> | null = {},
  propOverride: Partial<RecordCardProps> = {},
): string {
  const payload = payloadOverride === null ? null : { ...samplePayload, ...payloadOverride };
  return renderToStaticMarkup(
    <RecordCard
      payload={payload}
      status=""
      loading={false}
      fullscreen={false}
      canFullscreen={false}
      canRemoteQuery
      search=""
      onSearchChange={() => {}}
      onSortChange={() => {}}
      onPage={() => Promise.resolve()}
      {...propOverride}
    />,
  );
}

describe("RecordCard", () => {
  test("表头不加粗，文字颜色比单元格浅", () => {
    const head = renderCard().match(/<th\s[^>]*>/)?.[0] ?? "";
    expect(head).toContain("font-normal");
    expect(head).toContain("text-pa-faint");
    expect(head).not.toContain("font-medium");
  });

  test("行分隔线只画在每行顶部，最后一行下方没有边框", () => {
    const table = renderCard().match(/<table[\s\S]*?<\/table>/)?.[0] ?? "";
    const rows = table.match(/<tr class="[^"]*"/g) ?? [];
    expect(rows.length).toBe(samplePayload.rows.length);
    for (const row of rows) expect(row).toContain("border-t");
    expect(table).not.toContain("border-b");
  });

  test("所有单元格使用同一文字颜色且左对齐", () => {
    const cells = renderCard().match(/<td[^>]*>/g) ?? [];
    expect(cells.length).toBe(samplePayload.rows.length * (samplePayload.fields.length + 1));
    for (const cell of cells) {
      expect(cell).toContain("text-pa-fg");
      expect(cell).not.toContain("text-pa-muted");
      expect(cell).not.toContain("text-right");
    }
  });

  test("卡片标题比正文大一号，使用 medium 字重", () => {
    const title = renderCard().match(/<h2\s[^>]*>/)?.[0] ?? "";
    expect(title).toContain("text-base");
    expect(title).toContain("font-medium");
    expect(title).not.toContain("font-semibold");
  });

  test("数据版本变更与截断提示清晰呈现", () => {
    const html = renderCard({
      data_changed: true,
      expected_as_of: "2026-06",
      data_as_of: "2026-07",
      truncated: true,
    });
    expect(html).toContain("数据版本已更新，当前结果基于最新快照");
    expect(html).toContain("2026-06");
    expect(html).toContain("2026-07");
    expect(html).toContain("构成记录超出浏览上限");
  });

  test("翻页加载中保留已有行，不闪烁白屏", () => {
    const html = renderCard({}, { loading: true });
    expect(html).toContain("张三");
    expect(html).toContain("李四");
    expect(html).toContain("正在更新…");
    expect(html).toContain("opacity-60");
  });

  test("本地回退模式支持卡内搜索与列排序", () => {
    const html = renderCard(
      {},
      {
        canRemoteQuery: false,
        search: "李四",
        sort: { member: "employee_name", direction: "desc" },
      },
    );
    expect(html).toContain("李四");
    expect(html).not.toContain("张三");
    expect(html).toContain("本页匹配 1 / 2 条");
  });

  test("导出、全屏切换、返回入口与空态错误态正常渲染", () => {
    const full = renderCard(
      {},
      {
        fullscreen: true,
        canFullscreen: true,
        onExitFullscreen: () => Promise.resolve(),
        onExport: () => Promise.resolve(),
        onBack: () => {},
        contextLabel: "在职人数 · 研发",
      },
    );
    expect(full).toContain("返回分析结果");
    expect(full).toContain("导出结果 CSV");
    expect(full).toContain("退出全屏");
    expect(full).toContain("在职人数 · 研发");

    const errorHtml = renderCard(null, { error: "Record projection unavailable" });
    expect(errorHtml).toContain("Record projection unavailable");
  });
});

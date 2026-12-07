import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  InspectorAxisBox,
  InspectorAxisRow,
  InspectorBody,
  InspectorProfileCard,
  InspectorRow,
  InspectorRuleRow,
  InspectorSection,
  InspectorStrip,
} from "./inspector.tsx";

const PROFILE = "group-data-[face=profile]/inspector:";
const SETTINGS = "group-data-[face=settings]/inspector:";

test("详情头卡在同一张卡片中显示名称、口径说明和事实行", () => {
  const markup = renderToStaticMarkup(
    <InspectorProfileCard description="按组织分析入离职。" title="人员流动">
      <div>事实行</div>
    </InspectorProfileCard>,
  );
  expect(markup).toContain('data-slot="inspector-profile-card"');
  expect(markup).toContain("人员流动");
  expect(markup).toContain("按组织分析入离职。");
  expect(markup).toContain('data-slot="inspector-profile-facts"');
  expect(renderToStaticMarkup(<InspectorProfileCard description="" title="X" />)).toContain("—");
  expect(renderToStaticMarkup(<InspectorProfileCard title="X" />)).not.toContain(
    'data-slot="inspector-profile-facts"',
  );
});

test("字符串值按值样式排版，节点值原样渲染；图标位可以放勾选框", () => {
  const text = renderToStaticMarkup(<InspectorRow label="格式">百分比</InspectorRow>);
  expect(text).toMatch(/truncate text-secondary text-2xs" title="百分比">百分比/);
  expect(text).toContain("max-w-3/5");

  const node = renderToStaticMarkup(
    <InspectorRow label="可用维度">
      <button type="button">3 个</button>
    </InspectorRow>,
  );
  expect(node).toContain('<button type="button">3 个</button>');
  expect(node).not.toContain("text-secondary text-2xs");

  const control = renderToStaticMarkup(
    <InspectorRow icon={<input type="checkbox" />} label="在职人数" />,
  );
  expect(control).toMatch(/data-slot="inspector-row-icon"><input type="checkbox"/);
  expect(control).not.toContain(
    'aria-hidden="true" class="flex shrink-0 items-center text-tertiary',
  );
});

test("行动作渲染在行框之外；名称只在配置栏使用弱化字色", () => {
  const markup = renderToStaticMarkup(
    <InspectorRow actions={<button type="button">移除</button>} label="入职人数" />,
  );
  expect(markup.indexOf('data-slot="inspector-row-box"')).toBeLessThan(markup.indexOf("移除"));
  expect(markup).toContain("min-h-11");
  expect(markup).toContain("md:min-h-8");
  expect(markup).toContain(`${SETTINGS}text-secondary`);
  expect(markup).not.toMatch(/(?<!:)\btext-secondary\b/);
});

test("传入 trigger 时整行标题是触发按钮，尾部显示加号；受限时改为静态标题并显示原因", () => {
  const markup = renderToStaticMarkup(
    <InspectorSection icon={<svg />} title="分组" trigger={(button) => button}>
      <InspectorRow label="部门" />
    </InspectorSection>,
  );
  expect(markup).toMatch(
    /<button aria-label="分组" class="[^"]*md:h-8[^"]*" data-slot="inspector-section-trigger"/,
  );
  expect(markup).toContain("font-book");
  expect(markup).toContain("md:size-7 md:rounded-md");
  expect(markup).toContain("mr-1.5 ml-8 md:mr-0");

  const blocked = renderToStaticMarkup(
    <InspectorSection blocked="当前指标不支持" title="分组" trigger={(button) => button} />,
  );
  expect(blocked).not.toContain('data-slot="inspector-section-trigger"');
  expect(blocked).toContain('data-slot="blocked-hint"');
  expect(blocked).toContain("text-tertiary");
  expect(blocked).not.toContain("md:size-7 md:rounded-md");
});

test("可折叠分节用标题按钮切换，收起时内容隐藏", () => {
  const markup = renderToStaticMarkup(
    <InspectorSection collapsible defaultExpanded={false} title="选项">
      <InspectorRow label="显示数值" />
    </InspectorSection>,
  );
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).toContain("group/panel-section-header");
  expect(markup).toMatch(/data-slot="inspector-section-content" hidden=""/);
});

test("详情栏密度由 InspectorBody 设置，分节和行按该密度渲染", () => {
  const markup = renderToStaticMarkup(
    <InspectorBody face="profile">
      <InspectorSection title="指标">
        <InspectorRow label="入职人数" />
      </InspectorSection>
    </InspectorBody>,
  );
  expect(markup).toContain('data-face="profile"');
  expect(markup).toContain("group/inspector");
  expect(markup).toContain(`${PROFILE}p-4`);
  expect(markup).toContain('data-slot="inspector-section-rule"');
  expect(markup).toContain(`${PROFILE}mx-0`);
  expect(markup).toContain(`${PROFILE}py-0.5`);
  expect(markup).toContain("font-medium");

  const settings = renderToStaticMarkup(
    <InspectorBody>
      <InspectorSection title="指标" />
    </InspectorBody>,
  );
  expect(settings).toContain('data-face="settings"');
  expect(settings).not.toContain('data-face="profile"');
});

test("带选择器的分节标题以标题为可访问名称，可点击行可单独命名", () => {
  const section = renderToStaticMarkup(
    <InspectorSection title="分组" trigger={(button) => button}>
      <div>内容</div>
    </InspectorSection>,
  );
  expect(section).toMatch(/<button aria-label="分组"[^>]*data-slot="inspector-section-trigger"/);

  const row = renderToStaticMarkup(
    <InspectorRow actionLabel="编辑 在职人数" label="在职人数" onClick={() => {}} />,
  );
  expect(row).toMatch(/<button aria-label="编辑 在职人数"[^>]*data-slot="inspector-row-box"/);
  expect(renderToStaticMarkup(<InspectorRow label="在职人数" onClick={() => {}} />)).not.toContain(
    "aria-label",
  );
});

test("整行区块、轴框与条件行由原语提供外框", () => {
  const strip = renderToStaticMarkup(
    <InspectorStrip>
      <div>图型</div>
    </InspectorStrip>,
  );
  expect(strip).toContain('data-slot="inspector-strip"');
  expect(strip, "首个区块紧贴顶栏").toContain("first:pt-0");

  const axes = renderToStaticMarkup(
    <InspectorAxisBox>
      <InspectorAxisRow label="行">
        <button type="button">组织归属</button>
      </InspectorAxisRow>
    </InspectorAxisBox>,
  );
  expect(axes).toContain('data-slot="inspector-axis-box"');
  expect(axes).toContain('data-slot="inspector-axis-row"');
  expect(axes).toContain("行");

  expect(renderToStaticMarkup(<InspectorRuleRow>条件</InspectorRuleRow>)).toContain(
    'data-slot="inspector-rule-row"',
  );
});

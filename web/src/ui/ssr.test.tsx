import { beforeAll, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

beforeAll(() => {
  expect(typeof window).toBe("undefined");
  expect(typeof document).toBe("undefined");
});

test("SSR 渲染导航与切换组不依赖浏览器全局对象", async () => {
  const [{ AppShell, Sidebar }, { ToastProvider }, { ToggleGroup, ToggleGroupItem }] =
    await Promise.all([
      import("./primitives/magpie/components/ui/index"),
      import("./primitives/toast.tsx"),
      import("./primitives/toggle-group.tsx"),
    ]);
  const markup = renderToStaticMarkup(
    <ToastProvider>
      <AppShell sidebar={<Sidebar logo="PA">导航</Sidebar>}>
        <ToggleGroup defaultValue="a">
          <ToggleGroupItem value="a">按月</ToggleGroupItem>
          <ToggleGroupItem value="b">按季</ToggleGroupItem>
        </ToggleGroup>
      </AppShell>
    </ToastProvider>,
  );
  expect(markup).toContain("<nav");
  expect(markup).toContain('data-slot="toggle-group"');
});

test("无 DOM 时可导入 UI 入口并渲染 AppShell，有页签的页面先留出那一行", async () => {
  const ui = await import("./index.ts");
  const html = renderToStaticMarkup(
    <ui.TooltipProvider>
      <ui.ToastProvider>
        <ui.AppShell
          onNavigate={() => {}}
          onSignOut={() => {}}
          pathname="/boards"
          user={{ email: "alice@example.com", name: "Alice", role: "admin" }}
        >
          <ui.EmptyPanel description="创建第一张看板" text="暂无看板" />
        </ui.AppShell>
      </ui.ToastProvider>
    </ui.TooltipProvider>,
  );
  expect(html).toContain("<nav");
  expect(html).toContain("Alice");
  expect(html).toContain("系统管理");
  expect(html).toContain("暂无看板");
  expect(html).not.toContain('data-slot="titlebar-tabs"');

  const tabbed = renderToStaticMarkup(
    <ui.TooltipProvider>
      <ui.ToastProvider>
        <ui.AppShell
          onNavigate={() => {}}
          onSignOut={() => {}}
          pathname="/units"
          tabbed
          user={{ email: "alice@example.com", name: "Alice", role: "admin" }}
        >
          <p>指标</p>
        </ui.AppShell>
      </ui.ToastProvider>
    </ui.TooltipProvider>,
  );
  expect(tabbed).toContain('data-slot="titlebar-tabs"');
});

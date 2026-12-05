import { describe, expect, test } from "bun:test";
import { SHELL_PATHS } from "#/ui/index";
import { buildWorkbenchDetailCrumb } from "./workbench_helpers";

describe("buildWorkbenchDetailCrumb", () => {
  test("uses Explore parent breadcrumb when editing an unsaved explore draft", () => {
    expect(
      buildWorkbenchDetailCrumb({
        hasReport: false,
        draftName: "未命名探索",
      }),
    ).toEqual({
      parentHref: SHELL_PATHS.explore,
      parentLabel: "探索",
      current: "未命名探索",
    });

    expect(
      buildWorkbenchDetailCrumb({
        hasReport: false,
        draftName: "   ",
      }),
    ).toEqual({
      parentHref: SHELL_PATHS.explore,
      parentLabel: "探索",
      current: "新建探索",
    });
  });

  test("uses Reports parent breadcrumb when viewing a saved report", () => {
    expect(
      buildWorkbenchDetailCrumb({
        hasReport: true,
        reportName: "组织人力月报",
        draftName: "组织人力月报（修改中）",
      }),
    ).toEqual({
      parentHref: SHELL_PATHS.reports,
      parentLabel: "报告",
      current: "组织人力月报（修改中）",
    });

    expect(
      buildWorkbenchDetailCrumb({
        hasReport: true,
        reportName: "组织人力月报",
        draftName: "   ",
      }),
    ).toEqual({
      parentHref: SHELL_PATHS.reports,
      parentLabel: "报告",
      current: "组织人力月报",
    });
  });
});

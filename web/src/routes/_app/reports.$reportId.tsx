import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { WorkbenchView } from "#/features/explore";
import { getErrorMessage } from "#/lib/errors";
import { catalogQueryOptions, reportQueryOptions } from "#/queries";
import { ViewPageError, ViewPageLoading } from "#/ui/index";

export const Route = createFileRoute("/_app/reports/$reportId")({
  loader: async ({ context, params }) => {
    const tasks: Promise<unknown>[] = [context.queryClient.prefetchQuery(catalogQueryOptions)];
    if (params.reportId) {
      tasks.push(context.queryClient.prefetchQuery(reportQueryOptions(params.reportId)));
    }
    await Promise.all(tasks);
  },
  head: () => ({
    meta: [{ title: "报告详情 · PA 人员分析" }],
  }),
  component: ReportDetailRoute,
});

function ReportDetailRoute(): ReactElement {
  const { reportId } = Route.useParams();
  const reportQuery = useQuery(reportQueryOptions(reportId));

  if (reportQuery.error) {
    return <ViewPageError message={getErrorMessage(reportQuery.error, "无法加载该报告")} />;
  }
  if (reportQuery.isPending) {
    return <ViewPageLoading />;
  }
  if (!reportQuery.data) {
    return <ViewPageError message="未找到目标报告" />;
  }

  return <WorkbenchView mode="report" reportId={reportId} />;
}

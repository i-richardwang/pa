import { redirect } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { agentConfigQueryOptions } from "#/queries";

export const chatRoute = {
  beforeLoad: async ({ context }: { context: { queryClient: QueryClient } }) => {
    const config = await context.queryClient.ensureQueryData(agentConfigQueryOptions);
    if (!config.agent_enabled) throw redirect({ to: "/boards", replace: true });
  },
  head: () => ({ meta: [{ title: "AI 助手 · PA 人员分析" }] }),
  component: () => null,
};

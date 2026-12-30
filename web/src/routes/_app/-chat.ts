import { redirect } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { pageTitle } from "#/lib/page_title";
import { agentConfigQueryOptions } from "#/queries";

export const chatRoute = {
  beforeLoad: async ({ context }: { context: { queryClient: QueryClient } }) => {
    const config = await context.queryClient.ensureQueryData(agentConfigQueryOptions);
    if (!config.agent_enabled) throw redirect({ to: "/boards", replace: true });
  },
  head: () => ({ meta: [{ title: pageTitle("AI 助手") }] }),
  component: () => null,
};

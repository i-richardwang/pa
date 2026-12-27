import { createFileRoute, redirect } from "@tanstack/react-router";
import { isAdminSection } from "#/ui/index";

export const Route = createFileRoute("/_app/admin/")({
  beforeLoad: ({ search }) => {
    const tab = (search as Record<string, unknown>).tab;
    throw redirect({
      to: "/admin/$section",
      params: { section: isAdminSection(tab) ? tab : "users" },
      replace: true,
    });
  },
});

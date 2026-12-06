import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { ShieldAlertIcon } from "lucide-react";
import type { ReactElement } from "react";
import { errorText } from "#/lib/errors";
import { catalogQueryOptions, sessionQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  EmptyPanel,
  ListControlBar,
  ListPageBody,
  ListScrollBody,
  ListSegment,
  ListSegmentGroup,
} from "#/ui/index";
import { CapabilityMapPanel } from "./CapabilityMapPanel";
import { FeedbackPanel } from "./FeedbackPanel";
import { TermsAdminPanel } from "./TermsAdminPanel";
import { UsagePanel, type UsageView } from "./UsagePanel";
import { UsersPanel } from "./UsersPanel";

export type AdminTab = "users" | "map" | "usage" | "feedback" | "terms";

type AdminPageProps = {
  tab: AdminTab;
  usageView: UsageView;
  onUsageViewChange: (view: UsageView) => void;
  onTabChange: (tab: AdminTab) => void;
  onNavigateCatalog?: (tab: "metrics" | "dimensions", itemId: string) => void;
};

const ADMIN_TABS: ReadonlyArray<{ value: AdminTab; label: string }> = [
  { value: "users", label: "成员与权限" },
  { value: "map", label: "能力地图" },
  { value: "usage", label: "使用统计" },
  { value: "feedback", label: "缺口反馈" },
  { value: "terms", label: "业务术语" },
];

export function AdminPage({
  tab,
  onTabChange,
  onNavigateCatalog,
  usageView,
  onUsageViewChange,
}: AdminPageProps): ReactElement {
  const sessionQuery = useQuery(sessionQueryOptions);
  const principal = sessionQuery.data?.principal ?? null;
  const isAdmin = principal?.role === "admin";

  const catalogQuery = useQuery({
    ...catalogQueryOptions,
    enabled: isAdmin,
  });

  if (sessionQuery.isPending && !principal) {
    return (
      <ListPageBody>
        <LoadingMark className="py-16" />
      </ListPageBody>
    );
  }

  if (!isAdmin || !principal) {
    return (
      <ListPageBody className="justify-center">
        <EmptyPanel
          description="当前账号没有系统管理权限，如需管理成员、术语或查看统计，请联系管理员。"
          icon={<ShieldAlertIcon />}
          text="仅管理员可访问系统管理"
        />
      </ListPageBody>
    );
  }

  const catalogError = errorText(catalogQuery.error);
  const catalog = catalogQuery.data ?? null;

  return (
    <ListPageBody>
      <ListControlBar
        left={
          <ListSegmentGroup label="系统管理模块">
            {ADMIN_TABS.map((entry) => (
              <ListSegment
                key={entry.value}
                onClick={() => onTabChange(entry.value)}
                selected={tab === entry.value}
              >
                {entry.label}
              </ListSegment>
            ))}
          </ListSegmentGroup>
        }
      />

      <ListScrollBody className="pt-4">
        {catalogError ? (
          <Alert className="mb-4" variant="error">
            <AlertTitle>{catalogError}</AlertTitle>
          </Alert>
        ) : null}

        {tab === "users" ? (
          <UsersPanel catalog={catalog} currentPrincipal={principal} />
        ) : tab === "map" ? (
          <CapabilityMapPanel catalog={catalog} onNavigateCatalog={onNavigateCatalog} />
        ) : tab === "usage" ? (
          <UsagePanel onViewChange={onUsageViewChange} view={usageView} />
        ) : tab === "feedback" ? (
          <FeedbackPanel catalog={catalog} />
        ) : (
          <TermsAdminPanel catalog={catalog} onNavigateCatalog={onNavigateCatalog} />
        )}
      </ListScrollBody>
    </ListPageBody>
  );
}

import { LoadingMark } from "@pa/result-view";
import type { AccessPack } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ShieldAlertIcon } from "lucide-react";
import { type ReactElement, useCallback, useMemo } from "react";
import {
  accessPacksQueryOptions,
  adminOrgDirectoryQueryOptions,
  governanceQueryOptions,
  sessionQueryOptions,
} from "#/queries";
import {
  Button,
  EmptyPanel,
  ListPageBody,
  TextTab,
  TextTabs,
  TextTabsList,
  useDetachedTabs,
  useSetTitlebarTabs,
} from "#/ui/index";
import { AccessPacksPanel } from "./AccessPacksPanel";
import { AuditUsagePanel } from "./AuditUsagePanel";
import { GovernancePanel } from "./GovernancePanel";
import { TermsAdminPanel } from "./TermsAdminPanel";
import { UsersPanel } from "./UsersPanel";

export const ADMIN_TABS = [
  { value: "users", label: "成员与权限" },
  { value: "packs", label: "数据权限包" },
  { value: "governance", label: "数据与发布" },
  { value: "terms", label: "业务术语" },
  { value: "audit", label: "使用记录" },
] as const;

export type AdminTab = (typeof ADMIN_TABS)[number]["value"];

export function isAdminTab(value: unknown): value is AdminTab {
  return ADMIN_TABS.some((entry) => entry.value === value);
}

type AdminPageProps = {
  tab: AdminTab;
  onTabChange: (tab: AdminTab) => void;
  /** Where someone without the rights to this page goes instead. */
  onLeave: () => void;
};

const NO_PACKS: readonly AccessPack[] = [];

export function AdminPage({ tab, onTabChange, onLeave }: AdminPageProps): ReactElement {
  const sessionQuery = useQuery(sessionQueryOptions);
  const principal = sessionQuery.data?.principal ?? null;
  const isAdmin = principal?.role === "admin";

  const directoryQuery = useQuery({ ...adminOrgDirectoryQueryOptions, enabled: isAdmin });
  const packsQuery = useQuery({ ...accessPacksQueryOptions, enabled: isAdmin });
  const governanceQuery = useQuery({ ...governanceQueryOptions, enabled: isAdmin });

  const { tabProps, panelProps } = useDetachedTabs(tab);
  // 窄屏下页签横向滚动，当前页签滚入可见范围。
  const revealTab = useCallback((node: HTMLButtonElement | null) => {
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  useSetTitlebarTabs(
    useMemo(
      () =>
        isAdmin ? (
          <TextTabs
            onValueChange={(next) => {
              const entry = ADMIN_TABS.find((item) => item.value === next);
              if (entry) onTabChange(entry.value);
            }}
            value={tab}
          >
            <TextTabsList aria-label="系统管理模块" placement="titlebar">
              {ADMIN_TABS.map((entry) => (
                <TextTab
                  key={entry.value}
                  ref={entry.value === tab ? revealTab : undefined}
                  value={entry.value}
                  {...tabProps(entry.value)}
                >
                  {entry.label}
                </TextTab>
              ))}
            </TextTabsList>
          </TextTabs>
        ) : null,
      [isAdmin, onTabChange, revealTab, tab, tabProps],
    ),
  );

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
          action={
            <Button onClick={onLeave} variant="primary">
              返回看板
            </Button>
          }
          description="如需访问，请联系管理员开通权限。"
          icon={<ShieldAlertIcon />}
          text="仅管理员可访问系统管理"
        />
      </ListPageBody>
    );
  }

  return (
    <ListPageBody>
      <div className="flex min-h-0 flex-1 flex-col outline-none" {...panelProps}>
        {tab === "users" ? (
          <UsersPanel
            authEnabled={sessionQuery.data?.authEnabled ?? false}
            catalogSources={governanceQuery.data?.catalog_sources}
            currentPrincipal={principal}
            directory={{
              data: directoryQuery.data,
              isLoading: directoryQuery.isFetching,
              error: directoryQuery.error,
              retry: () => void directoryQuery.refetch(),
            }}
            packs={packsQuery.data ?? NO_PACKS}
            packsLoaded={packsQuery.isSuccess}
            packsQuery={packsQuery}
          />
        ) : tab === "packs" ? (
          <AccessPacksPanel />
        ) : tab === "governance" ? (
          <GovernancePanel />
        ) : tab === "terms" ? (
          <TermsAdminPanel />
        ) : (
          <AuditUsagePanel />
        )}
      </div>
    </ListPageBody>
  );
}

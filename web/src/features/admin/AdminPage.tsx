import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { ShieldAlertIcon } from "lucide-react";
import { useMemo, type ReactElement, useCallback } from "react";
import { errorText } from "#/lib/errors";
import {
  type GrantableSensitivity,
  governanceQueryOptions,
  orgDirectoryQueryOptions,
  sessionQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  EmptyPanel,
  ListPageBody,
  ListScrollBody,
  TextTab,
  TextTabs,
  TextTabsList,
  useDetachedTabs,
  useSetTitlebarTabs,
} from "#/ui/index";
import { AuditUsagePanel } from "./AuditUsagePanel";
import { FeedbackPanel } from "./FeedbackPanel";
import { GovernancePanel } from "./GovernancePanel";
import { TermsAdminPanel } from "./TermsAdminPanel";
import { UsersPanel } from "./UsersPanel";

export const ADMIN_TABS = [
  { value: "users", label: "成员与权限" },
  { value: "governance", label: "治理与发布" },
  { value: "terms", label: "业务术语" },
  { value: "feedback", label: "缺口反馈" },
  { value: "audit", label: "审计与用量" },
] as const;

export type AdminTab = (typeof ADMIN_TABS)[number]["value"];

export function isAdminTab(value: unknown): value is AdminTab {
  return ADMIN_TABS.some((entry) => entry.value === value);
}

type AdminPageProps = {
  tab: AdminTab;
  onTabChange: (tab: AdminTab) => void;
};

const NO_SENSITIVITIES: readonly GrantableSensitivity[] = [];

export function AdminPage({ tab, onTabChange }: AdminPageProps): ReactElement {
  const sessionQuery = useQuery(sessionQueryOptions);
  const principal = sessionQuery.data?.principal ?? null;
  const isAdmin = principal?.role === "admin";

  const directoryQuery = useQuery({ ...orgDirectoryQueryOptions, enabled: isAdmin });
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
          description="如需访问，请联系管理员开通权限。"
          icon={<ShieldAlertIcon />}
          text="仅管理员可访问系统管理"
        />
      </ListPageBody>
    );
  }

  const contextError = errorText(directoryQuery.error) ?? errorText(governanceQuery.error);

  return (
    <ListPageBody>
      <ListScrollBody className="pt-4">
        <div className="outline-none" {...panelProps}>
          {contextError && tab === "users" ? (
            <Alert className="mb-4" variant="error">
              <AlertTitle>{contextError}</AlertTitle>
            </Alert>
          ) : null}

          {tab === "users" ? (
            <UsersPanel
              authEnabled={sessionQuery.data?.authEnabled ?? false}
              currentPrincipal={principal}
              directory={directoryQuery.data}
              sensitivities={governanceQuery.data?.grantable_sensitivities ?? NO_SENSITIVITIES}
            />
          ) : tab === "governance" ? (
            <GovernancePanel />
          ) : tab === "terms" ? (
            <TermsAdminPanel />
          ) : tab === "feedback" ? (
            <FeedbackPanel />
          ) : (
            <AuditUsagePanel />
          )}
        </div>
      </ListScrollBody>
    </ListPageBody>
  );
}

import type { AccessPack } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ShieldAlertIcon } from "lucide-react";
import type { ReactElement } from "react";
import {
  accessPacksQueryOptions,
  adminOrgDirectoryQueryOptions,
  governanceQueryOptions,
  sessionQueryOptions,
} from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import { type AdminSection, Button, EmptyPanel, ListPageBody } from "#/ui/index";
import { AccessPacksPanel } from "./AccessPacksPanel";
import { AuditUsagePanel } from "./AuditUsagePanel";
import { GovernancePanel } from "./GovernancePanel";
import { PanelProgress } from "./PanelProgress";
import { TermsAdminPanel } from "./TermsAdminPanel";
import { UsersPanel } from "./UsersPanel";

type AdminPageProps = {
  tab: AdminSection;

  /** Where someone without the rights to this page goes instead. */
  onLeave: () => void;
};

const NO_PACKS: readonly AccessPack[] = [];

export function AdminPage({ tab, onLeave }: AdminPageProps): ReactElement {
  const sessionQuery = useQuery(sessionQueryOptions);
  const principal = sessionQuery.error ? null : (sessionQuery.data?.principal ?? null);
  const isAdmin = principal?.role === "admin";

  const directoryQuery = useQuery({
    ...adminOrgDirectoryQueryOptions,
    enabled: isAdmin && tab === "users",
  });
  const packsQuery = useQuery({ ...accessPacksQueryOptions, enabled: isAdmin && tab === "users" });
  const governanceQuery = useQuery({
    ...governanceQueryOptions,
    enabled: isAdmin && tab === "users",
  });

  if (!principal && (sessionQuery.isPending || sessionQuery.error)) {
    return (
      <ListPageBody>
        {sessionQuery.error ? (
          <LoadFailure error={sessionQuery.error} retry={() => void sessionQuery.refetch()} />
        ) : (
          <PanelProgress />
        )}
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
    <ListPageBody className="@container/admin">
      {tab === "users" ? (
        <UsersPanel
          authEnabled={sessionQuery.data?.authEnabled ?? false}
          catalogSources={governanceQuery.error ? undefined : governanceQuery.data?.catalog_sources}
          currentPrincipal={principal}
          directory={{
            data: directoryQuery.error ? undefined : directoryQuery.data,
            isLoading: directoryQuery.isFetching,
            error: directoryQuery.error,
            retry: () => void directoryQuery.refetch(),
          }}
          packs={packsQuery.error ? NO_PACKS : (packsQuery.data ?? NO_PACKS)}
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
    </ListPageBody>
  );
}

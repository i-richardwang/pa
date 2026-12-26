import type { Definition, ParamDef } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { certificationRecordQueryOptions, usersQueryOptions } from "#/queries";
import { CheckList } from "#/shared/CheckList";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Magpie,
  MetaList,
  SheetSection,
  TimeText,
} from "#/ui/index";

const MEMBER_NAMES = { page_size: 200 };

/** What an official version was certified on, for administrators who ask to see it. */
export function CertificationRecordDialog({
  id,
  version,
  title,
  reading,
  params,
  close,
}: {
  id: string;
  version: string;
  title: string;
  reading: Definition;
  params: readonly ParamDef[];
  close: () => void;
}): ReactElement {
  const query = useQuery(certificationRecordQueryOptions(id, version));
  const source = query.data;
  const record = source?.source === "certified" ? source.record : undefined;
  const members = useQuery({ ...usersQueryOptions(MEMBER_NAMES), enabled: !!record });
  return (
    <Dialog onOpenChange={(open) => !open && close()} open>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>认证记录</DialogTitle>
          <DialogDescription>
            {title} v{version}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {query.error ? (
            <LoadFailure error={query.error} retry={() => void query.refetch()} />
          ) : record ? (
            <>
              <SheetSection>
                <MetaList
                  items={[
                    {
                      label: "发布人",
                      value: members.isPending ? (
                        <Magpie.Skeleton className="h-4 w-20" />
                      ) : (
                        members.data?.users.find(({ id }) => id === record.certified_by)?.name ||
                        "未知"
                      ),
                    },
                    { label: "发布时间", value: <TimeText value={record.certified_at} /> },
                  ]}
                />
              </SheetSection>
              <SheetSection title="核对基准">
                <CheckList evidence={record.evidence} params={params} reading={reading} />
              </SheetSection>
            </>
          ) : source ? (
            <p className="text-secondary text-sm">
              {source.source === "package"
                ? "该指标随语义包发布并由包回归套件校验"
                : "该版本未保存认证记录"}
            </p>
          ) : (
            <div className="grid place-items-center py-10">
              <Magpie.Spinner size="lg" aria-label="正在读取认证记录" />
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

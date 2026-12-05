import type { Presentation, ReportDto, SemanticQuery } from "@pa/semantic";
import type * as React from "react";
import { useEffect, useState } from "react";
import { getErrorMessage } from "#/lib/errors";
import { useCreateReportMutation } from "#/queries";
import {
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  Form,
  Input,
  SwitchField,
  ToggleGroup,
  ToggleGroupItem,
  toastManager,
} from "#/ui/index";

export type SaveReportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName: string;
  query: SemanticQuery;
  presentation: Presentation;
  initialVisibility?: "private" | "shared";
  initialOfficial?: boolean;
  isAdmin?: boolean;
  mode?: "save" | "save_as";
  onSaved?: (report: ReportDto) => void;
};

export function SaveReportDialog({
  open,
  onOpenChange,
  initialName,
  query,
  presentation,
  initialVisibility = "private",
  initialOfficial = false,
  isAdmin = false,
  mode = "save",
  onSaved,
}: SaveReportDialogProps): React.ReactElement {
  const [name, setName] = useState(initialName);
  const [visibility, setVisibility] = useState<"private" | "shared">(initialVisibility);
  const [isOfficial, setIsOfficial] = useState(initialOfficial);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const createReport = useCreateReportMutation();

  useEffect(() => {
    if (!open) return;
    setName(mode === "save_as" && initialName ? `${initialName}（副本）` : initialName);
    setVisibility(initialVisibility);
    setIsOfficial(initialOfficial);
    setErrorMessage(null);
  }, [open, initialName, initialVisibility, initialOfficial, mode]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMessage("请输入报告名称");
      return;
    }
    setErrorMessage(null);
    try {
      const created = await createReport.mutateAsync({
        name: trimmed,
        query,
        presentation,
        visibility,
        ...(isAdmin ? { is_official: isOfficial } : {}),
      });
      toastManager.add({
        type: "success",
        title: `已保存报告「${created.name}」`,
      });
      onOpenChange(false);
      onSaved?.(created);
    } catch (reason: unknown) {
      setErrorMessage(getErrorMessage(reason, "保存报告失败"));
    }
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "save_as" ? "另存为报告" : "保存报告"}</DialogTitle>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor="save-report-name">报告名称</FieldLabel>
              <Input
                autoFocus
                id="save-report-name"
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                placeholder="输入报告名称"
                required
                value={name}
              />
            </Field>

            <div className="flex flex-col gap-1.5">
              <span className="text-pa-muted text-xs">可见范围</span>
              <ToggleGroup
                aria-label="报告可见范围"
                bordered
                columns={2}
                onValueChange={(vals) => {
                  const picked = vals[0];
                  if (picked === "private" || picked === "shared") setVisibility(picked);
                }}
                value={[visibility]}
              >
                <ToggleGroupItem value="private">仅自己可见</ToggleGroupItem>
                <ToggleGroupItem value="shared">团队共享</ToggleGroupItem>
              </ToggleGroup>
            </div>

            {isAdmin ? (
              <div className="rounded-lg border border-pa-line px-1 py-0.5">
                <SwitchField
                  checked={isOfficial}
                  label="标记为官方推荐"
                  onCheckedChange={setIsOfficial}
                  tooltip="官方推荐报告会在报告列表中突出展示，方便成员复用。"
                />
              </div>
            ) : null}

            {errorMessage ? (
              <Field>
                <FieldError match>{errorMessage}</FieldError>
              </Field>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="subtle" />}>取消</DialogClose>
            <Button
              disabled={!name.trim() || createReport.isPending}
              loading={createReport.isPending}
              type="submit"
              variant="filled"
            >
              {mode === "save_as" ? "另存为" : "保存"}
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}

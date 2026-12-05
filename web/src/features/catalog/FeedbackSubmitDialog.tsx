import { type ReactElement, useEffect, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useSubmitFeedbackMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  Form,
  Input,
  Textarea,
  toastManager,
} from "#/ui/index";

export type FeedbackSubmitDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultAsk?: string;
};

export function FeedbackSubmitDialog({
  open,
  onOpenChange,
  defaultAsk = "",
}: FeedbackSubmitDialogProps): ReactElement {
  const idPrefix = useId();
  const submitMutation = useSubmitFeedbackMutation();
  const { reset } = submitMutation;
  const [ask, setAsk] = useState("");
  const [detail, setDetail] = useState("");

  useEffect(() => {
    if (!open) return;
    reset();
    setAsk(defaultAsk);
    setDetail("");
  }, [open, defaultAsk, reset]);

  const error = errorText(submitMutation.error);
  const canSubmit = ask.trim().length > 0;

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit || submitMutation.isPending) return;
    try {
      await submitMutation.mutateAsync({
        ask: ask.trim(),
        detail: detail.trim(),
      });
      toastManager.add({
        type: "success",
        title: "已提交指标与口径反馈",
        description: "管理员审核后将补充对应口径或业务术语。",
      });
      onOpenChange(false);
    } catch {
      // Mutation error state is rendered inline inside the dialog.
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>提交指标 / 口径反馈</DialogTitle>
          <DialogDescription className="sr-only">
            向管理员反馈缺失的指标、维度或业务口径说明
          </DialogDescription>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="grid gap-5">
            {error ? (
              <Alert variant="error">
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            ) : null}

            <Field>
              <FieldLabel htmlFor={`${idPrefix}-ask`}>想补充的指标或口径</FieldLabel>
              <Input
                id={`${idPrefix}-ask`}
                maxLength={300}
                onChange={(event) => setAsk(event.target.value)}
                placeholder="例如：高潜人才保留率、核心骨干定义"
                required
                value={ask}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor={`${idPrefix}-detail`}>补充说明（可选）</FieldLabel>
              <Textarea
                id={`${idPrefix}-detail`}
                maxLength={8000}
                onChange={(event) => setDetail(event.target.value)}
                placeholder="描述使用场景、期望的计算口径或遇到的歧义"
                rows={4}
                value={detail}
              />
              <FieldDescription>
                相同主题的反馈会自动汇总，便于管理员统一评估与采纳。
              </FieldDescription>
            </Field>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="subtle" />}>取消</DialogClose>
            <Button
              disabled={!canSubmit}
              loading={submitMutation.isPending}
              type="submit"
              variant="filled"
            >
              提交反馈
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}

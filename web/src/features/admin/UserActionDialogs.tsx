import type { AdminUser, PrincipalView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useLayoutEffect } from "react";
import { errorText } from "#/lib/errors";
import {
  useResetUserPasswordMutation,
  useRevokeUserCredentialsMutation,
  useSetUserBannedMutation,
} from "#/queries";
import {
  useOverlayDraft,
  useOverlayTarget,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  ConfirmDialog,
  DialogClose,
  FormError,
  Hint,
  Input,
  PasswordInput,
  toastManager,
  toastMutationFailure,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogForm,
  Field,
} from "#/ui/index";
import { guardSelfBan } from "./users_guard";
import { passwordProblem } from "./users_helpers";

export function ResetPasswordDialog({
  user,
  onClose,
}: {
  user: AdminUser | null;
  onClose: () => void;
}): ReactElement {
  const { shown, onClosed } = useOverlayTarget(user);
  const resetMutation = useResetUserPasswordMutation();
  const { reset } = resetMutation;
  const [password, setPassword] = useOverlayDraft(user?.id, "");

  useLayoutEffect(() => {
    if (user?.id) reset();
  }, [user?.id, reset]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!user || resetMutation.isPending) return;
    try {
      await resetMutation.mutateAsync({ id: user.id, password });
      toastManager.add({
        type: "success",
        title: `已重置「${user.name}」的密码`,
      });
      onClose();
    } catch {
      // The form shows why it was turned down.
    }
  }

  const error = errorText(resetMutation.error);

  return (
    <Dialog
      onClosed={() => {
        onClosed();
        setPassword("");
      }}
      busy={resetMutation.isPending}
      title={`重置「${shown?.name ?? ""}」的密码`}
      description={<span className="sr-only">{shown?.email}</span>}
      onOpenChange={(open) => !open && onClose()}
      open={user != null}
    >
      {shown ? (
        <DialogForm onSubmit={(event) => void handleSubmit(event)}>
          <DialogBody>
            <div className="flex flex-col gap-2">
              <Field
                className="relative"
                validate={(value) => passwordProblem(String(value))}
                label="新密码（至少 8 位）"
              >
                <PasswordInput
                  readOnly={resetMutation.isPending}
                  autoComplete="new-password"
                  maxLength={128}
                  onChange={(event) => {
                    reset();
                    setPassword(event.target.value);
                  }}
                  value={password}
                />
              </Field>
              <Hint>此人会立即退出登录，API 密钥与外部应用授权同时失效。</Hint>
            </div>
          </DialogBody>
          <FormError>{error}</FormError>
          <DialogFooter>
            <DialogClose disabled={resetMutation.isPending} render={<Button variant="tertiary" />}>
              取消
            </DialogClose>
            <Button loading={resetMutation.isPending} type="submit" variant="primary">
              重置密码
            </Button>
          </DialogFooter>
        </DialogForm>
      ) : null}
    </Dialog>
  );
}

export function RevokeCredentialsDialog({
  user,
  currentPrincipal,
  onClose,
}: {
  user: AdminUser | null;
  currentPrincipal: PrincipalView;
  onClose: () => void;
}): ReactElement {
  const { shown, onClosed } = useOverlayTarget(user);
  const revoke = useRevokeUserCredentialsMutation();

  async function handleConfirm() {
    if (!user || revoke.isPending) return;
    try {
      await revoke.mutateAsync({ id: user.id });
      if (user.id === currentPrincipal.userId) {
        window.location.replace("/login");
        return;
      }
      toastManager.add({ type: "success", title: `已撤销「${user.name}」的全部访问凭据` });
      onClose();
    } catch (error) {
      toastMutationFailure("撤销凭据失败", error);
    }
  }

  return (
    <ConfirmDialog
      open={user != null}
      busy={revoke.isPending}
      onOpenChange={(open) => !open && onClose()}
      onClosed={onClosed}
      title={
        shown?.id === currentPrincipal.userId
          ? "撤销你自己的全部访问凭据？"
          : `撤销「${shown?.name ?? ""}」的全部访问凭据？`
      }
      description="所有设备将立即退出登录，API 密钥、外部应用授权和下载链接将失效。使用这些凭据的自动化任务会中断。成员权限不变。"
      confirmLabel="撤销凭据"
      variant="danger"
      onConfirm={() => void handleConfirm()}
    />
  );
}

export function BanUserAlertDialog({
  user,
  currentPrincipal,
  onClose,
}: {
  user: AdminUser | null;
  currentPrincipal: PrincipalView;
  onClose: () => void;
}): ReactElement {
  const { shown, onClosed } = useOverlayTarget(user);
  const banMutation = useSetUserBannedMutation();
  const { reset } = banMutation;
  const [reason, setReason] = useOverlayDraft(user?.id, "");

  useLayoutEffect(() => {
    if (user?.id) reset();
  }, [user?.id, reset]);

  const willBan = !shown?.banned;
  const guard = shown ? guardSelfBan(shown.id, currentPrincipal.userId) : { allowed: false };

  async function handleConfirm(): Promise<void> {
    if (!user || !guardSelfBan(user.id, currentPrincipal.userId).allowed || banMutation.isPending)
      return;
    try {
      await banMutation.mutateAsync({
        id: user.id,
        banned: !user.banned,
        ...(willBan && reason.trim() ? { reason: reason.trim() } : {}),
      });
      toastManager.add({
        type: "success",
        title: willBan ? `已停用「${user.name}」` : `已恢复「${user.name}」`,
      });
      onClose();
    } catch (error) {
      toastMutationFailure(willBan ? "停用账号失败" : "恢复账号失败", error);
    }
  }

  return (
    <AlertDialog
      onOpenChangeComplete={(open) => {
        if (!open) onClosed();
      }}
      onOpenChange={(open) => !open && !banMutation.isPending && onClose()}
      open={user != null}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {shown ? (willBan ? `停用「${shown.name}」？` : `恢复「${shown.name}」？`) : "确认操作"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {willBan
              ? "此人会立即退出登录，API 密钥与外部应用授权同时失效，恢复后需重新创建。"
              : "此人可重新登录，权限不变。"}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {shown && willBan ? (
          <div className="px-6 pb-2">
            <Field label="停用原因（可选）">
              <Input
                maxLength={200}
                onChange={(event) => setReason(event.target.value)}
                value={reason}
              />
            </Field>
          </div>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogClose disabled={banMutation.isPending} render={<Button variant="tertiary" />}>
            取消
          </AlertDialogClose>
          <Button
            disabled={!guard.allowed}
            loading={banMutation.isPending}
            onClick={() => void handleConfirm()}
            variant={willBan ? "primary-destructive" : "primary"}
          >
            {willBan ? "停用账号" : "恢复账号"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

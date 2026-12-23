import type { AdminUser, PrincipalView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useEffect, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useResetUserPasswordMutation, useSetUserBannedMutation } from "#/queries";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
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
  FieldError,
  FieldLabel,
  Form,
  FormError,
  Hint,
  Input,
  PasswordInput,
  toastManager,
  toastMutationFailure,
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
  const inputId = useId();
  const resetMutation = useResetUserPasswordMutation();
  const { reset } = resetMutation;
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!user) return;
    reset();
    setPassword("");
  }, [user, reset]);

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
    <Dialog onOpenChange={(open) => !open && onClose()} open={user != null}>
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>重置「{user?.name}」的密码</DialogTitle>
          <DialogDescription className="sr-only">{user?.email}</DialogDescription>
        </DialogHeader>
        {user ? (
          <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
            <DialogPanel className="flex flex-col gap-2">
              <Field className="relative" validate={(value) => passwordProblem(String(value))}>
                <FieldLabel htmlFor={inputId}>新密码（至少 8 位）</FieldLabel>
                <PasswordInput
                  autoComplete="new-password"
                  id={inputId}
                  maxLength={128}
                  onChange={(event) => {
                    reset();
                    setPassword(event.target.value);
                  }}
                  value={password}
                />
                <FieldError />
              </Field>
              <Hint>此人会立即退出登录，API 密钥与外部应用授权同时失效。</Hint>
            </DialogPanel>
            <FormError>{error}</FormError>
            <DialogFooter>
              <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
              <Button loading={resetMutation.isPending} type="submit" variant="primary">
                重置密码
              </Button>
            </DialogFooter>
          </Form>
        ) : null}
      </DialogPopup>
    </Dialog>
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
  const reasonId = useId();
  const banMutation = useSetUserBannedMutation();
  const { reset } = banMutation;
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!user) return;
    reset();
    setReason("");
  }, [user, reset]);

  const willBan = user ? !user.banned : true;
  const guard = user ? guardSelfBan(user.id, currentPrincipal.userId) : { allowed: false };

  async function handleConfirm(): Promise<void> {
    if (!user || !guard.allowed || banMutation.isPending) return;
    try {
      await banMutation.mutateAsync({
        id: user.id,
        banned: willBan,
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
    <AlertDialog onOpenChange={(open) => !open && onClose()} open={user != null}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {user ? (willBan ? `停用「${user.name}」？` : `恢复「${user.name}」？`) : "确认操作"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {willBan
              ? "此人会立即退出登录，API 密钥与外部应用授权同时失效，恢复后需重新创建。"
              : "此人可以用原密码登录，权限不变。"}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {user && willBan ? (
          <div className="px-6 pb-2">
            <Field>
              <FieldLabel htmlFor={reasonId}>停用原因（可选）</FieldLabel>
              <Input
                id={reasonId}
                maxLength={200}
                onChange={(event) => setReason(event.target.value)}
                value={reason}
              />
            </Field>
          </div>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="tertiary" />}>取消</AlertDialogClose>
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
